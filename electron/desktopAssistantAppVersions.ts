import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { desktopAssistantPowerShell } from './desktopAssistantWindowsInventory';
import { appLabelKey, spokenAppMatches } from './desktopAssistantAppQuery';

/** One installed program as Windows lists it in Settings → Apps: its display name and version. */
export type InstalledProgram = { name: string; version: string };

// Reads only DisplayName and DisplayVersion from the per-machine and per-user uninstall lists.
const probe = Buffer.from(String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$keys = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
foreach ($entry in Get-ItemProperty $keys) {
  if ($entry.DisplayName -and $entry.DisplayVersion) {
    ($entry.DisplayName -replace '[\r\n\t]+', ' ') + [char]9 + ($entry.DisplayVersion -replace '[\r\n\t]+', ' ')
  }
}
`, 'utf16le').toString('base64');

export function parseInstalledPrograms(output: string): InstalledProgram[] {
  const seen = new Set<string>();
  const programs: InstalledProgram[] = [];
  for (const line of output.split(/\r?\n/)) {
    const [rawName = '', rawVersion = ''] = line.split('\t');
    const name = rawName.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 100);
    const version = rawVersion.trim();
    if (!name || !/^[\p{L}\p{N}][\p{L}\p{N} ._+()-]{0,39}$/u.test(version)) continue;
    const key = appLabelKey(name) + '\t' + version;
    if (seen.has(key)) continue;
    seen.add(key);
    programs.push({ name, version });
    if (programs.length >= 2000) break;
  }
  return programs;
}

/** "Typeless 2.15.0" and "Mozilla Firefox (x64 en-US)" are matched as "Typeless" and "Mozilla Firefox". */
export function plainProgramName(program: InstalledProgram): string {
  return program.name.replace(/\s*\([^)]*\)\s*$/, '')
    .replace(new RegExp(`\\s+v?${program.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '')
    .replace(/\s+v?\d+(?:\.\d+)+$/, '').trim() || program.name;
}

/** The installed programs a spoken name points to, best match first; misheard names count as with opening apps. */
export function matchInstalledPrograms(programs: InstalledProgram[], spoken: string): InstalledProgram[] {
  const byName = new Map<string, InstalledProgram[]>();
  for (const program of programs) {
    const key = plainProgramName(program);
    byName.set(key, [...(byName.get(key) ?? []), program]);
  }
  const wanted = appLabelKey(spoken);
  const exact = [...byName.keys()].filter(name => appLabelKey(name) === wanted);
  const names = exact.length ? exact : spokenAppMatches([...byName.keys()], spoken);
  return names.flatMap(name => byName.get(name) ?? []);
}

export async function readInstalledPrograms(signal: AbortSignal): Promise<InstalledProgram[]> {
  const powershell = desktopAssistantPowerShell();
  if (!powershell) return [];
  const result = await promisify(execFile)(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', probe], {
    cwd: path.dirname(powershell), windowsHide: true, shell: false, timeout: 10_000, maxBuffer: 512 * 1024, signal, encoding: 'utf8',
  });
  return parseInstalledPrograms(result.stdout);
}
