// @vitest-environment jsdom
// Starting a dictation while the assistant works on the screen: the user takes over, whichever way they start it.
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { ProviderConfig } from '../types/app';

const mocks = vi.hoisted(() => ({ loaded: undefined as unknown, trigger: undefined as ((mode: string) => void) | undefined, action: undefined as ((action: { type: string }) => void) | undefined }));
vi.mock('../utils/useDesktopAssistant', async (importActual) => ({ ...await importActual<object>(), useDesktopAssistant: () => {} }));
vi.mock('../services/storage', async (importActual) => ({ ...await importActual<object>(), loadPersistedState: async () => mocks.loaded, savePersistedState: async () => true }));
vi.mock('../utils/audioRecorder', async (importActual) => ({ ...await importActual<object>(), startAudioRecording: vi.fn(async () => ({ stop: vi.fn(), cancel: vi.fn() })) }));
vi.mock('../utils/sounds', () => ({ playInteractionSound: vi.fn() }));

const { createDesktopAssistantAgentOwner } = await import('../utils/desktopAssistantAgentOwner');
const { startAudioRecording } = await import('../utils/audioRecorder');
const { takeMicrophoneLease } = await import('../utils/microphoneLease');
const { App } = await import('../App');
const { getInitialState } = await import('../services/storage');

const order: string[] = [];
let stopped!: (done: boolean) => void;
const stopTaskForDictation = vi.fn(() => { order.push('stop'); return new Promise<boolean>((resolve) => { stopped = resolve; }); });
const toggleHud = vi.fn();
let owner: ReturnType<typeof createDesktopAssistantAgentOwner>;

async function open() {
  const initial = getInitialState();
  const groq: ProviderConfig = { ...initial.providers.groq, apiKey: 'fixture-only' };
  mocks.loaded = { ...initial, providers: { ...initial.providers, groq }, settings: { ...initial.settings, onboardingDone: true, activeSttProvider: 'groq' } };
  (window as unknown as { yapyap: unknown }).yapyap = {
    isElectron: true, platform: 'win32', toggleHud,
    desktopAssistant: { configure: vi.fn(async () => true), start: vi.fn(async () => true), stopTaskForDictation },
    onTriggerMode: (cb: (mode: string) => void) => { mocks.trigger = cb; return () => undefined; },
    onHudAction: (cb: (action: { type: string }) => void) => { mocks.action = cb; return () => undefined; },
  };
  render(<App />);
  await waitFor(() => expect(mocks.trigger).toBeDefined());
  owner = createDesktopAssistantAgentOwner(() => {}, () => ({ agent: true, answerProvider: groq }));
}
const hud = () => toggleHud.mock.calls.at(-1)?.[1] as { status?: string; errorText?: string } | undefined;

beforeAll(() => {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.open = false; };
  HTMLElement.prototype.showPopover = function showPopover() {};
  HTMLElement.prototype.hidePopover = function hidePopover() {};
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  order.length = 0;
  mocks.trigger = mocks.action = undefined;
  stopTaskForDictation.mockClear();
  vi.mocked(startAudioRecording).mockClear().mockImplementation(async () => { order.push('record'); return { stop: vi.fn(), cancel: vi.fn() } as never; });
});
afterEach(() => { owner.stop(); cleanup(); delete window.yapyap; });

it('stops the task, waits until it is over and the microphone is free, and then records', async () => {
  await open();
  expect(owner.propose('turn', 'task', [])).toBe(true);
  // The task is asking something, so the assistant holds the microphone.
  const release = takeMicrophoneLease();
  await act(async () => mocks.trigger!('dictate'));
  expect(stopTaskForDictation).toHaveBeenCalledOnce();
  expect(startAudioRecording).not.toHaveBeenCalled();
  await act(async () => stopped(true));
  expect(startAudioRecording).not.toHaveBeenCalled();
  release();
  await waitFor(() => expect(startAudioRecording).toHaveBeenCalledOnce());
  expect(order).toEqual(['stop', 'record']);
  // The HUD is told after the next render.
  await waitFor(() => expect(hud()?.status).toBe('recording'));
});

it('calls the dictation off with a second press meanwhile, and on again with a third', async () => {
  await open();
  const press = async () => { await new Promise((resolve) => setTimeout(resolve, 360)); await act(async () => mocks.trigger!('dictate')); };
  owner.propose('turn', 'task', []);
  await press();
  await press();
  await act(async () => stopped(true));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(startAudioRecording).not.toHaveBeenCalled();
  expect(hud()?.status ?? 'idle').toBe('idle');
  // The next one starts as usual.
  owner.propose('turn', 'task', []);
  await press();
  await press();
  await press();
  expect(stopTaskForDictation).toHaveBeenCalledTimes(2);
  await act(async () => stopped(true));
  await waitFor(() => expect(startAudioRecording).toHaveBeenCalledOnce());
});

it('goes on when main cannot be asked, as long as the microphone is free', async () => {
  await open();
  owner.propose('turn', 'task', []);
  stopTaskForDictation.mockImplementationOnce(() => Promise.reject(new Error('gone')));
  await act(async () => mocks.trigger!('dictate'));
  await waitFor(() => expect(startAudioRecording).toHaveBeenCalledOnce());
});

it('asks for nothing when no task runs, and still refuses a microphone that is taken', async () => {
  await open();
  const release = takeMicrophoneLease();
  await act(async () => mocks.trigger!('dictate'));
  expect(stopTaskForDictation).not.toHaveBeenCalled();
  expect(startAudioRecording).not.toHaveBeenCalled();
  await waitFor(() => expect(hud()).toMatchObject({ status: 'error', errorText: expect.stringContaining('Finish Desktop Assistant') }));
  release();
  // Retry on the HUD is another way to start one.
  expect(owner.propose('turn', 'task', [])).toBe(true);
  await act(async () => mocks.action!({ type: 'retry' }));
  expect(stopTaskForDictation).toHaveBeenCalledOnce();
  await act(async () => stopped(true));
  await waitFor(() => expect(startAudioRecording).toHaveBeenCalledOnce());
});
