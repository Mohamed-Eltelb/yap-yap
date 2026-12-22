// @vitest-environment jsdom
// What the app itself passes to the assistant.
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { AgentOwnerOptions } from '../utils/desktopAssistantAgentOwner';

type Options = AgentOwnerOptions & { active: boolean };
const mocks = vi.hoisted(() => ({ options: [] as unknown[], loaded: undefined as unknown, save: vi.fn() }));
vi.mock('../utils/useDesktopAssistant', async (importActual) => ({ ...await importActual<object>(), useDesktopAssistant: (options: unknown) => { mocks.options.push(options); } }));
vi.mock('../services/storage', async (importActual) => ({
  ...await importActual<object>(), loadPersistedState: async () => mocks.loaded, savePersistedState: mocks.save,
}));

const { App } = await import('../App');
const { getInitialState } = await import('../services/storage');

const last = () => mocks.options.at(-1) as Options;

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

it.each([undefined, false, 'true', true])('can always use the mouse and keyboard on Windows, also when an older version saved %s', async (value) => {
  await open({ desktopAssistantAgent: value });
  expect(last().agent).toBe(true);
  // Before the saved settings are read the assistant is not active, so nothing is told where to send anything.
  expect((mocks.options[0] as Options).active).toBe(false);
});

it('has no tasks off Windows', async () => {
  await open({}, 'darwin');
  expect((mocks.options as Options[]).every(options => options.agent === undefined)).toBe(true);
});
