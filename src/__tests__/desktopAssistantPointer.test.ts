// @vitest-environment node
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAssistantPointer, pointerPixels, pointerResource } from '../../electron/desktopAssistantPointer';

const at = (pixels: Buffer, size: number, x: number, y: number) => [...pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];

it('is black with a white edge around it, and nothing further out', () => {
  const pixels = pointerPixels(64);
  const [blue, , , solid] = at(pixels, 64, 24, 24);
  expect(solid).toBe(255);
  expect(blue).toBeLessThan(30);
  const row = Array.from({ length: 64 }, (_, x) => at(pixels, 64, x, 24));
  expect(Math.max(...row.map(([b, , , a]) => (a === 255 ? b : 0)))).toBeGreaterThan(240);
  for (const [x, y] of [[0, 0], [63, 0], [0, 63], [63, 63]]) expect(at(pixels, 64, x, y)[3]).toBe(0);
});

it('has its hot spot on the tip', () => {
  for (const size of [34, 43, 51, 60, 68, 136]) {
    const resource = pointerResource(size);
    const [x, y] = [resource.readUInt16LE(0), resource.readUInt16LE(2)];
    const pixels = pointerPixels(size);
    expect(at(pixels, size, x + Math.ceil(size / 40), y + Math.ceil(size / 40))[3]).toBeGreaterThan(200);
    expect(at(pixels, size, Math.max(0, x - Math.ceil(size / 20)), Math.max(0, y - Math.ceil(size / 20)))[3]).toBeLessThan(90);
    expect(resource).toHaveLength(44 + size * size * 4 + Math.ceil(size / 32) * 4 * size);
  }
});

describe.skipIf(process.platform !== 'win32')('showing it', () => {
  let folder: string;
  beforeEach(() => { folder = mkdtempSync(path.join(tmpdir(), 'yy-pointer-')); });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const setup = () => {
    const marker = path.join(folder, 'on');
    const api = { replacePointer: vi.fn(() => true), loadUserPointers: vi.fn(() => true) };
    return { marker, api, pointer: createAssistantPointer(() => marker, () => 1.5, api) };
  };

  it('replaces the pointers once, and gives the user’s back once', () => {
    const { marker, api, pointer } = setup();
    pointer.show(false);
    expect(api.loadUserPointers).not.toHaveBeenCalled();
    pointer.show(true);
    pointer.show(true);
    expect(api.replacePointer).toHaveBeenCalledTimes(6);
    expect(api.replacePointer).toHaveBeenCalledWith(expect.any(Buffer), 51, 32512);
    expect(existsSync(marker)).toBe(true);
    pointer.show(false);
    pointer.show(false);
    expect(api.loadUserPointers).toHaveBeenCalledOnce();
    expect(existsSync(marker)).toBe(false);
  });

  it('gives the user’s pointer back at the next start after a crash', () => {
    const { marker, api, pointer } = setup();
    pointer.recover();
    expect(api.loadUserPointers).not.toHaveBeenCalled();
    writeFileSync(marker, '');
    pointer.recover();
    expect(api.loadUserPointers).toHaveBeenCalledOnce();
    expect(existsSync(marker)).toBe(false);
  });

  it('tries again to give it back when Windows refused', () => {
    const { marker, api, pointer } = setup();
    pointer.show(true);
    api.loadUserPointers.mockReturnValueOnce(false);
    pointer.show(false);
    expect(existsSync(marker)).toBe(true);
    pointer.show(false);
    expect(existsSync(marker)).toBe(false);
  });
});
