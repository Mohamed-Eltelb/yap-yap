// @vitest-environment jsdom
// What the app itself passes to the assistant: the saved setting, and how "Turn on" saves it.
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { SettingsState } from '../types/app';

type Options = { active: boolean; agent?: boolean; onEnableAgent?(stillWanted: () => boolean): void };
type Saved = { settings: SettingsState };
const mocks = vi.hoisted(() => ({ options: [] as unknown[], loaded: undefined as unknown, save: vi.fn() }));
vi.mock('../utils/useDesktopAssistant', async (importActual) => ({ ...await importActual<object>(), useDesktopAssistant: (options: unknown) => { mocks.options.push(options); } }));
vi.mock('../services/storage', async (importActual) => ({
  ...await importActual<object>(), loadPersistedState: async () => mocks.loaded, savePersistedState: mocks.save,
}));

const { App } = await import('../App');
const { getInitialState } = await import('../services/storage');

const last = () => mocks.options.at(-1) as Options;
const saves = () => mocks.save.mock.calls.map(([state]) => (state as Saved).settings.desktopAssistantAgent);

async function open(settings: object = {}, platform = 'win32') {
  const initial = getInitialState();
  mocks.loaded = { ...initial, settings: { ...initial.settings, onboardingDone: true, ...settings } };
  const desktopAssistant = { configure: vi.fn(async () => true), start: vi.fn(async () => true) };
  (window as unknown as { yapyap: unknown }).yapyap = { platform, ...(platform === 'win32' ? { desktopAssistant } : {}) };
  render(<App />);
  await waitFor(() => expect(last().active).toBe(true));
  await waitFor(() => expect(mocks.save).toHaveBeenCalled());
  mocks.save.mockClear();
}

beforeAll(() => {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
  HTMLElement.prototype.showPopover = function showPopover() {};
  HTMLElement.prototype.hidePopover = function hidePopover() {};
  Element.prototype.scrollIntoView = function scrollIntoView() {};
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => { mocks.options.length = 0; mocks.save.mockReset().mockResolvedValue(true); });
afterEach(() => { cleanup(); delete window.yapyap; });

it.each([[undefined, false], [false, false], ['true', false], [1, false], [true, true]])('reads a saved %s as %s', async (value, agent) => {
  await open({ desktopAssistantAgent: value });
  expect(last().agent).toBe(agent);
});

it('has no such option off Windows, even when a settings file says it is on', async () => {
  await open({ desktopAssistantAgent: true }, 'darwin');
  expect(mocks.options.every(options => (options as Options).agent === undefined)).toBe(true);
});

it('reads on only after the setting is on disk', async () => {
  await open();
  let written!: (ok: boolean) => void;
  mocks.save.mockReturnValueOnce(new Promise(resolve => { written = resolve; }));
  act(() => last().onEnableAgent!(() => true));
  expect(saves()).toEqual([true]);
  expect(last().agent).toBe(false);
  await act(async () => written(true));
  expect(last().agent).toBe(true);
});

it.each([
  ['is refused', async () => false],
  ['says nothing', async () => undefined],
  ['fails', async () => { throw new Error('disk full'); }],
])('stays off when the save %s, and leaves no copy that says on', async (_name, save) => {
  await open();
  mocks.save.mockImplementationOnce(save);
  await act(async () => last().onEnableAgent!(() => true));
  expect(last().agent).toBe(false);
  expect(saves()).toEqual([true, undefined]);
});

it('stays off when the save ends after the offer did', async () => {
  await open();
  await act(async () => last().onEnableAgent!(() => false));
  expect(last().agent).toBe(false);
  expect(saves()).toEqual([true, undefined]);
});
