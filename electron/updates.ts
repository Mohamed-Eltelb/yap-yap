import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { extractReleaseNotes, type ReleaseNotes } from './releaseNotes';

const repository = 'https://github.com/Mohamed-Eltelb/yap-yap';

export type Installer = { name: string; url: string; digest: string; size: number };
export type ReleaseCheck =
  | { status: 'no-release' }
  | { status: 'up-to-date'; version: string }
  | { status: 'available'; version: string; installer?: Installer; url?: string; releaseNotes?: ReleaseNotes };

/**
 * Windows and AppImage builds update in place with electron-updater. macOS (unsigned, so it
 * can't install its own updates) and other Linux runs download a verified installer instead.
 */
export function installsUpdatesInPlace(platform: string = process.platform, appImage = process.env.APPIMAGE): boolean {
  return platform === 'win32' || (platform === 'linux' && Boolean(appImage));
}

export async function checkForUpdate(current: string, platform = process.platform, arch = process.arch): Promise<ReleaseCheck> {
  const response = await fetch('https://api.github.com/repos/Mohamed-Eltelb/yap-yap/releases/latest', {
    headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000),
  });
  if (response.status === 404) return { status: 'no-release' };
  if (!response.ok) throw new Error('Release check failed');
  const release = await response.json() as {
    tag_name: string; draft: boolean; prerelease: boolean;
    name?: string | null; body?: string | null; published_at?: string | null;
    assets: Array<{ name: string; digest?: string; size: number; state: string }>;
  };
  const match = /^v?(\d+\.\d+\.\d+)$/.exec(release.tag_name);
  if (!match || release.draft || release.prerelease) throw new Error('Unexpected release');
  const version = match[1];
  const installed = current.split('.').map(Number);
  const difference = version.split('.').map((v, i) => Number(v) - installed[i]).find(n => n !== 0);
  if (!difference || difference < 0) return { status: 'up-to-date', version: current };
  const releaseNotes = extractReleaseNotes(release, version) ?? undefined;
  const suffixes: Record<string, string> = { 'win32-x64': 'windows-x64.exe', 'darwin-arm64': 'macos-arm64.dmg', 'linux-x64': 'linux-x64.AppImage' };
  const suffix = suffixes[`${platform}-${arch}`];
  const name = `Yap-Yap-${version}-${suffix}`;
  const asset = release.assets.find(a => a.name === name && a.state === 'uploaded');
  if (!suffix || !asset?.digest || !/^sha256:[a-f0-9]{64}$/.test(asset.digest) || !(asset.size > 0)) {
    return {
      status: 'available',
      version,
      url: repository + '/releases/latest',
      ...(releaseNotes ? { releaseNotes } : {}),
    };
  }
  return {
    status: 'available',
    version,
    installer: {
      name,
      digest: asset.digest,
      size: asset.size,
      url: `${repository}/releases/download/${release.tag_name}/${name}`,
    },
    ...(releaseNotes ? { releaseNotes } : {}),
  };
}

async function availablePath(folder: string, name: string) {
  const extension = extname(name);
  const base = name.slice(0, name.length - extension.length);
  for (let i = 0; ; i++) {
    const candidate = join(folder, i ? `${base} (${i})${extension}` : name);
    try { await access(candidate); } catch { return candidate; }
  }
}

/** The verified installer an earlier launch saved, so each launch doesn't download another copy. */
async function savedInstaller(asset: Installer, folder: string, cancel?: AbortSignal) {
  const extension = extname(asset.name);
  const base = asset.name.slice(0, asset.name.length - extension.length);
  // List the folder instead of counting up: an earlier copy may be gone while "(1)" is still there.
  const names = await readdir(folder).catch(() => []);
  for (const name of names) {
    const copy = name.startsWith(base) && name.endsWith(extension) ? name.slice(base.length, -extension.length) : undefined;
    if (copy === undefined || !/^(?: \(\d+\))?$/.test(copy)) continue;
    const candidate = join(folder, name);
    try {
      if ((await stat(candidate)).size !== asset.size) continue;
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(candidate, { signal: cancel })) hash.update(chunk);
      if ('sha256:' + hash.digest('hex') === asset.digest) return candidate;
    } catch {
      // An unreadable file can't be reused, but a cancelled check must stop here.
      cancel?.throwIfAborted();
    }
  }
  return undefined;
}

/** Aborting `cancel` stops checking saved copies, or stops the download and removes its partial file. */
export async function downloadInstaller(asset: Installer, downloads: string, progress: (fraction: number) => void, cancel?: AbortSignal) {
  const saved = await savedInstaller(asset, downloads, cancel);
  if (saved) return saved;
  const timeout = AbortSignal.timeout(30 * 60_000);
  const response = await fetch(asset.url, { signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout });
  if (!response.ok || !response.body) throw new Error('Download failed');
  const partial = join(downloads, `${asset.name}.${randomUUID()}.part`);
  const file = await open(partial, 'wx', 0o700);
  try {
    const hash = createHash('sha256');
    let bytes = 0;
    try {
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > asset.size) throw new Error('Unexpected installer size');
        hash.update(chunk);
        await file.write(chunk);
        progress(bytes / asset.size);
      }
    } finally {
      // Close before verifying or removing: on Windows an open file lingers after it is deleted.
      await file.close();
    }
    if (bytes !== asset.size || 'sha256:' + hash.digest('hex') !== asset.digest) throw new Error('Installer verification failed');
    const destination = await availablePath(downloads, asset.name);
    await rename(partial, destination);
    return destination;
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}
