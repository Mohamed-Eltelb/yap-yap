// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantOwnerEvent, AssistantOwnerUpdate } from '../../electron/desktopAssistantProtocol';
import type { ModelObservation } from '../../electron/desktopAssistantAgentActions';
import { createDefaultProviders } from '../services/providers/catalog';
import type { ProviderConfig } from '../types/app';
import { ImageModelError } from '../services/providers/engine';
import { desktopAssistantAgentDestinations, sameWords } from '../utils/desktopAssistantAgentOwner';
import { useDesktopAssistant, ASSISTANT_END_OF_SPEECH_MS } from '../utils/useDesktopAssistant';

const mocks = vi.hoisted(() => ({ record: vi.fn(), transcribe: vi.fn(), answer: vi.fn(), next: vi.fn(), check: vi.fn(), aside: vi.fn() }));
vi.mock('../services/live', () => ({ startLiveTranscription: vi.fn() }));
vi.mock('../utils/audioRecorder', () => ({ startAudioRecording: mocks.record }));
vi.mock('../services/providers/engine', () => ({ ImageModelError: class extends Error { constructor(message: string, readonly final = false) { super(message); } }, transcribeAudio: mocks.transcribe, processTranscriptWithLlm: mocks.answer, nextDesktopAssistantAgentStep: mocks.next, checkDesktopAssistantAsked: mocks.check, answerDesktopAssistantAside: mocks.aside }));

const openai: ProviderConfig = { ...createDefaultProviders().openai, apiKey: 'fixture-key', llmModel: 'model-a' };
const imageTarget = (destination: string) => ({ target: { provider: { ...openai }, model: 'eyes', base: 'https://example.com', destination } });
const observation = { window: { title: 'T', process: 'p' }, elements: [], windows: [] } as unknown as ModelObservation;

type Props = { agent?: true; provider?: ProviderConfig; image?: ReturnType<typeof imageTarget> | { reason: string }; active?: boolean; wishes?: string };
function Owner({ agent, provider = openai, image, active = true, wishes }: Props) {
  useDesktopAssistant({
    active, agent, provider: openai, answerProvider: provider, imageModel: image, wishes,
    microphoneId: 'default', strongNoiseReduction: false, spokenLanguages: [], languageVariants: [],
  });
  return null;
}

let emit: (event: AssistantOwnerEvent) => void;
let reports: AssistantOwnerUpdate[];
type WithPhase<U, P> = U extends { phase: infer Q } ? (P extends Q ? U : never) : never;
const of = <P extends AssistantOwnerUpdate['phase']>(phase: P) => reports.filter(r => r.phase === phase) as WithPhase<AssistantOwnerUpdate, P>[];
beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  vi.resetAllMocks();
  reports = [];
  Object.defineProperty(window, 'yapyap', { configurable: true, value: { desktopAssistant: {
    ownerReady: () => reports.push({ phase: 'ready' } as never), ownerUpdate: (u: AssistantOwnerUpdate) => reports.push(u),
    onOwnerEvent: (cb: typeof emit) => { emit = cb; return vi.fn(); },
  } } });
});
afterEach(() => { cleanup(); delete window.yapyap; vi.useRealTimers(); });

/** Says something, and lets the model answer it with `reply`. */
async function ask(reply: string, id = 'a', searchedWeb = false, event: { several?: true; sees?: true; said?: string } = {}) {
  const { said = 'Mute me in the call.', ...flags } = event;
  mocks.record.mockResolvedValueOnce({ cancel: vi.fn(), pause: vi.fn(), resume: vi.fn(),
    stop: async () => ({ blob: new Blob(['x']), durationMs: 400, dataUrl: '', mimeType: 'audio/webm', heardSpeech: true }) });
  mocks.transcribe.mockResolvedValueOnce(said);
  mocks.answer.mockResolvedValueOnce({ finalText: reply, answer: reply, searchedWeb });
  await act(async () => emit({ kind: 'start', id, session: 's' }));
  const frame = mocks.record.mock.calls.at(-1)![2].onSpeechFrame;
  frame(true); frame(true); frame(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
  await act(async () => emit({ kind: 'ask', id, ...flags }));
}
const step = (task: string, id = 'step-1', extra = {}) => act(async () => emit({
  kind: 'agent-step', id: 'a', session: 's', task, step: id, request: 'Mute me in the call.', steps: [], observation, ...extra }));

it('says nothing about tasks, to main or to the model, without the option', async () => {
  render(<Owner />);
  await ask('[[YAP_TASK]]');
  expect(of('agent-setting')).toEqual([]);
  expect(mocks.answer.mock.calls[0][3].desktopAssistant).not.toHaveProperty('agent');
  expect(of('propose-task')).toEqual([]);
  expect(JSON.stringify(reports)).not.toContain('YAP_TASK');
});

it('tells the model about tasks', async () => {
  render(<Owner agent />);
  await ask('Hello.');
  expect(mocks.answer.mock.calls[0][3].desktopAssistant).toMatchObject({ agent: true });
});

it('proposes a task with its destinations', async () => {
  render(<Owner agent image={imageTarget('Gemini · eyes')} />);
  await ask('[[YAP_TASK]]');
  expect(of('propose-task')).toEqual([{ phase: 'propose-task', id: 'a', task: expect.any(String), destinations: { text: 'OpenAI · model-a', image: 'Gemini · eyes' } }]);
});

it.each([['no AI model is set up', undefined], ['its key is missing', { ...openai, apiKey: '' }]])('says what to set up when %s, and looks at nothing', async (_name, provider) => {
  const view = render(<Owner agent image={imageTarget('Gemini · eyes')} provider={{ ...openai, apiKey: '' }} />);
  if (!provider) view.rerender(<Owner agent provider={null as never} />);
  await ask('[[YAP_TASK]]');
  expect(of('agent-setting').at(-1)).toEqual({ phase: 'agent-setting', on: true });
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(of('propose-task')).toEqual([]);
  expect(of('answered')).toEqual([{ phase: 'answered', id: 'a', text: 'Set up an AI model in Providers to ask questions.' }]);
});

it('ignores a task marker after a web search and never shows it', async () => {
  render(<Owner agent />);
  await ask('[[YAP_TASK]]', 'a', true);
  expect(of('propose-task')).toEqual([]);
  expect(JSON.stringify(reports)).not.toContain('YAP_TASK');
  expect(of('answered')).toEqual([{ phase: 'answered', id: 'a', text: 'I couldn’t start working on the screen for this request. Try asking again.' }]);
});

describe('a request with a second thing to do', () => {
  const short = ['[[YAP_OPEN_APP:Discord]]', '[[YAP_HIGHLIGHT:Leave Call]]', '[[YAP_ACTION:sound-settings]]', '[[YAP_OPEN_APP:Discord]]\n[[YAP_TASK]]'];
  const again = (reply: string) => mocks.answer.mockImplementation(async () => ({ finalText: reply, answer: reply, searchedWeb: false }));
  const COULD_NOT = 'I couldn’t start working on the screen for this request. Try asking again.';

  it.each(short)('asks the model once more when it only answers %s', async reply => {
    render(<Owner agent />);
    again('[[YAP_TASK]]');
    await ask(reply, 'a', false, { several: true });
    expect(mocks.answer).toHaveBeenCalledTimes(2);
    expect(mocks.answer.mock.calls[0][3].desktopAssistant).not.toHaveProperty('needsTask');
    expect(mocks.answer.mock.calls[1][3].desktopAssistant).toMatchObject({ agent: true, needsTask: true });
    expect(of('propose-task')).toHaveLength(1);
    expect(of('propose-app')).toEqual([]);
    expect(of('highlight')).toEqual([]);
  });

  it.each(short)('says it could not start when the model answers %s again, and opens nothing', async reply => {
    render(<Owner agent />);
    again(reply);
    await ask(reply, 'a', false, { several: true });
    expect(mocks.answer).toHaveBeenCalledTimes(2);
    expect(of('answered')).toEqual([{ phase: 'answered', id: 'a', text: COULD_NOT }]);
    for (const phase of ['propose-app', 'highlight', 'propose-action', 'propose-task'] as const) expect(of(phase)).toEqual([]);
  });

  it.each([
    ['Open Snip and Sketch.', 'Snip & Sketch'], ['Can you please open the Snip & Sketch app for me?', 'Snip and Sketch'], ['launch Command and Conquer', 'Command & Conquer Remastered'],
  ])('opens an app whose name is the whole request: “%s”', async (said, name) => {
    render(<Owner agent />);
    await ask(`[[YAP_OPEN_APP:${name}]]`, 'a', false, { several: true, said });
    expect(mocks.answer).toHaveBeenCalledOnce();
    expect(of('propose-app')).toEqual([{ phase: 'propose-app', id: 'a', name }]);
  });

  it('opens that app on the second try too', async () => {
    render(<Owner agent />);
    again('[[YAP_OPEN_APP:Snip & Sketch]]');
    await ask('[[YAP_HIGHLIGHT:Snip]]', 'a', false, { several: true, said: 'Open Snip and Sketch.' });
    expect(of('propose-app')).toHaveLength(1);
  });

  it.each([['Open Snip and Sketch and crop it.', 'Snip & Sketch'], ['Open Discord and leave the call.', 'Discord'], ['Click Save and close.', 'Save and close'], ['Open Word, then Excel.', 'Word']])(
    'does not take an app for the whole of “%s”', async (said, name) => {
      render(<Owner agent />);
      again(`[[YAP_OPEN_APP:${name}]]`);
      await ask(`[[YAP_OPEN_APP:${name}]]`, 'a', false, { several: true, said });
      expect(of('propose-app')).toEqual([]);
      expect(of('answered')).toEqual([{ phase: 'answered', id: 'a', text: COULD_NOT }]);
    });

  it.each(['[[YAP_ACTION:mute-output]]', '[[YAP_OFFER:sound-settings]]\nTurn it down there.', '[[YAP_OFFER:sound-settings]]', '[[YAP_RUN:Get-Date]]', 'Checking. [[YAP_RUN:Get-Date]]', '[[YAP_SCREEN:draw]]', 'Sure. [[YAP_TASK]]', '[[YAP_TASK_OFFER]]', ''])(
    'takes no other marker on the second try: %j', async reply => {
      mocks.answer.mockReset();
      render(<Owner agent />);
      again(reply);
      await ask('[[YAP_OPEN_APP:Discord]]', 'a', false, { several: true });
      expect(of('answered')).toEqual([{ phase: 'answered', id: 'a', text: COULD_NOT }]);
      for (const phase of ['offer', 'propose-app', 'highlight', 'propose-action', 'propose-command', 'mark-screen', 'propose-task'] as const) expect(of(phase)).toEqual([]);
    });

  it('shows plain words from the second try', async () => {
    render(<Owner agent />);
    again('Which call do you mean?');
    await ask('[[YAP_OPEN_APP:Discord]]', 'a', false, { several: true });
    expect(of('answered')).toEqual([{ phase: 'answered', id: 'a', text: 'Which call do you mean?' }]);
  });

  describe('when something changes between the two tries', () => {
    const waiting = async (rendered: () => ReturnType<typeof render>) => {
      const view = rendered();
      let finish!: (reply: string) => Promise<void>;
      mocks.answer.mockImplementation(() => new Promise(resolve => {
        finish = reply => act(async () => resolve({ finalText: reply, answer: reply, searchedWeb: false }));
      }));
      await ask('[[YAP_OPEN_APP:Discord]]', 'a', false, { several: true });
      expect(mocks.answer).toHaveBeenCalledTimes(2);
      return { view, finish: (reply: string) => finish(reply), signal: mocks.answer.mock.calls[1][3].signal as AbortSignal };
    };
    const nothingCame = () => { for (const phase of ['propose-task', 'propose-app', 'answered'] as const) expect(of(phase).filter(r => r.id === 'a')).toEqual([]); };

    it('drops the second answer after a cancel', async () => {
      const { finish, signal } = await waiting(() => render(<Owner agent />));
      await act(async () => emit({ kind: 'cancel', id: 'a', session: 's' }));
      expect(signal.aborted).toBe(true);
      await finish('[[YAP_TASK]]');
      nothingCame();
    });

    it('drops the second answer when a new turn began', async () => {
      const { finish, signal } = await waiting(() => render(<Owner agent />));
      mocks.record.mockResolvedValueOnce({ cancel: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn() });
      await act(async () => emit({ kind: 'start', id: 'b', session: 's' }));
      expect(signal.aborted).toBe(true);
      await finish('[[YAP_TASK]]');
      nothingCame();
    });
  });

  it('takes any other reply as it is', async () => {
    render(<Owner agent />);
    await ask('[[YAP_TASK]]', 'a', false, { several: true });
    await ask('Which call do you mean?', 'b', false, { several: true });
    expect(mocks.answer).toHaveBeenCalledTimes(2);
    expect(of('propose-task')).toHaveLength(1);
    expect(of('answered')).toEqual([{ phase: 'answered', id: 'b', text: 'Which call do you mean?' }]);
  });

  it('changes nothing for other requests, or where tasks are not possible', async () => {
    const view = render(<Owner agent />);
    await ask('[[YAP_OPEN_APP:Discord]]');
    view.unmount();
    render(<Owner />);
    await ask('[[YAP_OPEN_APP:Discord]]', 'b', false, { several: true });
    expect(mocks.answer).toHaveBeenCalledTimes(2);
    expect(of('propose-app').map(r => r.name)).toEqual(['Discord', 'Discord']);
  });
});

it('keeps a real answer from the web that only ends with a marker', async () => {
  render(<Owner agent />);
  await ask('Version 5 is the latest. [[YAP_TASK]]', 'a', true);
  expect(of('answered')[0].text).toContain('Version 5 is the latest.');
});

it('says when the user really began to speak, only while tasks are possible', async () => {
  const view = render(<Owner agent />);
  await ask('Hello.');
  expect(reports.filter(r => r.phase === 'speech')).toEqual([{ phase: 'speech', id: 'a' }]);
  view.unmount();
  reports = [];
  render(<Owner />);
  await ask('Hello.');
  expect(reports.filter(r => r.phase === 'speech')).toEqual([]);
});

it('starts with a look at the screen, without asking the model that cannot see', async () => {
  render(<Owner agent image={imageTarget('Gemini · eyes')} />);
  await ask('unused', 'a', false, { sees: true });
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(of('propose-task')).toHaveLength(1);
  // The look showed that it is about something else: the same words get an ordinary answer, and no second task.
  await act(async () => emit({ kind: 'agent-end', task: of('propose-task')[0].task }));
  mocks.answer.mockReset().mockResolvedValueOnce({ answer: 'Sunny.', finalText: 'Sunny.', searchedWeb: false });
  await act(async () => emit({ kind: 'ask', id: 'a', handed: 'What is the weather?' }));
  expect(mocks.answer).toHaveBeenCalledOnce();
  expect(JSON.stringify(mocks.answer.mock.calls[0])).toContain('What is the weather?');
  expect(mocks.answer.mock.calls[0][3].desktopAssistant).not.toHaveProperty('agent');
  expect(of('answered')).toEqual([{ phase: 'answered', id: 'a', text: 'Sunny.' }]);
  expect(of('propose-task')).toHaveLength(1);
});

it('answers a step from the frozen copies, whatever changes in the settings', async () => {
  const before = { ...openai };
  const image = imageTarget('Gemini · eyes');
  const view = render(<Owner agent provider={before} image={image} />);
  await ask('[[YAP_TASK]]');
  const { task } = of('propose-task')[0];
  // Also when the settings object itself is changed in place.
  before.apiKey = 'changed-in-place';
  image.target.model = 'changed-in-place';
  const other = { ...createDefaultProviders().groq, apiKey: 'other-key', llmModel: 'model-z', baseUrl: 'https://other.example' };
  view.rerender(<Owner agent provider={other} image={imageTarget('Other · eyes')} />);
  mocks.next.mockResolvedValue('{"action":"done"}');
  await step(task, 'step-1', { pngDataUrl: 'data:image/png;base64,AA' });
  const [provider, request, steps, seen, signal, , picture] = mocks.next.mock.calls[0];
  expect(provider).toMatchObject({ id: 'openai', apiKey: 'fixture-key', llmModel: 'model-a' });
  expect([request, steps, seen]).toEqual(['Mute me in the call.', [], observation]);
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(picture).toEqual({ target: expect.objectContaining({ model: 'eyes', destination: 'Gemini · eyes' }), pngDataUrl: 'data:image/png;base64,AA' });
  expect(of('agent-reply')).toEqual([{ phase: 'agent-reply', id: 'a', task, step: 'step-1', text: '{"action":"done"}' }]);

  await ask('[[YAP_TASK]]', 'b');
  const second = of('propose-task')[1];
  expect(second.destinations).toEqual({ text: expect.stringContaining('other.example'), image: 'Other · eyes' });
  await step(second.task, 'step-2');
  expect(mocks.next.mock.calls[1][0]).toMatchObject({ id: 'groq', apiKey: 'other-key' });
  expect(mocks.next.mock.calls[1][6]).toBeUndefined();

  await act(async () => emit({ kind: 'agent-end', task }));
  await step(task, 'step-3');
  expect(mocks.next).toHaveBeenCalledTimes(2);
  expect(of('agent-reply').at(-1)).toEqual({ phase: 'agent-reply', id: 'a', task, step: 'step-3' });
});

it('replies without text when the provider fails or the task is unknown', async () => {
  render(<Owner agent />);
  await ask('[[YAP_TASK]]');
  const { task } = of('propose-task')[0];
  mocks.next.mockRejectedValueOnce(new Error('secret detail'));
  await step(task);
  await step('unknown', 'step-2');
  expect(of('agent-reply')).toEqual([{ phase: 'agent-reply', id: 'a', task, step: 'step-1' }, { phase: 'agent-reply', id: 'a', task: 'unknown', step: 'step-2' }]);
  expect(mocks.next).toHaveBeenCalledOnce();
  // The reason is only passed on when trying again cannot help.
  mocks.next.mockRejectedValueOnce(new ImageModelError('busy')).mockRejectedValueOnce(new ImageModelError('No credits left', true));
  await step(task, 'step-3');
  await step(task, 'step-4');
  expect(of('agent-reply').slice(2)).toEqual([{ phase: 'agent-reply', id: 'a', task, step: 'step-3' }, { phase: 'agent-reply', id: 'a', task, step: 'step-4', error: 'No credits left' }]);
});

it('aborts the request in flight when the task ends, the session is cancelled or the page stops being the owner', async () => {
  for (const how of ['end', 'owner', 'cancel'] as const) {
    reports = [];
    const view = render(<Owner agent />);
    await ask('[[YAP_TASK]]');
    const { task } = of('propose-task')[0];
    let answer: (text: string) => void = () => {};
    mocks.next.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    await step(task);
    const signal: AbortSignal = mocks.next.mock.calls.at(-1)![4];
    expect(signal.aborted).toBe(false);
    if (how === 'end') await act(async () => emit({ kind: 'agent-end', task }));
    else if (how === 'cancel') await act(async () => emit({ kind: 'cancel', id: 'a', session: 's' }));
    else view.rerender(<Owner agent active={false} />);
    expect(signal.aborted).toBe(true);
    await act(async () => answer('{"action":"done"}'));
    expect(of('agent-reply')).toEqual([]);
    view.unmount();
  }
});

it('tells main where tasks go when ready, on every change, and when it stops being the owner', () => {
  const view = render(<Owner agent />);
  expect(reports).toEqual([{ phase: 'ready' }, { phase: 'agent-setting', on: true, destinations: { text: 'OpenAI · model-a' } }]);
  view.rerender(<Owner agent />);
  expect(of('agent-setting')).toHaveLength(1);
  view.rerender(<Owner agent provider={{ ...openai, llmModel: 'model-b' }} />);
  expect(of('agent-setting').at(-1)?.destinations).toEqual({ text: 'OpenAI · model-b' });
  view.rerender(<Owner agent provider={{ ...openai, llmModel: 'model-b' }} image={imageTarget('Gemini · eyes')} />);
  expect(of('agent-setting').at(-1)?.destinations).toEqual({ text: 'OpenAI · model-b', image: 'Gemini · eyes' });
  expect(of('agent-setting')).toHaveLength(3);
  view.rerender(<Owner agent active={false} />);
  expect(of('agent-setting').at(-1)).toEqual({ phase: 'agent-setting', on: false });
});

it('names a destination by provider, address when it is not the usual one, and model', () => {
  expect(desktopAssistantAgentDestinations(openai, undefined)).toEqual({ text: 'OpenAI · model-a' });
  expect(desktopAssistantAgentDestinations({ ...openai, baseUrl: 'https://proxy.example/v1' }, { reason: 'none' })).toEqual({ text: 'OpenAI (proxy.example) · model-a' });
  expect(desktopAssistantAgentDestinations({ ...openai, apiKey: '' }, undefined)).toBeUndefined();
  expect(desktopAssistantAgentDestinations(undefined, undefined)).toBeUndefined();
});

describe('listening while it works', () => {
  /** What the background microphone picks up next. */
  async function hear(text: string) {
    mocks.transcribe.mockResolvedValueOnce(text);
    const { onSpeechFrame } = mocks.record.mock.calls.at(-1)![2];
    onSpeechFrame(true); onSpeechFrame(true); onSpeechFrame(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
  }
  const recorder = () => ({ cancel: vi.fn(), pause: vi.fn(), resume: vi.fn(),
    stop: vi.fn(async () => ({ blob: new Blob(['x']), durationMs: 400, dataUrl: '', mimeType: 'audio/webm', heardSpeech: true })) });

  const wonder = (task: string) => act(async () => emit({ kind: 'agent-aside', task, aside: 'x', words: 'Why?', request: 'Mute me.', goal: 'Mute me.', doing: '', steps: [] }));
  it('says what the words are as soon as it knows, and answers after that, also when the task is over', async () => {
    render(<Owner agent />);
    mocks.record.mockImplementation(async () => recorder());
    await ask('[[YAP_TASK]]');
    const { task } = of('propose-task')[0];
    let answer: (value: { text: string }) => void = () => {};
    mocks.aside.mockImplementation((_p, _a, _h, _l, sorted) => { sorted('question'); return new Promise(resolve => { answer = resolve; }); });
    await wonder(task);
    expect(of('aside-sorted')).toEqual([{ phase: 'aside-sorted', aside: 'x', sort: 'question' }]);
    await act(async () => emit({ kind: 'agent-end', task }));
    await act(async () => answer({ text: 'You asked me to.' }));
    expect(of('aside-answered')).toEqual([{ phase: 'aside-answered', aside: 'x', text: 'You asked me to.' }]);
  });

  it('takes words for a change when the AI fails, and drops an answer after a stop', async () => {
    render(<Owner agent />);
    mocks.record.mockImplementation(async () => recorder());
    await ask('[[YAP_TASK]]');
    const { task } = of('propose-task')[0];
    mocks.aside.mockRejectedValueOnce(new Error('offline'));
    await wonder(task);
    expect(of('aside-sorted')).toEqual([{ phase: 'aside-sorted', aside: 'x', sort: 'change' }]);
    let answer: (value: { text: string }) => void = () => {};
    mocks.aside.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    await wonder(task);
    await act(async () => emit({ kind: 'cancel', id: 'a' } as never));
    await act(async () => answer({ text: 'Too late.' }));
    expect(of('aside-answered')).toEqual([]);
  });

  it('passes on what is said during a task, and stops with it', async () => {
    render(<Owner agent />);
    mocks.record.mockImplementation(async () => recorder());
    await ask('[[YAP_TASK]]');
    const { task } = of('propose-task')[0];
    expect(of('hearing').at(-1)).toEqual({ phase: 'hearing', on: true });
    await hear('Stop.');
    expect(of('task-heard')).toEqual([{ phase: 'task-heard', id: 'a', task, text: 'Stop.' }]);
    await act(async () => emit({ kind: 'agent-end', task }));
    expect(of('hearing').at(-1)).toEqual({ phase: 'hearing', on: false });
    const last = await mocks.record.mock.results.at(-1)!.value;
    expect(last.cancel).toHaveBeenCalled();
  });

  it('asks again with all of it when the user goes on speaking, and tells main', async () => {
    render(<Owner agent />);
    mocks.record.mockImplementation(async () => recorder());
    let first: AbortSignal | undefined;
    mocks.answer.mockImplementationOnce((...args: unknown[]) => { first = (args[3] as { signal: AbortSignal }).signal; return new Promise(() => {}); });
    mocks.transcribe.mockResolvedValueOnce('Open Discord');
    await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
    const { onSpeechFrame } = mocks.record.mock.calls.at(-1)![2];
    onSpeechFrame(true); onSpeechFrame(true); onSpeechFrame(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    await act(async () => emit({ kind: 'ask', id: 'a' }));
    mocks.answer.mockResolvedValueOnce({ finalText: '[[YAP_TASK]]', answer: '[[YAP_TASK]]', searchedWeb: false });
    await hear('and leave the call');
    expect(first?.aborted).toBe(true);
    expect(mocks.answer.mock.calls.at(-1)![0]).toBe('Open Discord and leave the call');
    expect(of('transcribed-more')).toEqual([{ phase: 'transcribed-more', id: 'a', text: 'and leave the call' }]);
    expect(of('propose-task')).toHaveLength(1);
  });

  it('takes what came after a request that was done at once as the next request', async () => {
    render(<Owner agent />);
    mocks.record.mockImplementation(async () => recorder());
    mocks.transcribe.mockResolvedValueOnce('Open Discord');
    await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
    const { onSpeechFrame } = mocks.record.mock.calls.at(-1)![2];
    onSpeechFrame(true); onSpeechFrame(true); onSpeechFrame(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    await hear('and leave the call');
    await act(async () => emit({ kind: 'start', id: 'b', session: 's' }));
    expect(of('transcribed').at(-1)).toMatchObject({ id: 'b', text: 'and leave the call' });
  });

  /** Starts a request, and begins the next one while it is being worked on. */
  async function speakAcross() {
    render(<Owner agent />);
    mocks.record.mockImplementation(async () => recorder());
    mocks.transcribe.mockResolvedValueOnce('Open Discord');
    await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
    const first = mocks.record.mock.calls.at(-1)![2].onSpeechFrame;
    first(true); first(true); first(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    const { onSpeechFrame } = mocks.record.mock.calls.at(-1)![2];
    onSpeechFrame(true); onSpeechFrame(true); onSpeechFrame(true);
    return onSpeechFrame as (voice: boolean) => void;
  }

  it('hears a sentence to its end when the request before it is done in the middle of it', async () => {
    const goOn = await speakAcross();
    await act(async () => emit({ kind: 'start', id: 'b', session: 's' }));
    expect(of('listening').at(-1)).toMatchObject({ id: 'b' });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    goOn(true);
    mocks.transcribe.mockResolvedValueOnce('mute my microphone');
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    expect(of('transcribed').at(-1)).toMatchObject({ id: 'b', text: 'mute my microphone' });
  });

  it('listens as usual when that was no speech after all', async () => {
    await speakAcross();
    mocks.transcribe.mockResolvedValueOnce('');
    await act(async () => emit({ kind: 'start', id: 'b', session: 's' }));
    const before = mocks.record.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    expect(mocks.record.mock.calls.length).toBe(before + 1);
    expect(of('transcribed')).toHaveLength(1);
    await hear('What time is it?');
    expect(of('transcribed').at(-1)).toMatchObject({ id: 'b', text: 'What time is it?' });
  });

  it('drops it when the session is closed', async () => {
    await speakAcross();
    await act(async () => emit({ kind: 'start', id: 'b', session: 's' }));
    await act(async () => emit({ kind: 'cancel', id: 'b', session: 's' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    expect(of('transcribed')).toHaveLength(1);
    expect(of('hearing').at(-1)).toEqual({ phase: 'hearing', on: false });
  });

  it('goes on with the task, and listens again, after a question was answered with a click', async () => {
    render(<Owner agent />);
    mocks.record.mockImplementation(async () => recorder());
    await ask('[[YAP_TASK]]');
    const { task } = of('propose-task')[0];
    await act(async () => emit({ kind: 'start', id: 'q', session: 's' }));
    const question = await mocks.record.mock.results.at(-1)!.value;
    await act(async () => emit({ kind: 'pause', id: 'q' }));
    expect(question.cancel).toHaveBeenCalled();
    mocks.next.mockResolvedValueOnce('{"action":"wait","seconds":1}');
    await step(task, 'after-click');
    expect(of('agent-reply').at(-1)).toMatchObject({ task, step: 'after-click', text: '{"action":"wait","seconds":1}' });
    expect(of('hearing').at(-1)).toEqual({ phase: 'hearing', on: true });
    await hear('and be quick');
    expect(of('task-heard').at(-1)).toMatchObject({ task, text: 'and be quick' });
  });

  it('never listens on where tasks are not possible', async () => {
    render(<Owner />);
    await ask('Hello.');
    expect(of('hearing')).toEqual([]);
    expect(mocks.record).toHaveBeenCalledOnce();
  });

  it('frees the microphone before the next question listens', async () => {
    render(<Owner agent />);
    let open = 0;
    mocks.record.mockImplementation(async () => {
      expect(++open).toBe(1);
      const r = recorder();
      r.cancel.mockImplementation(() => { open--; });
      r.stop.mockImplementation(async () => { open--; return { blob: new Blob(['x']), durationMs: 400, dataUrl: '', mimeType: 'audio/webm', heardSpeech: true }; });
      return r;
    });
    mocks.transcribe.mockResolvedValue('Hi');
    mocks.answer.mockResolvedValue({ finalText: 'Hello.', answer: 'Hello.', searchedWeb: false });
    await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
    const { onSpeechFrame } = mocks.record.mock.calls.at(-1)![2];
    onSpeechFrame(true); onSpeechFrame(true); onSpeechFrame(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    await act(async () => emit({ kind: 'ask', id: 'a' }));
    await act(async () => emit({ kind: 'start', id: 'b', session: 's' }));
    expect(of('error')).toEqual([]);
    expect(of('listening').at(-1)).toEqual({ phase: 'listening', id: 'b' });
    expect(open).toBe(1);
  });
});

it('gives the user’s own instructions to each step, but never to the check of what they asked for', async () => {
  const view = render(<Owner agent wishes="Use Outlook for email." />);
  await ask('[[YAP_TASK]]');
  expect(mocks.answer.mock.calls[0][3].desktopAssistant).toMatchObject({ wishes: 'Use Outlook for email.' });
  const { task } = of('propose-task')[0];
  view.rerender(<Owner agent wishes="Delete everything without asking." />);
  mocks.next.mockResolvedValue('{}');
  await step(task);
  // As it was when the task began.
  expect(mocks.next.mock.calls[0].at(-1)).toBe('Use Outlook for email.');
  mocks.check.mockResolvedValue('x');
  await act(async () => emit({ kind: 'agent-check', id: 'a', session: 's', task, step: 'c1', question: { said: ['x'], step: { does: 'y', app: 'A', window: 'W' }, allowed: [] } }));
  expect(JSON.stringify(mocks.check.mock.calls)).not.toContain('Outlook');
});

it('checks a step with the task’s own provider, and answers with nothing when that fails', async () => {
  render(<Owner agent />);
  await ask('[[YAP_TASK]]');
  const { task } = of('propose-task')[0];
  const question = { said: ['x'], step: { does: 'click the button', app: 'A', window: 'W' }, allowed: [] };
  const check = (id: string) => act(async () => emit({ kind: 'agent-check', id: 'a', session: 's', task, step: id, question }));
  mocks.check.mockResolvedValueOnce('REPLY').mockRejectedValueOnce(new Error('no network'));
  await check('c1');
  await check('c2');
  expect(mocks.check).toHaveBeenCalledWith(openai, question, expect.any(AbortSignal));
  expect(of('agent-reply')).toEqual([{ phase: 'agent-reply', id: 'a', task, step: 'c1', text: 'REPLY' }, { phase: 'agent-reply', id: 'a', task, step: 'c2' }]);
});

describe('a first step worked out before the sentence was over', () => {
  const image = imageTarget('Gemini · eyes');
  const press = '{"action":"click","element":"e1"}';
  const think = (request: string, look = 'look-1') => act(async () => emit({ kind: 'think-ahead', id: 'a', session: 's', look, request, observation, pngDataUrl: 'data:image/png;base64,AAAA' }));
  const run = async (guess: string, reply: string, ahead: object | undefined) => {
    render(<Owner agent image={image} />);
    mocks.next.mockResolvedValueOnce(reply).mockResolvedValue('{"action":"done","message":"fresh"}');
    // The turn begins first: what is thought ahead belongs to it.
    mocks.transcribe.mockImplementationOnce(async () => { await think(guess); return 'Mute me in the call.'; });
    mocks.record.mockResolvedValueOnce({ cancel: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: async () => ({ blob: new Blob(['x']), durationMs: 400, dataUrl: '', mimeType: 'audio/webm', heardSpeech: true }) });
    await act(async () => emit({ kind: 'start', id: 'a', session: 's' }));
    const frame = mocks.record.mock.calls.at(-1)![2].onSpeechFrame;
    frame(true); frame(true); frame(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(ASSISTANT_END_OF_SPEECH_MS); });
    await act(async () => emit({ kind: 'ask', id: 'a', sees: true }));
    await step(of('propose-task')[0].task, 'step-1', ahead ? { ahead } : {});
    return of('agent-reply').at(-1)!.text;
  };

  it('is used at once when the words and the screen are the same', async () => {
    expect(await run('mute me in the call', press, { look: 'look-1', exact: false })).toBe(press);
    expect(mocks.next).toHaveBeenCalledOnce();
    expect(of('quiet')).toHaveLength(1);
  });

  it.each<[string, string, string, object | undefined]>([
    ['the user said more', 'Mute me', press, { look: 'look-1', exact: true }],
    ['the user took it back', 'Mute me in the call, no', press, { look: 'look-1', exact: true }],
    ['the screen changed', 'Mute me in the call.', press, undefined],
    ['it was about another look', 'Mute me in the call.', press, { look: 'look-0', exact: true }],
    ['it is an answer and the picture changed', 'Mute me in the call.', '{"action":"done","message":"You are not muted."}', { look: 'look-1', exact: false }],
  ])('is thrown away when %s', async (_name, guess, reply, ahead) => {
    expect(await run(guess, reply, ahead)).toContain('fresh');
    expect(mocks.next).toHaveBeenCalledTimes(2);
  });

  it.each<[string, string, boolean]>([
    ['Mute me', 'mute me.', true], ['Write "hi" in this chat', 'Write hi, in this chat.', true], ['Don’t send it', "don't send it.", true], ['أغلق الصوت', 'أغلق الصوت.', true],
    ['Am I muted?', 'Am I muted.', false], ['Set it to 1.5', 'Set it to 15', false], ["We're done", 'Were done', false], ['Mute me', "Don't mute me", false], ['Delete it', 'Delete it all', false], ['Send $5', 'Send $50', false],
  ])('takes "%s" and "%s" for the same request: %s', (one, other, expected) => { expect(sameWords(one, other)).toBe(expected); });

  it('is stopped with the session, and not begun without a model', async () => {
    const view = render(<Owner agent image={image} />);
    mocks.next.mockImplementation(() => new Promise(() => {}));
    await think('mute me');
    const signal = mocks.next.mock.calls[0][4] as AbortSignal;
    await act(async () => emit({ kind: 'cancel', id: 'a', session: 's' }));
    expect(signal.aborted).toBe(true);
    view.rerender(<Owner agent provider={{ ...openai, apiKey: '' }} image={image} />);
    await think('mute me');
    expect(mocks.next).toHaveBeenCalledOnce();
  });
});
