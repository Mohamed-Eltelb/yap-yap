import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const REPOSITORY_API = 'https://api.github.com/repos/Mohamed-Eltelb/yap-yap';
const WEBSITE_RELEASE_NOTES = 'https://yapyapapp.site/release-notes.html';
const VERSION_RE = /^\d+\.\d+\.\d+$/;

export interface ReleaseNotes {
  version: string;
  title?: string;
  body: string;
  publishedAt?: string;
  url: string;
}

export interface GitHubReleasePayload {
  tag_name?: string;
  name?: string | null;
  body?: string | null;
  published_at?: string | null;
  draft?: boolean;
  prerelease?: boolean;
}

/** Public release-notes page link, anchored to `v<version>` when valid. */
export function websiteReleaseNotesUrl(version: string): string {
  const trimmed = version.trim();
  return VERSION_RE.test(trimmed) ? `${WEBSITE_RELEASE_NOTES}#v${trimmed}` : WEBSITE_RELEASE_NOTES;
}

/** Strips redundant release titles that only repeat the version number. */
export function normalizeReleaseTitle(name: string | undefined, version: string): string | undefined {
  const trimmed = name?.trim();
  if (!trimmed) return undefined;
  const escaped = version.replace(/\./g, '\\.');
  if (new RegExp(`^(?:(?:yap\\s+yap|release)\\s+)?v?${escaped}$`, 'i').test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/** Extracts displayable release notes from a GitHub Release payload for `expectedVersion`. */
export function extractReleaseNotes(
  release: GitHubReleasePayload | null | undefined,
  expectedVersion: string,
): ReleaseNotes | null {
  if (!release || !VERSION_RE.test(expectedVersion)) return null;
  if (release.draft || release.prerelease) return null;
  if (typeof release.tag_name === 'string' && release.tag_name.replace(/^v/, '') !== expectedVersion) {
    return null;
  }
  const body = typeof release.body === 'string' ? release.body.trim() : '';
  if (!body) return null;

  const title = normalizeReleaseTitle(release.name ?? undefined, expectedVersion);
  const publishedAt = typeof release.published_at === 'string' && release.published_at.trim()
    ? release.published_at.trim()
    : undefined;

  return {
    version: expectedVersion,
    ...(title ? { title } : {}),
    body,
    ...(publishedAt ? { publishedAt } : {}),
    url: websiteReleaseNotesUrl(expectedVersion),
  };
}

/** Fetches release notes for `v<version>` from GitHub Releases; returns null on any error. */
export async function fetchReleaseNotes(version: string): Promise<ReleaseNotes | null> {
  if (!VERSION_RE.test(version)) return null;
  try {
    const response = await fetch(`${REPOSITORY_API}/releases/tags/v${version}`, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const payload = await response.json() as GitHubReleasePayload;
    return extractReleaseNotes(payload, version);
  } catch {
    return null;
  }
}

function versionedCachePath(cachePath: string, version: string): string {
  return join(dirname(cachePath), `${basename(cachePath, '.json')}-${version}.json`);
}

async function readCacheFile(cachePath: string, version: string): Promise<ReleaseNotes | null> {
  try {
    const raw = await readFile(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ReleaseNotes> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.version !== version) return null;
    if (typeof parsed.body !== 'string' || !parsed.body.trim()) return null;
    if (typeof parsed.url !== 'string' || !parsed.url.trim()) return null;
    const title = typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : undefined;
    const publishedAt = typeof parsed.publishedAt === 'string' && parsed.publishedAt.trim()
      ? parsed.publishedAt.trim()
      : undefined;
    return {
      version,
      ...(title ? { title } : {}),
      body: parsed.body,
      ...(publishedAt ? { publishedAt } : {}),
      url: parsed.url,
    };
  } catch {
    return null;
  }
}

/** Reads cached notes for this version, falling back to the original single-file cache. */
export async function readCachedReleaseNotes(cachePath: string, version: string): Promise<ReleaseNotes | null> {
  if (!VERSION_RE.test(version)) return null;
  return await readCacheFile(versionedCachePath(cachePath, version), version) ?? readCacheFile(cachePath, version);
}

async function replaceCacheFile(tmpPath: string, destination: string): Promise<void> {
  // Windows can briefly deny an atomic rename while another cache operation has the file open.
  for (const delay of [20, 40, 80]) {
    try {
      await rename(tmpPath, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error;
      await wait(delay);
    }
  }
  await rename(tmpPath, destination);
}

/** Atomically persists one version without replacing notes for other versions. */
export async function writeCachedReleaseNotes(cachePath: string, notes: ReleaseNotes): Promise<void> {
  if (!VERSION_RE.test(notes.version)) return;
  await mkdir(dirname(cachePath), { recursive: true });
  const destination = versionedCachePath(cachePath, notes.version);
  const tmpPath = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(notes, null, 2), 'utf8');
    await replaceCacheFile(tmpPath, destination);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Returns cached notes for `version` when present, otherwise fetches and caches them. */
export async function getReleaseNotes(version: string, cachePath: string): Promise<ReleaseNotes | null> {
  if (!VERSION_RE.test(version)) return null;
  const cached = await readCachedReleaseNotes(cachePath, version);
  if (cached) return cached;
  const fetched = await fetchReleaseNotes(version);
  if (fetched) {
    await writeCachedReleaseNotes(cachePath, fetched).catch(() => undefined);
  }
  return fetched;
}
