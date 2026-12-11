import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractReleaseNotes,
  fetchReleaseNotes,
  getReleaseNotes,
  normalizeReleaseTitle,
  readCachedReleaseNotes,
  websiteReleaseNotesUrl,
  writeCachedReleaseNotes,
} from '../../electron/releaseNotes';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('releaseNotes', () => {
  it('builds anchored website release notes URLs for valid versions and falls back otherwise', () => {
    expect(websiteReleaseNotesUrl('1.3.0')).toBe('https://yapyapapp.site/release-notes.html#v1.3.0');
    expect(websiteReleaseNotesUrl(' 1.3.0 ')).toBe('https://yapyapapp.site/release-notes.html#v1.3.0');
    expect(websiteReleaseNotesUrl('not-a-version')).toBe('https://yapyapapp.site/release-notes.html');
    expect(websiteReleaseNotesUrl('')).toBe('https://yapyapapp.site/release-notes.html');
  });

  it('strips redundant version-only titles and preserves meaningful headlines', () => {
    expect(normalizeReleaseTitle('v1.2.0', '1.2.0')).toBeUndefined();
    expect(normalizeReleaseTitle('Yap Yap v1.2.0', '1.2.0')).toBeUndefined();
    expect(normalizeReleaseTitle('Release v1.2.0', '1.2.0')).toBeUndefined();
    expect(normalizeReleaseTitle('1.2.0', '1.2.0')).toBeUndefined();
    expect(normalizeReleaseTitle('   ', '1.2.0')).toBeUndefined();
    expect(normalizeReleaseTitle('Highlight it and tell Yap Yap what to do', '1.2.0'))
      .toBe('Highlight it and tell Yap Yap what to do');
  });

  it('extracts notes only for matching, published releases with non-empty body', () => {
    expect(extractReleaseNotes({
      tag_name: 'v1.3.0',
      name: 'HUD update prompts',
      body: '  ### Highlights\n- New HUD prompts  ',
      published_at: '2026-11-30T10:00:00Z',
      draft: false,
      prerelease: false,
    }, '1.3.0')).toEqual({
      version: '1.3.0',
      title: 'HUD update prompts',
      body: '### Highlights\n- New HUD prompts',
      publishedAt: '2026-11-30T10:00:00Z',
      url: 'https://yapyapapp.site/release-notes.html#v1.3.0',
    });

    expect(extractReleaseNotes({ tag_name: 'v1.3.0', body: 'hi', draft: true }, '1.3.0')).toBeNull();
    expect(extractReleaseNotes({ tag_name: 'v1.3.0', body: 'hi', prerelease: true }, '1.3.0')).toBeNull();
    expect(extractReleaseNotes({ tag_name: 'v1.3.0', body: '   ' }, '1.3.0')).toBeNull();
    expect(extractReleaseNotes({ tag_name: 'v1.2.0', body: 'hi' }, '1.3.0')).toBeNull();
    expect(extractReleaseNotes({ tag_name: 'v1.3.0', body: 'hi' }, 'bad')).toBeNull();
  });

  it('fetches release notes from GitHub and returns null on 404 or network failures', async () => {
    const fetcher = vi.fn(async () => Response.json({
      tag_name: 'v1.3.0',
      name: 'v1.3.0',
      body: '- Fixed something',
      published_at: '2026-11-30T12:00:00Z',
      draft: false,
      prerelease: false,
    }));
    vi.stubGlobal('fetch', fetcher);

    expect(await fetchReleaseNotes('1.3.0')).toEqual({
      version: '1.3.0',
      body: '- Fixed something',
      publishedAt: '2026-11-30T12:00:00Z',
      url: 'https://yapyapapp.site/release-notes.html#v1.3.0',
    });
    expect(fetcher).toHaveBeenCalledWith(
      'https://api.github.com/repos/Mohamed-Eltelb/yap-yap/releases/tags/v1.3.0',
      expect.objectContaining({ headers: { Accept: 'application/vnd.github+json' } }),
    );

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    expect(await fetchReleaseNotes('1.3.0')).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await fetchReleaseNotes('1.3.0')).toBeNull();

    expect(await fetchReleaseNotes('invalid')).toBeNull();
  });

  it('reads cached notes without fetching, recovers from corrupt cache, and caches fresh fetches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'yapyap-release-notes-'));
    const cachePath = join(dir, 'release-notes-cache.json');
    try {
      await writeFile(cachePath, '{corrupt json', 'utf8');
      const fetcher = vi.fn(async () => Response.json({
        tag_name: 'v1.3.0',
        name: 'Release v1.3.0',
        body: '### What changed\n- Cached cleanly',
        draft: false,
        prerelease: false,
      }));
      vi.stubGlobal('fetch', fetcher);

      const first = await getReleaseNotes('1.3.0', cachePath);
      expect(first).toEqual({
        version: '1.3.0',
        body: '### What changed\n- Cached cleanly',
        url: 'https://yapyapapp.site/release-notes.html#v1.3.0',
      });
      expect(fetcher).toHaveBeenCalledTimes(1);

      expect(await readCachedReleaseNotes(cachePath, '1.3.0')).toEqual(first);

      // Second read hits cache without another network call.
      const second = await getReleaseNotes('1.3.0', cachePath);
      expect(second).toEqual(first);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the installed and prefetched versions readable after overlapping writes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'yapyap-release-notes-'));
    const cachePath = join(dir, 'release-notes-cache.json');
    const installed = { version: '1.2.0', body: 'Installed release', url: websiteReleaseNotesUrl('1.2.0') };
    const upcoming = { version: '1.3.0', body: 'Upcoming release', url: websiteReleaseNotesUrl('1.3.0') };
    try {
      await Promise.all([
        writeCachedReleaseNotes(cachePath, installed),
        writeCachedReleaseNotes(cachePath, upcoming),
        writeCachedReleaseNotes(cachePath, upcoming),
      ]);
      expect(await readCachedReleaseNotes(cachePath, installed.version)).toEqual(installed);
      expect(await readCachedReleaseNotes(cachePath, upcoming.version)).toEqual(upcoming);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('retries a temporary access error when replacing a cached version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'yapyap-release-notes-'));
    const cachePath = join(dir, 'release-notes-cache.json');
    const notes = { version: '1.3.0', body: 'Updated release', url: websiteReleaseNotesUrl('1.3.0') };
    try {
      await writeCachedReleaseNotes(cachePath, { ...notes, body: 'Original release' });
      vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('File temporarily in use'), { code: 'EPERM' }));
      await writeCachedReleaseNotes(cachePath, notes);
      await expect(readCachedReleaseNotes(cachePath, notes.version)).resolves.toEqual(notes);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('can still read notes from the original single-file cache', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'yapyap-release-notes-'));
    const cachePath = join(dir, 'release-notes-cache.json');
    const notes = { version: '1.3.0', body: 'Previously cached', url: websiteReleaseNotesUrl('1.3.0') };
    try {
      await writeFile(cachePath, JSON.stringify(notes), 'utf8');
      expect(await readCachedReleaseNotes(cachePath, notes.version)).toEqual(notes);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
