// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssistantOwnerEvent } from '../../electron/desktopAssistantProtocol';
import { createDefaultProviders } from '../services/providers/catalog';
import { useDesktopAssistant } from '../utils/useDesktopAssistant';

const mocks = vi.hoisted(() => ({
  captureMic: vi.fn(),
  imageModel: undefined as undefined | { target: unknown } | { reason: string },
  image: vi.fn(),
  transcribe: vi.fn(),
}));
vi.mock('../utils/audioRecorder', () => ({ startAudioRecording: mocks.captureMic }));
vi.mock('../services/providers/engine', () => ({
  ImageModelError: class extends Error {},
  askDesktopAssistantImage: mocks.image,
  transcribeAudio: mocks.transcribe,
  processTranscriptWithLlm: vi.fn(),
}));

const image = 'data:image/png;base64,Zml4dHVyZQ==';
const provider = { ...createDefaultProviders().openai, apiKey: 'fixture-only' };
const report = vi.fn();
let emit: (event: AssistantOwnerEvent) => void;
function TestOwner() {
  useDesktopAssistant({ active: true, provider, answerProvider: provider, imageModel: mocks.imageModel as never, microphoneId: 'default',
    strongNoiseReduction: false, spokenLanguages: [], languageVariants: [] });
  return null;
}
const makeRecorder = () => ({ cancel: vi.fn(), stop: vi.fn() });
const target = { provider, model: 'gpt-4.1', base: 'https://api.openai.com/v1', destination: 'OpenAI · gpt-4.1' };
const ask = { kind: 'ask-region', id: 'a', session: 's', question: 'Describe this crop.', pngDataUrl: image } as const;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.imageModel = { target };
  Object.defineProperty(window, 'yapyap', { configurable: true, value: {
    desktopAssistant: { ownerReady: vi.fn(), ownerUpdate: report,
      onOwnerEvent: (cb: typeof emit) => { emit = cb; return vi.fn(); } },
  } });
});
afterEach(() => { cleanup(); delete window.yapyap; });

it('freezes the image model when a turn starts with a marked area, and sends the spoken question once', async () => {
  mocks.captureMic.mockResolvedValueOnce(makeRecorder());
  mocks.image.mockResolvedValueOnce('A synthetic image. [[YAP_SCREEN:draw]]');
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's', image: true }));
  expect(report).toHaveBeenCalledWith({ phase: 'image-target', id: 'a', destination: 'OpenAI · gpt-4.1' });
  expect(mocks.captureMic).toHaveBeenCalledOnce();
  // A settings change while the user speaks must not redirect the crop.
  mocks.imageModel = { reason: 'changed' };
  expect(mocks.image).not.toHaveBeenCalled();

  await act(async () => emit({ ...ask, session: 'not-the-session' }));
  await act(async () => emit({ ...ask, id: 'other-turn' }));
  expect(mocks.image).not.toHaveBeenCalled();
  await act(async () => emit(ask));
  await act(async () => emit(ask));
  expect(mocks.image).toHaveBeenCalledExactlyOnceWith(ask.question, image, { ...target, provider: { ...provider } }, expect.any(AbortSignal));
  expect(report).toHaveBeenLastCalledWith({ id: 'a', phase: 'region-answered', text: 'A synthetic image.' });
});

it('a turn without a marked area never sends an image', async () => {
  mocks.captureMic.mockResolvedValueOnce(makeRecorder());
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
  expect(report).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'image-target' }));
  await act(async () => emit(ask));
  expect(mocks.image).not.toHaveBeenCalled();
});

it('cannot send a screenshot without an image model, and says why', async () => {
  mocks.imageModel = { reason: 'Your AI model can’t read images.' };
  mocks.captureMic.mockResolvedValueOnce(makeRecorder());
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's', image: true }));
  expect(report).toHaveBeenCalledWith({ phase: 'image-target', id: 'a', reason: 'Your AI model can’t read images.' });
  await act(async () => emit(ask));
  expect(mocks.image).not.toHaveBeenCalled();
});

it('aborts an in-flight image answer if the assistant is stopped and ignores a late response', async () => {
  let resolve!: (text: string) => void;
  mocks.captureMic.mockResolvedValueOnce(makeRecorder());
  mocks.image.mockImplementationOnce(() => new Promise(next => { resolve = next; }));
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's', image: true }));
  await act(async () => emit(ask));
  const signal = mocks.image.mock.calls[0][3] as AbortSignal;
  await act(async () => emit({ kind: 'cancel', id: 'a', session: 's' }));
  expect(signal.aborted).toBe(true);
  await act(async () => resolve('Should not appear.'));
  expect(report).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'region-answered' }));
});
