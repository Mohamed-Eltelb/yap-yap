// @vitest-environment jsdom
// What the app itself passes to the assistant: the saved setting, and how "Turn on" saves it.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { SettingsState } from '../types/app';
import type { AgentOwnerOptions } from '../utils/desktopAssistantAgentOwner';

type Options = AgentOwnerOptions & { active: boolean };
type Saved = { settings: SettingsState; history: { text: string }[] };
const mocks = vi.hoisted(() => ({ options: [] as unknown[], loaded: undefined as unknown, save: vi.fn() }));
vi.mock('../utils/useDesktopAssistant', async (importActual) => ({ ...await importActual<object>(), useDesktopAssistant: (options: unknown) => { mocks.options.push(options); } }));
vi.mock('../services/storage', async (importActual) => ({
  ...await importActual<object>(), loadPersistedState: async () => mocks.loaded, savePersistedState: mocks.save,
}));

const { createDesktopAssistantAgentOwner } = await import('../utils/desktopAssistantAgentOwner');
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

it.each([
  ['refused', async () => false],
  ['failed', async () => { throw new Error('disk full'); }],
])('tries once more when taking it back is %s', async (_name, save) => {
  await open();
  mocks.save.mockImplementationOnce(async () => false).mockImplementationOnce(save);
  await act(async () => last().onEnableAgent!(() => true));
  expect(saves()).toEqual([true, undefined, undefined]);
  mocks.save.mockReset().mockResolvedValue(false);
  await act(async () => last().onEnableAgent!(() => true));
  expect(saves()).toEqual([true, undefined, undefined]);
  expect(last().agent).toBe(false);
});

it('stays off when the save ends after the offer did', async () => {
  await open();
  await act(async () => last().onEnableAgent!(() => false));
  expect(last().agent).toBe(false);
  expect(saves()).toEqual([true, undefined]);
});

const toggle = (name: string) => screen.getByRole('switch', { name });
const openSettings = () => { fireEvent.click(screen.getByRole('button', { name: 'Settings' })); };

it.each([['succeeds', true], ['is refused', false]])('keeps what the user changes while the save is pending, when it %s', async (_name, ok) => {
  await open();
  let written!: (saved: boolean) => void;
  mocks.save.mockReturnValueOnce(new Promise(resolve => { written = resolve; }));
  act(() => last().onEnableAgent!(() => true));
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  const file = new File([JSON.stringify([{ text: 'Added meanwhile', createdAt: new Date().toISOString() }])], 'history.json');
  file.text = async () => JSON.stringify([{ text: 'Added meanwhile', createdAt: new Date().toISOString() }]);
  await act(async () => { fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } }); });
  openSettings();
  const sounds = toggle('Interaction sounds').getAttribute('aria-checked') === 'true';
  fireEvent.click(toggle('Interaction sounds'));
  expect(last().agent).toBe(false);
  await act(async () => written(ok));
  expect(last().agent).toBe(ok);
  expect(toggle('Interaction sounds').getAttribute('aria-checked')).toBe(String(!sounds));
  // The last save is what the disk holds.
  const disk = mocks.save.mock.calls.at(-1)![0] as Saved;
  expect(disk.settings).toMatchObject({ interactionSounds: !sounds });
  expect(disk.settings.desktopAssistantAgent === true).toBe(ok);
  expect(disk.history.map(item => item.text)).toContain('Added meanwhile');
});

it('ends the same way after two quick presses of Turn on', async () => {
  await open();
  await act(async () => { last().onEnableAgent!(() => false); last().onEnableAgent!(() => true); });
  expect(last().agent).toBe(true);
  expect(saves().at(-1)).toBe(true);
});

it('ends the task when the switch in Settings is turned off', async () => {
  await open({ desktopAssistantAgent: true, activeLlmProvider: 'groq' });
  const send = vi.fn();
  const provider = { ...last().answerProvider!, apiKey: 'fixture-only' };
  const owner = createDesktopAssistantAgentOwner(send, () => ({ ...last(), answerProvider: provider }));
  owner.settingChanged();
  expect(owner.propose('turn', 'task', [])).toBe(true);
  const { task } = send.mock.calls.at(-1)![0];
  openSettings();
  fireEvent.click(toggle('Let the assistant use my mouse and keyboard'));
  expect(last().agent).toBe(false);
  expect(saves().at(-1)).toBe(false);
  owner.settingChanged();
  expect(send).toHaveBeenLastCalledWith({ phase: 'agent-setting', on: false });
  // Its frozen provider is gone, so a step that was on its way is not sent.
  owner.onEvent({ kind: 'agent-step', id: 'turn', session: 's', task, step: 'x', request: 'r', steps: [], observation: {} as never });
  expect(send).toHaveBeenLastCalledWith({ phase: 'agent-reply', id: 'turn', task, step: 'x' });
});
