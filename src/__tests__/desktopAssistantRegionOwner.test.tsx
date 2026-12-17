// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssistantOwnerEvent } from '../../electron/desktopAssistantProtocol';
import { createDefaultProviders } from '../services/providers/catalog';
import { useDesktopAssistant } from '../utils/useDesktopAssistant';

const mocks = vi.hoisted(() => ({
  captureMic: vi.fn(),
  destination: vi.fn(),
  image: vi.fn(),
  transcribe: vi.fn(),
}));
vi.mock('../utils/audioRecorder', () => ({ startAudioRecording: mocks.captureMic }));
vi.mock('../services/providers/engine', () => ({
  desktopAssistantImageDestination: mocks.destination,
  askDesktopAssistantImage: mocks.image,
  transcribeAudio: mocks.transcribe,
  processTranscriptWithLlm: vi.fn(),
}));

const image = 'data:image/png;base64,Zml4dHVyZQ==';
const provider = { ...createDefaultProviders().openai, apiKey: 'fixture-only' };
const report = vi.fn();
let emit: (event: AssistantOwnerEvent) => void;
function TestOwner() {
  useDesktopAssistant({ active: true, provider, answerProvider: provider, microphoneId: 'default',
    strongNoiseReduction: false, spokenLanguages: [], languageVariants: [] });
  return null;
}
const makeRecorder = () => ({ cancel: vi.fn(), stop: vi.fn() });
const ask = { kind: 'ask-region', id: 'a', session: 's', question: 'Describe this crop.', pngDataUrl: image } as const;

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(window, 'yapyap', { configurable: true, value: {
    desktopAssistant: { ownerReady: vi.fn(), ownerUpdate: report,
      onOwnerEvent: (cb: typeof emit) => { emit = cb; return vi.fn(); } },
  } });
});
afterEach(() => { cleanup(); delete window.yapyap; });

it('stops capture before acknowledging preview and sends exactly once only after the matching approved image event', async () => {
  const recorder = makeRecorder();
  mocks.captureMic.mockResolvedValueOnce(recorder);
  mocks.destination.mockReturnValue('OpenAI');
  mocks.image.mockResolvedValueOnce('A synthetic image. [[YAP_SCREEN:draw]]');
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
  await act(async () => emit({ kind: 'pause-for-region', id: 'a', session: 's' }));
  expect(recorder.cancel).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenLastCalledWith({ phase: 'region-paused', id: 'a', destination: 'OpenAI' });
  expect(recorder.cancel.mock.invocationCallOrder[0]).toBeLessThan(report.mock.invocationCallOrder.at(-1)!);
  expect(mocks.image).not.toHaveBeenCalled();

  await act(async () => emit({ ...ask, session: 'not-the-session' }));
  expect(mocks.image).not.toHaveBeenCalled();
  await act(async () => emit(ask));
  await act(async () => emit(ask));
  expect(mocks.image).toHaveBeenCalledExactlyOnceWith(ask.question, image, provider, expect.any(AbortSignal));
  expect(report).toHaveBeenLastCalledWith({ id: 'a', phase: 'region-answered', text: 'A synthetic image.' });
  expect(mocks.transcribe).not.toHaveBeenCalled();
});

it('cannot send a screenshot for a model that cannot be previewed', async () => {
  mocks.captureMic.mockResolvedValueOnce(makeRecorder());
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
  await act(async () => emit({ kind: 'pause-for-region', id: 'a', session: 's' }));
  expect(report).toHaveBeenLastCalledWith({ phase: 'region-paused', id: 'a', destination: undefined });
  await act(async () => emit(ask));
  expect(mocks.image).not.toHaveBeenCalled();
});

it('aborts an in-flight image answer if the assistant is stopped and ignores a late response', async () => {
  let resolve!: (text: string) => void;
  mocks.captureMic.mockResolvedValueOnce(makeRecorder());
  mocks.destination.mockReturnValue('OpenAI');
  mocks.image.mockImplementationOnce(() => new Promise(next => { resolve = next; }));
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
  await act(async () => emit({ kind: 'pause-for-region', id: 'a', session: 's' }));
  await act(async () => emit(ask));
  const signal = mocks.image.mock.calls[0][3] as AbortSignal;
  await act(async () => emit({ kind: 'cancel', id: 'a', session: 's' }));
  expect(signal.aborted).toBe(true);
  await act(async () => resolve('Should not appear.'));
  expect(report).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'region-answered' }));
});
