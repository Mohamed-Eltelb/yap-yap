import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { checkForUpdate, downloadInstaller, installsUpdatesInPlace } from '../../electron/updates';

const payload = 'example installer bytes';
const asset = {
  name: 'Yap-Yap-1.0.10-windows-x64.exe', size: payload.length, state: 'uploaded',
  digest: 'sha256:' + createHash('sha256').update(payload).digest('hex'),
};
const release = { tag_name: 'v1.0.10', draft: false, prerelease: false, assets: [asset] };

afterEach(() => vi.unstubAllGlobals());

it('selects a newer Windows installer numerically and ignores same or older releases', async () => {
  const fetcher = vi.fn(async () => Response.json(release));
  vi.stubGlobal('fetch', fetcher);
  const update = await checkForUpdate('1.0.9', 'win32', 'x64');
  expect(update).toMatchObject({ status: 'available', version: '1.0.10', installer: { name: asset.name } });
  expect(await checkForUpdate('1.0.10')).toEqual({ status: 'up-to-date', version: '1.0.10' });
  expect(await checkForUpdate('2.0.0')).toEqual({ status: 'up-to-date', version: '2.0.0' });
  expect(await checkForUpdate('1.0.9', 'win32', 'arm64')).toMatchObject({
    status: 'available', url: expect.stringContaining('/releases/latest'),
  });
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it('attaches release notes from the GitHub release response when a body is present', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    ...release,
    name: 'Release notes in the app',
    body: '### Highlights\n- Shows what changed after updating.',
    published_at: '2026-11-30T10:00:00Z',
  })));
  const update = await checkForUpdate('1.0.9', 'darwin', 'arm64');
  expect(update).toMatchObject({
    status: 'available',
    version: '1.0.10',
    releaseNotes: {
      version: '1.0.10',
      title: 'Release notes in the app',
      body: '### Highlights\n- Shows what changed after updating.',
      publishedAt: '2026-11-30T10:00:00Z',
      url: 'https://yapyapapp.site/release-notes.html#v1.0.10',
    },
  });
});

it('saves a verified download and removes an incomplete or corrupt download', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yapyap-update-test-'));
  try {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(payload)));
    const download = { ...asset, url: 'https://example.invalid/installer' };
    const saved = await downloadInstaller(download, dir, vi.fn());
    expect(await readFile(saved, 'utf8')).toBe(payload);
    for (const change of [{ digest: 'invalid' }, { size: 1 }, { size: 999 }]) {
      await expect(downloadInstaller({ ...download, ...change }, dir, vi.fn())).rejects.toThrow();
    }
    expect(await readdir(dir)).toEqual([asset.name]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('removes the partial file when a download is cancelled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yapyap-update-test-'));
  // Sends the first bytes, then stalls like a slow connection.
  const server = createServer((_request, response) => { response.write(payload.slice(0, 5)); });
  try {
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/installer`;
    const cancel = new AbortController();
    const started = vi.fn();
    const download = downloadInstaller({ ...asset, url }, dir, started, cancel.signal);
    const failed = expect(download).rejects.toThrow();
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    expect(await readdir(dir)).toHaveLength(1);
    cancel.abort();
    await failed;
    expect(await readdir(dir)).toEqual([]);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('stops checking a saved installer when cancelled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yapyap-update-test-'));
  try {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await writeFile(join(dir, asset.name), payload);
    const cancel = new AbortController();
    const download = downloadInstaller({ ...asset, url: 'https://example.invalid/installer' }, dir, vi.fn(), cancel.signal);
    cancel.abort();
    await expect(download).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([asset.name]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('reuses an installer it already saved, and never one that differs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yapyap-update-test-'));
  try {
    const fetcher = vi.fn(async () => new Response(payload));
    vi.stubGlobal('fetch', fetcher);
    const download = { ...asset, url: 'https://example.invalid/installer' };
    // Same name and size, different bytes.
    await writeFile(join(dir, asset.name), 'x'.repeat(payload.length));
    const saved = await downloadInstaller(download, dir, vi.fn());
    expect(await downloadInstaller(download, dir, vi.fn())).toBe(saved);
    await rm(join(dir, asset.name));
    expect(await downloadInstaller(download, dir, vi.fn())).toBe(saved);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(saved).toBe(join(dir, 'Yap-Yap-1.0.10-windows-x64 (1).exe'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('updates Windows and AppImage builds in place and macOS or other Linux runs by download', () => {
  expect(installsUpdatesInPlace('win32', undefined)).toBe(true);
  expect(installsUpdatesInPlace('linux', '/home/me/Yap-Yap-1.0.1-linux-x64.AppImage')).toBe(true);
  expect(installsUpdatesInPlace('linux', undefined)).toBe(false);
  expect(installsUpdatesInPlace('darwin', undefined)).toBe(false);
});
