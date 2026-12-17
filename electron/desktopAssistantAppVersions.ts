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
$path = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
$roots = @(
  @([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64),
  @([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry32),
  @([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Default))
foreach ($root in $roots) {
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($root[0], $root[1])
  $list = $base.OpenSubKey($path)
  if (!$list) { continue }
  foreach ($name in $list.GetSubKeyNames()) {
    $entry = $list.OpenSubKey($name)
    if (!$entry) { continue }
    $display = $entry.GetValue('DisplayName')
    $version = $entry.GetValue('DisplayVersion')
    if ($display -and $version) { ([string]$display -replace '[\r\n\t]+', ' ') + [char]9 + ([string]$version -replace '[\r\n\t]+', ' ') }
    $entry.Close()
  }
  $list.Close()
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

let cached: { at: number; programs: InstalledProgram[] } | undefined;
const CACHE_MS = 2 * 60_000;

/** Reading takes seconds (PowerShell starting), so a follow-up question reuses the list for two minutes. */
export async function readInstalledPrograms(signal: AbortSignal, now = Date.now()): Promise<InstalledProgram[]> {
  if (cached && now - cached.at < CACHE_MS) return cached.programs;
  const programs = await readFresh(signal);
  if (programs.length) cached = { at: now, programs };
  return programs;
}

async function readFresh(signal: AbortSignal): Promise<InstalledProgram[]> {
  const powershell = desktopAssistantPowerShell();
  if (!powershell) return [];
  const result = await promisify(execFile)(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', probe], {
    cwd: path.dirname(powershell), windowsHide: true, shell: false, timeout: 20_000, maxBuffer: 512 * 1024, signal, encoding: 'utf8',
  });
  return parseInstalledPrograms(result.stdout);
}
