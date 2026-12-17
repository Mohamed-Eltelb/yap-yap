import { execFile } from 'node:child_process';
import { win32 as path } from 'node:path';

export interface RegisteredDesktopAssistantApp { label: string; aumid: string }
const idFormat = /^([a-z0-9][a-z0-9.-]{1,48}_[a-z0-9]{13})![a-z0-9][a-z0-9.-]{0,63}$/i;
const blocked = /(?:^|[\s_.-])(?:powershell|pwsh|terminal|command\s*(?:prompt|shell)|cmd|shell|regedit|registry|admin(?:istrator|istrative)?|settings|control panel|setup|installer|uninstall|updater|drivers?|remote desktop|teamviewer|anydesk|ssh|wsl|bash|script|automation|task manager|event viewer|security)(?:$|[\s_.-])/i;

export function extractRegisteredDesktopAssistantApps(value: unknown, eligible: (family: string) => boolean, current: () => boolean): RegisteredDesktopAssistantApp[] {
  if (!Array.isArray(value) || value.length > 2048) return [];
  const seen = new Set<string>();
  const registered = new Map<string, boolean>();
  const results: RegisteredDesktopAssistantApp[] = [];
  for (const row of value) {
    if (!current()) return [];
    if (!row || typeof row.Name !== 'string' || typeof row.AppID !== 'string') continue;
    const label = row.Name.trim().normalize('NFC');
    const aumid = row.AppID;
    const family = idFormat.exec(aumid)?.[1];
    if (!family || !label || label.length > 100 || /[\p{Cc}\p{Cf}\\/:]/u.test(label) || blocked.test(label) || blocked.test(aumid.replace('!', '.'))) continue;
    if (!registered.has(family)) registered.set(family, eligible(family));
    const key = label.toLowerCase() + '\0' + aumid.toLowerCase();
    if (!registered.get(family) || seen.has(key)) continue;
    seen.add(key);
    results.push({ label, aumid });
  }
  return results;
}

type Koffi = typeof import('koffi', { with: { 'resolution-mode': 'import' } });
function storePackageCheck() {
  const k = require('koffi') as Koffi;
  const lib = k.load('kernel32.dll');
  const find = lib.func('__stdcall', 'GetPackagesByPackageFamily', 'int32', ['str16', 'void *', 'void *', 'void *', 'void *']);
  const origin = k.load('kernelbase.dll').func('__stdcall', 'GetStagedPackageOrigin', 'int32', ['str16', 'void *']);
  return (family: string): boolean => {
    const count = Buffer.alloc(4), size = Buffer.alloc(4);
    if (find(family, count, null, size, null) !== 122) return false;
    const entries = count.readUInt32LE(), words = size.readUInt32LE();
    if (!entries || entries > 32 || !words || words > 4096) return false;
    const pointerSize = k.sizeof('void *');
    const names = Buffer.alloc(entries * pointerSize), chars = Buffer.alloc(words * 2);
    if (find(family, count, names, size, chars) !== 0) return false;
    for (const name of chars.toString('utf16le').split('\0').filter(Boolean).slice(0, entries)) {
      const out = Buffer.alloc(4);
      if (origin(name, out) === 0 && out.readUInt32LE() === 3) return true; // PackageOriginStore
    }
    return false;
  };
}

/** Recheck Store provenance immediately before native dispatch. */
export function isRegisteredDesktopAssistantStoreFamily(family: string): boolean {
  return process.platform === 'win32' && storePackageCheck()(family);
}

export function desktopAssistantPowerShell(): string | undefined {
  if (process.platform !== 'win32') return undefined;
  try {
    const ffi = require('koffi') as Koffi;
    const getSystemDirectory = ffi.load('kernel32.dll').func('__stdcall', 'GetSystemDirectoryW', 'uint32', ['void *', 'uint32']);
    const capacity = 512;
    const buffer = Buffer.alloc(capacity * 2);
    const length: number = getSystemDirectory(buffer, capacity);
    if (!length || length >= capacity) return undefined;
    const systemDirectory = buffer.toString('utf16le', 0, length * 2);
    if (!/^[a-z]:\\[^:*?"<>|\r\n]+$/i.test(systemDirectory) || path.normalize(systemDirectory) !== systemDirectory) return undefined;
    return path.join(systemDirectory, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  } catch { return undefined; }
}

const fixedScript = '$ErrorActionPreference="Stop"; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Import-Module (Join-Path $PSHOME "Modules\\StartLayout\\StartLayout.psd1"); ConvertTo-Json -Compress -InputObject @(StartLayout\\Get-StartApps | Select-Object -First 2049 Name,AppID)';
export async function readRegisteredDesktopAssistantApps(isCurrent: () => boolean): Promise<RegisteredDesktopAssistantApp[]> {
  if (!isCurrent()) return [];
  const exe = desktopAssistantPowerShell();
  if (!exe) return [];
  const script = Buffer.from(fixedScript, 'utf16le').toString('base64');
  const abort = new AbortController();
  const timer = setInterval(() => { if (!isCurrent()) abort.abort(); }, 75);
  try {
    const json = await new Promise<string>((resolve, reject) => {
      execFile(exe, ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', script],
        { shell: false, windowsHide: true, timeout: 5000, maxBuffer: 512 * 1024, signal: abort.signal, cwd: path.dirname(exe) },
        (error, stdout) => error ? reject(error) : resolve(stdout));
    });
    if (!isCurrent()) return [];
    return extractRegisteredDesktopAssistantApps(JSON.parse(json.replace(/^\uFEFF/, '')), storePackageCheck(), isCurrent);
  } catch { return []; }
  finally { clearInterval(timer); }
}

