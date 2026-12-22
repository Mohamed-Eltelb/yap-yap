// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssistantOwnerEvent } from '../../electron/desktopAssistantProtocol';
import type { RecorderSession } from '../utils/audioRecorder';
import { useDesktopAssistant, ASSISTANT_END_OF_SPEECH_MS, ASSISTANT_QUIET_LEAD_IN_MS } from '../utils/useDesktopAssistant';
import { createDefaultProviders } from '../services/providers/catalog';

const mocks = vi.hoisted(() => ({ record: vi.fn(), transcribe: vi.fn(), answer: vi.fn(), pick: vi.fn(), explain: vi.fn(), live: vi.fn() }));
vi.mock('../services/live', () => ({ startLiveTranscription: mocks.live }));
vi.mock('../utils/audioRecorder', () => ({ startAudioRecording: mocks.record }));
vi.mock('../services/providers/engine', () => ({ transcribeAudio: mocks.transcribe, processTranscriptWithLlm: mocks.answer, pickDesktopAssistantControl: mocks.pick, explainDesktopAssistantCommand: mocks.explain }));

let emit: (event: AssistantOwnerEvent) => void;
const report = vi.fn();
function TestOwner({ commands = true, liveTranscription }: { commands?: boolean; liveTranscription?: boolean }) {
  useDesktopAssistant({
    active: true, commands, dictionaryWords: ['Typeless', 'Wispr Flow'],
    provider: { ...createDefaultProviders().openai, apiKey: 'fixture-only' },
    answerProvider: { ...createDefaultProviders().openai, apiKey: 'fixture-only' },
    microphoneId: 'default', strongNoiseReduction: false, spokenLanguages: [], languageVariants: [], liveTranscription,
  });
  return null;
}
function fakeRecorder() {
  return {
    cancel: vi.fn(), pause: vi.fn(), resume: vi.fn(),
    stop: vi.fn(async () => ({
      blob: new Blob(['silence fixture']), durationMs: 400, dataUrl: '',
      mimeType: 'audio/webm', heardSpeech: true,
    })),
  } satisfies RecorderSession;
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.clearAllMocks();
  Object.defineProperty(window, 'yapyap', { configurable: true, value: {
    desktopAssistant: {
      ownerReady: vi.fn(),
      ownerUpdate: report,
      onOwnerEvent: (cb: typeof emit) => { emit = cb; return vi.fn(); },
    },
  } });
});
afterEach(() => { cleanup(); delete window.yapyap; vi.useRealTimers(); });

it('stops the mic and transcribes a finalized utterance after a pause without manual input', async () => {
  const recorder = fakeRecorder();
  mocks.record.mockResolvedValueOnce(recorder);
  mocks.transcribe.mockResolvedValueOnce('Open Zed.');
  render(<TestOwner />);
  expect(mocks.record).not.toHaveBeenCalled();
  await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
  expect(report).toHaveBeenCalledWith({ phase: 'listening', id: 'a' });
  const frame = mocks.record.mock.calls[0][2].onSpeechFrame;
  frame(true); frame(true); frame(true);
  await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS - 100);
  frame(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(mocks.transcribe).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  expect(recorder.stop).toHaveBeenCalledOnce();
  expect(recorder.stop.mock.invocationCallOrder[0]).toBeLessThan(mocks.transcribe.mock.invocationCallOrder[0]);
  // The user's dictionary goes to speech-to-text, so names like Typeless are heard their way.
  expect(mocks.transcribe).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ dictionaryWords: ['Typeless', 'Wispr Flow'] }));
  expect(report).toHaveBeenLastCalledWith({ phase: 'transcribed', id: 'a', text: 'Open Zed.', approval: 'safe' });
  await act(async () => emit({ kind: 'discard-speech', id: 'a' }));
  await act(async () => emit({ kind: 'ask', id: 'a' }));
  expect(mocks.answer).not.toHaveBeenCalled();
});

it('immediately closes a recorder resolving after the turn was cancelled and sends no audio', async () => {
  let resolve: (recorder: RecorderSession) => void = () => {};
  const recorder = fakeRecorder();
  mocks.record.mockImplementationOnce(() => new Promise(next => { resolve = next; }));
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'b', session: 's' }));
  await act(async () => emit({ kind: 'cancel', id: 'b', session: 's' }));
  await act(async () => resolve(recorder));
  expect(recorder.cancel).toHaveBeenCalledOnce();
  expect(report).not.toHaveBeenCalled();
  expect(mocks.transcribe).not.toHaveBeenCalled();
});

it('takes typed words without the microphone', async () => {
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 't', session: 's', quiet: true }));
  await act(async () => emit({ kind: 'typed', id: 't', session: 'old', text: 'no' }));
  expect(report).not.toHaveBeenCalled();
  await act(async () => emit({ kind: 'typed', id: 't', session: 's', text: 'Open Zed.' }));
  expect(report.mock.calls.map(([msg]) => msg.phase)).toEqual(['listening', 'thinking', 'transcribed']);
  expect(report).toHaveBeenLastCalledWith({ phase: 'transcribed', id: 't', text: 'Open Zed.', approval: 'safe' });
  expect(mocks.record).not.toHaveBeenCalled();
});

it('lets go of the microphone when muted, and opens it again in the next session only', async () => {
  const recorder = fakeRecorder();
  mocks.record.mockResolvedValue(recorder);
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'm', session: 's' }));
  await act(async () => emit({ kind: 'mute', on: true }));
  expect(recorder.cancel).toHaveBeenCalledOnce();
  await act(async () => emit({ kind: 'start', id: 'n', session: 's' }));
  expect(mocks.record).toHaveBeenCalledOnce();
  await act(async () => emit({ kind: 'start', id: 'o', session: 'next' }));
  expect(mocks.record).toHaveBeenCalledTimes(2);
});

it('reports speech strength and returns the meter to zero on quiet frames', async () => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
  const [, levels, { onSpeechFrame }] = mocks.record.mock.calls[0];
  onSpeechFrame(false);
  levels([0.4, 0.6]);
  expect(report).toHaveBeenLastCalledWith({ id: 'a', phase: 'listening' });
  onSpeechFrame(true);
  levels([0.2, 0.4]);
  expect(report).toHaveBeenLastCalledWith({ id: 'a', phase: 'level', level: expect.closeTo(0.6) });
  vi.advanceTimersByTime(50);
  onSpeechFrame(false);
  levels([0.2, 0.4]);
  expect(report).toHaveBeenLastCalledWith({ id: 'a', phase: 'level', level: 0 });
});

it('stays listening beyond the old quiet timeout, ignores isolated peaks, and hears a later command', async () => {
  const recorder = fakeRecorder();
  mocks.record.mockResolvedValueOnce(recorder);
  mocks.transcribe.mockResolvedValueOnce('Open Discord.');
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'idle', session: 's' }));
  const options = mocks.record.mock.calls[0][2];
  expect(options.maxQuietLeadInMs).toBe(ASSISTANT_QUIET_LEAD_IN_MS);
  for (let i = 0; i < 4; i++) {
    options.onSpeechFrame(true);
    await vi.advanceTimersByTimeAsync(5_500);
  }
  expect(recorder.cancel).not.toHaveBeenCalled();
  expect(recorder.stop).not.toHaveBeenCalled();
  expect(mocks.transcribe).not.toHaveBeenCalled();
  expect(report).toHaveBeenLastCalledWith({ phase: 'listening', id: 'idle' });
  options.onSpeechFrame(true); options.onSpeechFrame(true); options.onSpeechFrame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  expect(recorder.stop).toHaveBeenCalledOnce();
  expect(mocks.transcribe).toHaveBeenCalledOnce();
  expect(report).toHaveBeenLastCalledWith({ phase: 'transcribed', id: 'idle', text: 'Open Discord.', approval: 'safe' });
});

it('does not upload an empty local recording and never retries after the controlling session stops', async () => {
  const recorder = fakeRecorder();
  recorder.stop.mockResolvedValueOnce({
    blob: new Blob([]), durationMs: 400, dataUrl: '', mimeType: 'audio/webm', heardSpeech: true,
  });
  mocks.record.mockResolvedValueOnce(recorder);
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'empty', session: 's' }));
  const frame = mocks.record.mock.calls[0][2].onSpeechFrame;
  frame(true); frame(true); frame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  expect(report).toHaveBeenLastCalledWith({ phase: 'empty-turn', id: 'empty' });
  expect(mocks.transcribe).not.toHaveBeenCalled();
  await act(async () => emit({ kind: 'cancel', id: 'empty', session: 's' }));
  await vi.advanceTimersByTimeAsync(180_000);
  expect(mocks.record).toHaveBeenCalledOnce();
  expect(mocks.answer).not.toHaveBeenCalled();
});

it('classifies empty speech-provider output as recoverable and accepts a later turn', async () => {
  mocks.record.mockResolvedValueOnce(fakeRecorder()).mockResolvedValueOnce(fakeRecorder());
  mocks.transcribe.mockResolvedValueOnce('   ').mockResolvedValueOnce('Open Zed.');
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'noise', session: 's' }));
  const firstFrame = mocks.record.mock.calls[0][2].onSpeechFrame;
  firstFrame(true); firstFrame(true); firstFrame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  expect(report).toHaveBeenLastCalledWith({ phase: 'empty-turn', id: 'noise' });
  await act(async () => emit({ kind: 'start', id: 'real', session: 's' }));
  firstFrame(true); firstFrame(true); firstFrame(true);
  await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS);
  expect(mocks.transcribe).toHaveBeenCalledOnce();
  const secondFrame = mocks.record.mock.calls[1][2].onSpeechFrame;
  secondFrame(true); secondFrame(true); secondFrame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  expect(report).toHaveBeenLastCalledWith({ phase: 'transcribed', id: 'real', text: 'Open Zed.', approval: 'safe' });
  expect(mocks.answer).not.toHaveBeenCalled();
});

it('hands questions to Ask Anything only after main requests it, aborting when the visible session stops', async () => {
  let resolve: (out: {answer: string}) => void = () => {};
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.transcribe.mockResolvedValueOnce('What is a comet?');
  mocks.answer.mockImplementationOnce((_q, _mode, _provider, options) => {
    options.onWebSearch();
    return new Promise(next => { resolve = next; });
  });
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'q', session: 's' }));
  const frame = mocks.record.mock.calls[0][2].onSpeechFrame;
  frame(true); frame(true); frame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  expect(mocks.answer).not.toHaveBeenCalled();
  await act(async () => emit({ kind: 'ask', id: 'q' }));
  expect(mocks.answer).toHaveBeenCalledExactlyOnceWith('What is a comet?', 'ask', expect.anything(),
    expect.objectContaining({ canOpenWebsites: false, dictionaryWords: ['Typeless', 'Wispr Flow'], signal: expect.anything() }));
  expect(report).toHaveBeenLastCalledWith({ phase: 'searching', id: 'q' });
  const signal = mocks.answer.mock.calls[0][3].signal;
  await act(async () => emit({ kind: 'cancel', id: 'q', session: 's' }));
  expect(signal.aborted).toBe(true);
  await act(async () => resolve({ answer: 'Old result must not display' }));
  expect(report).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'answered' }));
});

it('gives a follow-up every earlier outcome main reports, not only model answers', async () => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.transcribe.mockResolvedValueOnce('Highlight it again');
  mocks.answer.mockResolvedValueOnce({ answer: '[[YAP_HIGHLIGHT:Disconnect]]' });
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
  await act(async () => emit({ kind: 'remember', session: 'other', question: 'Ignored', answer: 'Other session' }));
  await act(async () => emit({ kind: 'remember', session: 's', question: 'Highlight the end call button', answer: 'I highlighted “Disconnect” for a few seconds.' }));
  const frame = mocks.record.mock.calls[0][2].onSpeechFrame;
  frame(true); frame(true); frame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  await act(async () => emit({ kind: 'ask', id: 'a' }));
  expect(mocks.answer.mock.calls[0][3].desktopAssistant.previous).toEqual([
    { question: 'Highlight the end call button', answer: 'I highlighted “Disconnect” for a few seconds.' },
  ]);
});

it.each([
  { answer: '[[YAP_ACTION:memory]]', expected: 'propose-action' },
  { answer: '[[YAP_ACTION:memory]]', searchedWeb: true, expected: 'answered' },
  { answer: '[[YAP_ACTION:memory]]\n[[YAP_ACTION:uptime]]', expected: 'answered' },
  { answer: '[[YAP_ACTION:run-shell]]', expected: 'answered' },
  { answer: '[[YAP_OPEN_APP:Google Chrome]]', expected: 'propose-app' },
  { answer: '[[YAP_OPEN_APP:C:\\Windows\\cmd.exe]]', expected: 'answered' },
])('only sends an exact allowlisted model reply for local review: %j', async ({ expected, ...reply }) => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.transcribe.mockResolvedValueOnce('How much RAM is left on this laptop?');
  mocks.answer.mockImplementationOnce((_q, _mode, _provider, options) => {
    for (const text of ['[', '[[YAP_', reply.answer]) options.onAnswerPreview(text);
    return Promise.resolve(reply);
  });
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'ram', session: 's' }));
  const frame = mocks.record.mock.calls[0][2].onSpeechFrame;
  frame(true); frame(true); frame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  await act(async () => emit({ kind: 'ask', id: 'ram', appNotFound: true }));
  expect(mocks.answer.mock.calls[0][3].desktopAssistant.appNotFound).toBe(true);
  expect(report).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'answer-preview' }));
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({
    id: 'ram', phase: expected, ...(expected === 'propose-action' ? { action: 'memory' } : {}),
    ...(expected === 'propose-app' ? { name: 'Google Chrome' } : {}),
  }));
});

it.each([
  '[[YAP_OFFER:bluetooth-settings]]\nPut your headphones in pairing mode.',
  'Put your headphones in pairing mode.',
])('keeps practical Bluetooth advice and passes an offer, including on a plain response', async answer => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.transcribe.mockResolvedValueOnce('My headphones aren’t connecting.');
  mocks.answer.mockResolvedValueOnce({ answer });
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'bluetooth', session: 's' }));
  const frame = mocks.record.mock.calls[0][2].onSpeechFrame;
  frame(true); frame(true); frame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  await act(async () => emit({ kind: 'ask', id: 'bluetooth' }));
  expect(report).toHaveBeenLastCalledWith({
    id: 'bluetooth', phase: 'offer', action: 'bluetooth-settings', text: 'Put your headphones in pairing mode.',
  });
});

it.each([
  ['[[YAP_OFFER:default-apps]]', { phase: 'offer', action: 'default-apps', text: 'You can do this in default app settings.' }],
  ['[[YAP_OFFER:default-apps]]\n\n', { phase: 'offer', action: 'default-apps', text: 'You can do this in default app settings.' }],
  // No such page.
  ['[[YAP_OFFER:mute-output]]', { phase: 'answered', text: 'I didn’t get an answer from the AI. Please say it again.' }],
])('offers the page when the advice is missing, if there is such a page: %j', async (answer, expected) => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.transcribe.mockResolvedValueOnce('Where do I pick my browser?');
  mocks.answer.mockResolvedValueOnce({ answer });
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'page', session: 's' }));
  const frame = mocks.record.mock.calls[0][2].onSpeechFrame;
  frame(true); frame(true); frame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  await act(async () => emit({ kind: 'ask', id: 'page' }));
  expect(report).toHaveBeenLastCalledWith({ id: 'page', ...expected });
});

it.each([
  { answer: '[[YAP_RUN:ipconfig]]', expected: 'propose-command' },
  // Written after a web search: still shown, but always for approval.
  { answer: '[[YAP_RUN:ipconfig]]', searchedWeb: true, expected: 'propose-command', approval: 'ask' },
  { answer: '[[YAP_RUN:ipconfig]]', commands: false, expected: 'answered' },
  { answer: '[[YAP_RUN:ipconfig]] and [[YAP_RUN:whoami]]', expected: 'answered' },
])('proposes a command for review only from a single marker with commands on: %j', async ({ expected, commands, approval, ...reply }) => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.transcribe.mockResolvedValueOnce('What is my IP address?');
  mocks.answer.mockResolvedValueOnce(reply);
  render(<TestOwner commands={commands} />);
  await act(async () => emit({ kind: 'start', id: 'ip', session: 's' }));
  const frame = mocks.record.mock.calls[0][2].onSpeechFrame;
  frame(true); frame(true); frame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  await act(async () => emit({ kind: 'ask', id: 'ip' }));
  expect(mocks.answer.mock.calls[0][3].desktopAssistant.commands).toBe(commands ?? true);
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({
    id: 'ip', phase: expected, ...(expected === 'propose-command' ? { command: 'ipconfig', approval: approval ?? 'safe' } : {}),
  }));
});

it('asks the model which visible control the user described, only for the current session', async () => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.pick.mockResolvedValueOnce('Disconnect');
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'd', session: 's' }));
  const names = ['Mute', 'Deafen', 'Disconnect'];
  await act(async () => emit({ kind: 'pick-control', id: 'd', session: 'other', request: 'the button that ends the call', window: 'Discord', names, kinds: [] }));
  expect(mocks.pick).not.toHaveBeenCalled();
  await act(async () => emit({ kind: 'pick-control', id: 'd', session: 's', request: 'the button that ends the call', window: 'Discord', names, kinds: [] }));
  expect(mocks.pick).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'the button that ends the call', 'Discord', names, expect.any(AbortSignal), []);
  expect(report).toHaveBeenLastCalledWith({ id: 'd', phase: 'picked-control', name: 'Disconnect' });
});

it('answers the question from an approved command\u2019s output, and falls back to the output if that fails', async () => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.explain.mockResolvedValueOnce({ text: 'Yes, Firefox 162.0.1 is installed. [[YAP_RUN:del x]]', searchedWeb: false }).mockRejectedValueOnce(new Error('offline'));
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'c', session: 's' }));
  // The conversation so far goes along, so "check it for me" keeps its meaning.
  await act(async () => emit({ kind: 'remember', session: 's', question: 'Is my Firefox up to date?', answer: 'Firefox is installed.' }));
  const event = { kind: 'explain-command' as const, id: 'c', session: 's', request: 'Is Firefox installed?', steps: [{ command: 'Get-ItemProperty …', output: 'DisplayName : Mozilla Firefox' }], fallback: 'DisplayName : Mozilla Firefox', more: false };
  await act(async () => emit(event));
  expect(mocks.explain).toHaveBeenCalledWith(expect.anything(), 'Is Firefox installed?', [{ command: 'Get-ItemProperty …', output: 'DisplayName : Mozilla Firefox' }], expect.any(AbortSignal), false, expect.any(Function),
    [{ question: 'Is my Firefox up to date?', answer: 'Firefox is installed.' }], undefined);
  expect(report).toHaveBeenLastCalledWith({ id: 'c', phase: 'answered', text: 'Yes, Firefox 162.0.1 is installed.' });
  await act(async () => emit(event));
  expect(report).toHaveBeenLastCalledWith({ id: 'c', phase: 'answered', text: 'DisplayName : Mozilla Firefox' });
});

it('turns a follow-up command from the model into a new approval, only when more are allowed', async () => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.explain.mockResolvedValue({ text: 'Not there; checking the per-user apps.\n[[YAP_RUN:Get-ChildItem $env:LOCALAPPDATA]]', searchedWeb: false });
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'm', session: 's' }));
  const event = { kind: 'explain-command' as const, id: 'm', session: 's', request: 'Where is Typeless installed?', steps: [{ command: 'Get-Item x', output: 'not found' }], fallback: 'not found', more: true };
  await act(async () => emit(event));
  expect(mocks.explain).toHaveBeenLastCalledWith(expect.anything(), 'Where is Typeless installed?', [{ command: 'Get-Item x', output: 'not found' }], expect.any(AbortSignal), true, expect.any(Function), [], undefined);
  expect(report).toHaveBeenLastCalledWith({ id: 'm', phase: 'propose-command', command: 'Get-ChildItem $env:LOCALAPPDATA', approval: 'safe' });
  await act(async () => emit({ ...event, more: false }));
  expect(report).toHaveBeenLastCalledWith({ id: 'm', phase: 'answered', text: 'Not there; checking the per-user apps.' });
});

it('always asks before a follow-up command written after a web search', async () => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.explain.mockImplementation(async (...args: unknown[]) => {
    (args[5] as () => void)();
    return { text: 'The docs say to check this.\n[[YAP_RUN:Get-ChildItem $env:LOCALAPPDATA]]', searchedWeb: true };
  });
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'w', session: 's' }));
  await act(async () => emit({ kind: 'explain-command', id: 'w', session: 's', request: 'Where is Typeless installed?', steps: [{ command: 'Get-Item x', output: 'not found' }], fallback: 'not found', more: true }));
  expect(report).toHaveBeenCalledWith({ id: 'w', phase: 'searching' });
  expect(report).toHaveBeenLastCalledWith({ id: 'w', phase: 'propose-command', command: 'Get-ChildItem $env:LOCALAPPDATA', approval: 'ask' });
});

it('asks when the reply reports a web search that was never streamed, as Gemini does', async () => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.explain.mockResolvedValue({ text: 'The docs say to check this.\n[[YAP_RUN:Get-ChildItem $env:LOCALAPPDATA]]', searchedWeb: true });
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'g', session: 's' }));
  await act(async () => emit({ kind: 'explain-command', id: 'g', session: 's', request: 'Where is Typeless installed?', steps: [{ command: 'Get-Item x', output: 'not found' }], fallback: 'not found', more: true }));
  expect(report).not.toHaveBeenCalledWith({ id: 'g', phase: 'searching' });
  expect(report).toHaveBeenLastCalledWith({ id: 'g', phase: 'propose-command', command: 'Get-ChildItem $env:LOCALAPPDATA', approval: 'ask' });
});

it('lets a read-only one run for a follow-up command written without a web search', async () => {
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.explain.mockResolvedValue({ text: 'Checking the per-user apps.\n[[YAP_RUN:Get-ChildItem $env:LOCALAPPDATA]]', searchedWeb: false });
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'f', session: 's' }));
  await act(async () => emit({ kind: 'explain-command', id: 'f', session: 's', request: 'Where is Typeless installed?', steps: [{ command: 'Get-Item x', output: 'not found' }], fallback: 'not found', more: true }));
  expect(report).toHaveBeenLastCalledWith({ id: 'f', phase: 'propose-command', command: 'Get-ChildItem $env:LOCALAPPDATA', approval: 'safe' });
});

function fakeLive(text: Promise<string>) {
  return { providerId: 'openai' as const, input: { kind: 'pcm16' as const, sampleRate: 24000 }, push: vi.fn(), pause: vi.fn(), resume: vi.fn(), finish: vi.fn(() => text), abort: vi.fn() };
}
async function speakAndPause() {
  const frame = mocks.record.mock.calls[0][2].onSpeechFrame;
  frame(true); frame(true); frame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS + 10); });
}

it('streams the audio live while the user speaks and uses that text without uploading', async () => {
  const live = fakeLive(Promise.resolve('Open Typeless.'));
  mocks.live.mockReturnValueOnce(live);
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  render(<TestOwner liveTranscription />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
  expect(mocks.live).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ dictionaryWords: ['Typeless', 'Wispr Flow'] }));
  const { pcm } = mocks.record.mock.calls[0][2].taps;
  pcm.onFrame(new Int16Array(4));
  expect(live.push).toHaveBeenCalledOnce();
  await speakAndPause();
  expect(mocks.transcribe).not.toHaveBeenCalled();
  expect(report).toHaveBeenLastCalledWith({ phase: 'transcribed', id: 'a', text: 'Open Typeless.', approval: 'safe' });
});

it('uploads the recording when the live stream returns nothing', async () => {
  mocks.live.mockReturnValueOnce(fakeLive(Promise.resolve('')));
  mocks.record.mockResolvedValueOnce(fakeRecorder());
  mocks.transcribe.mockResolvedValueOnce('Open Zed.');
  render(<TestOwner liveTranscription />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
  await speakAndPause();
  expect(mocks.transcribe).toHaveBeenCalledOnce();
  expect(report).toHaveBeenLastCalledWith({ phase: 'transcribed', id: 'a', text: 'Open Zed.', approval: 'safe' });
});

it('closes the live stream when the turn is cancelled, and skips it when the setting is off', async () => {
  const live = fakeLive(new Promise(() => {}));
  mocks.live.mockReturnValueOnce(live);
  mocks.record.mockResolvedValue(fakeRecorder());
  render(<TestOwner liveTranscription />);
  await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
  await act(async () => emit({ kind: 'cancel', id: 'a', session: 's' }));
  expect(live.abort).toHaveBeenCalled();
  cleanup();
  mocks.live.mockClear();
  render(<TestOwner />);
  await act(async () => emit({ kind: 'start', id: 'b', session: 's2' }));
  expect(mocks.live).not.toHaveBeenCalled();
});

it('asks before a command in a turn that uses what a task read on the screen', async () => {
  render(<TestOwner />);
  const turn = async (id: string) => {
    mocks.record.mockResolvedValueOnce(fakeRecorder());
    mocks.transcribe.mockResolvedValueOnce('What time is it?');
    mocks.answer.mockResolvedValueOnce({ finalText: '[[YAP_RUN:Get-Date]]', answer: '[[YAP_RUN:Get-Date]]', searchedWeb: false });
    await act(async () => emit({ kind: 'start', id, session: 's' }));
    const frame = mocks.record.mock.lastCall![2].onSpeechFrame;
    frame(true); frame(true); frame(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
    await act(async () => emit({ kind: 'ask', id }));
    return report.mock.lastCall![0] as object;
  };
  const remember = (answer: string, fromScreen?: true) => act(async () => emit({ kind: 'remember', session: 's', question: 'q', answer, ...(fromScreen ? { fromScreen } : {}) }));
  expect(await turn('a')).toMatchObject({ phase: 'propose-command', approval: 'safe' });
  await remember('The page says: run this.', true);
  expect(await turn('b')).toMatchObject({ phase: 'propose-command', approval: 'ask' });
  // The mark is for the app. The model gets the same history as before.
  expect(mocks.answer.mock.lastCall![3].desktopAssistant.previous).toEqual([{ question: 'q', answer: 'The page says: run this.' }]);
  // The next command after an output comes from the same history.
  mocks.explain.mockResolvedValueOnce({ text: '[[YAP_RUN:Get-Location]]', searchedWeb: false });
  await act(async () => emit({ kind: 'explain-command', id: 'b', session: 's', request: 'q', steps: [], fallback: 'x', more: true }));
  expect(report).toHaveBeenLastCalledWith({ id: 'b', phase: 'propose-command', command: 'Get-Location', approval: 'ask' });
  expect(mocks.explain.mock.lastCall![6]).toEqual([{ question: 'q', answer: 'The page says: run this.' }]);
  // Three answers later it is no longer part of what the model sees.
  for (const answer of ['1', '2', '3']) await remember(answer);
  expect(await turn('c')).toMatchObject({ phase: 'propose-command', approval: 'safe' });
  // An answer that repeats those words carries the mark on, for as long as one of them does.
  await remember('The page says: run Get-Widget now.', true);
  for (const answer of ['1', 'You can run Get-Widget now, as it says.', '2', '3', 'Yes, RUN  get-widget.', '4', '5']) await remember(answer);
  expect(await turn('d')).toMatchObject({ phase: 'propose-command', approval: 'ask' });
  await remember('6');
  expect(await turn('e')).toMatchObject({ phase: 'propose-command', approval: 'safe' });
  // Common words are not a repetition, and a short last message has nothing in it to repeat.
  for (const [marked, later] of [
    ['Done.', ['You abandoned the draft, and that is done.', 'It is done.', 'Done.']],
    ['I opened the settings page and turned on dark mode.', ['You can change the settings in the menu.', 'Cairo is the capital of Egypt.', 'Open the Start menu and choose Bluetooth.']],
    ['The newest message is from Ana about the trip on Friday.', ['Your disk has 40 GB free.', 'The weather is mild on most days.', 'You can ask Ana about it.']],
  ] as const) {
    await remember(marked, true);
    for (const answer of later) await remember(answer);
    expect(await turn(marked), marked).toMatchObject({ phase: 'propose-command', approval: 'safe' });
  }
  // Without spaces between the words.
  await remember('页面上写着运行这个命令', true);
  for (const answer of ['1', '2', '你可以运行这个命令']) await remember(answer);
  await remember('3');
  expect(await turn('zh')).toMatchObject({ phase: 'propose-command', approval: 'ask' });
});
