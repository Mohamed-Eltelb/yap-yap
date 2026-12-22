import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, Check, CircleAlert, Copy, Keyboard, Mic, MicOff, PenLine, WifiOff, X } from 'lucide-react';
import type { AssistantPanelAction, AssistantPanelState, DesktopAssistantBridge } from '../../electron/desktopAssistantProtocol';
import type { HudHitRect } from '../../electron/hudBounds';
import { AnswerMarkdown } from './AnswerMarkdown';
import { Orb, type OrbLook } from './ui/thinking-orbs';
import './DesktopAssistantPanel.css';

type Activity = 'starting' | 'listening' | 'thinking' | 'answering' | 'searching' | 'opening' | 'running' | 'acting' | 'preview' | 'error' | 'ended';

const activityLabels: Record<Activity, string> = {
  starting: 'Getting ready',
  listening: 'Listening',
  thinking: 'Thinking',
  answering: 'Answering',
  searching: 'Searching the web',
  opening: 'Opening',
  running: 'Running command',
  acting: 'Working on it',
  preview: 'Review command',
  error: "Couldn't complete that",
  ended: 'Listening stopped',
};

const activityOrbs: Record<Activity, OrbLook & { paused?: boolean }> = {
  starting: { state: 'working' },
  listening: { state: 'base' },
  thinking: { state: 'reasoning' },
  answering: { state: 'working' },
  searching: { state: 'searching' },
  opening: { state: 'working' },
  running: { state: 'working' },
  acting: { state: 'working' },
  preview: { state: 'waiting' },
  error: { state: 'base', paused: true },
  ended: { state: 'base', paused: true },
};

// The orb can't tell these apart from plain thinking, so they also get a visible caption.
const captioned = new Set<Activity>(['searching', 'opening', 'running']);

const answerGraphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function LiveAnswer({ text }: { text: string }) {
  // Only animate new provider text. Complete chunks render now; no character queue.
  const [frame, setFrame] = useState({ text, from: 0, sequence: 0 });
  if (text !== frame.text) {
    setFrame({
      text,
      from: text.startsWith(frame.text)
        ? answerGraphemes.segment(text).containing(frame.text.length)?.index ?? frame.text.length
        : 0,
      sequence: frame.sequence + 1,
    });
  }

  return (
    <p className="yy-assistant-answer" dir="auto" aria-live="off">
      {frame.text.slice(0, frame.from)}
      <span className="yy-assistant-answer-tail" key={frame.sequence}>{frame.text.slice(frame.from)}</span>
      <span className="yy-assistant-answer-caret" aria-hidden="true" />
    </p>
  );
}

/** Where the user types instead of speaking. What they wrote stays while the assistant goes on. */
function TypeField({ label, onSend, onClose }: { label: string; onSend(text: string): void; onClose(): void }) {
  const [text, setText] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus(); }, []);
  return (
    <form className="yy-assistant-type" data-region onSubmit={event => { event.preventDefault(); if (text.trim()) onSend(text.trim()); }}>
      <input ref={field} dir="auto" value={text} maxLength={1000} placeholder={label} aria-label={label} autoComplete="off"
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          // Escape closes the field, and not the session or the task.
          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
          event.stopPropagation();
          event.nativeEvent.stopImmediatePropagation();
          onClose();
        }} />
      <button type="submit" aria-label="Send" title="Send (Enter)" disabled={!text.trim()}><ArrowUp size={15} aria-hidden="true" /></button>
    </form>
  );
}

type Props = {
  state: Exclude<AssistantPanelState, { phase: 'marking' }>;
  control(action: AssistantPanelAction, token?: string): void;
  subscribeLevel?: DesktopAssistantBridge['onLevel'];
  copyResponse?(): Promise<boolean>;
  setHitRegions?(rects: HudHitRect[]): void;
  enableMarkup?: boolean;
  /** Typing, and turning the microphone off. */
  enableInput?: boolean;
};

export function DesktopAssistantPanelView({ state, control, subscribeLevel, copyResponse, setHitRegions, enableMarkup, enableInput }: Props) {
  const visualState = state.phase === 'thinking' ? state.activity ?? 'thinking' : state.phase;
  const title = state.phase === 'thinking' && state.activity === 'opening' && state.targetLabel
    ? `Opening ${state.targetLabel}…`
    : state.phase === 'thinking' && state.activity === 'running' && state.targetLabel
      ? `Running ${state.targetLabel}`
      : state.phase === 'thinking' && state.activity === 'acting' && state.targetLabel
        ? state.targetLabel + '…'
      : state.phase === 'starting' && (state.typing || state.muted) ? 'Waiting for you to type'
      : activityLabels[visualState];
  const hearing = state.phase === 'thinking' && state.hearing;
  const microphone = state.phase === 'listening' || hearing ? 'Microphone on.' : 'Microphone off.';
  /** Words that are written on the screen, so they are not repeated here. */
  const onScreen = 'onScreen' in state && state.onScreen;
  const said = 'message' in state ? state.message : undefined;
  const answer = onScreen ? undefined : said;
  const offer = 'offer' in state ? state.offer : undefined;
  const attachment = 'attachment' in state ? state.attachment : undefined;
  const plain = 'plain' in state && state.plain;
  const acting = state.phase === 'thinking' && state.activity === 'acting';
  /** A task is working or waiting for an answer, so Stop ends the task and not the session. */
  const task = acting || ('task' in state && Boolean(state.task));
  const markable = enableMarkup && !task;
  const streaming = state.phase === 'thinking' && state.activity === 'answering' && !!answer;
  /** It waits without listening. */
  const silent = state.phase === 'starting' && Boolean(state.typing || state.muted);
  const mutable = enableInput && (state.phase === 'starting' || state.phase === 'listening' || state.phase === 'thinking');
  const typable = mutable && (state.phase !== 'thinking' || task);
  const field = typable && Boolean(state.typing);
  const stopped = state.phase === 'error' || state.phase === 'ended';
  // Plain thinking and web search keep the previous answer on screen while the new request runs.
  const stale = state.phase === 'thinking' && (!state.activity || state.activity === 'searching') && Boolean(answer);
  const canCopy = Boolean(answer && copyResponse && !streaming && !stopped && !stale);
  const commandId = useId();
  const root = useRef<HTMLElement>(null);
  const orb = useRef<HTMLButtonElement>(null);
  const attached = useRef<HTMLElement>(null);
  const card = useRef<HTMLElement>(null);
  const pill = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const followAnswer = useRef(true);
  const scrollTurn = useRef<{ id: string; streaming: boolean; answer: string } | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<{ answer: string; copied: boolean }>();
  const feedback = copyFeedback?.answer === answer ? copyFeedback : undefined;
  const hasCard = Boolean(answer || offer || state.phase === 'preview');
  /** What it is working on, under the orb. Something the user has to do takes its place. */
  const goal = 'goal' in state ? state.goal : undefined;
  const under = !task ? undefined : state.phase === 'thinking' && (state.wanted || !goal) ? state.targetLabel : goal;

  useEffect(() => {
    if (!copyFeedback) return;
    const timer = setTimeout(() => setCopyFeedback(undefined), 1_800);
    return () => clearTimeout(timer);
  }, [copyFeedback]);

  useLayoutEffect(() => {
    if (!setHitRegions || !orb.current) return;
    const regions = [orb.current, card.current, attached.current, pill.current, ...root.current?.querySelectorAll<HTMLElement>('[data-region]') ?? []].filter(region => region !== null);
    const report = () => setHitRegions(regions.map(region => {
      const { left, top, right, bottom } = region.getBoundingClientRect();
      return { left, top, right, bottom };
    }));
    report();
    const observer = new ResizeObserver(report);
    for (const region of regions) observer.observe(region);
    window.addEventListener('resize', report);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
    };
  }, [hasCard, state.phase, setHitRegions, markable, mutable, typable, field, Boolean(attachment), Boolean(under)]);

  useLayoutEffect(() => {
    const area = detail.current;
    const before = scrollTurn.current;
    if (!answer || !area) {
      followAnswer.current = true;
      scrollTurn.current = null;
      return;
    }
    if (streaming && (!before?.streaming || before.id !== state.id)) followAnswer.current = true;
    if ((streaming || before?.streaming) && followAnswer.current) area.scrollTop = area.scrollHeight;
    else if (!streaming && !before?.streaming && before?.answer !== answer) area.scrollTop = 0;
    scrollTurn.current = { id: state.id, streaming, answer };
  }, [answer, state.id, streaming]);

  useLayoutEffect(() => {
    const button = orb.current;
    if (!button) return;
    button.style.removeProperty('--yy-assistant-level');
    if (state.phase !== 'listening') return;
    return subscribeLevel?.(({ id, level }) => {
      if (id !== state.id || !Number.isFinite(level)) return;
      button.style.setProperty('--yy-assistant-level', String(Math.min(1, Math.max(0, level))));
    });
  }, [state.phase, state.id, subscribeLevel]);

  async function copy() {
    if (!answer || !copyResponse) return;
    const copied = await copyResponse().catch(() => false);
    setCopyFeedback({ copied, answer });
  }

  return (
    <main
      ref={root}
      className="yy-assistant"
      data-phase={visualState}
      data-result={answer && state.phase === 'listening' ? 'true' : undefined}
      aria-label="Yap Yap Desktop Assistant"
    >
      {hasCard && (
        <section className="yy-assistant-card" ref={card} data-stale={stale || undefined} aria-label={state.phase === 'preview' ? 'Command review' : 'Response'}>
          {state.phase === 'preview' && (
            <div className="yy-assistant-approval" role="group" aria-label="Command approval">
            <p className="yy-assistant-command-title">{state.title}</p>
            <code id={commandId}>{state.command}</code>
            {state.changes && (
              <p id={commandId + '-changes'} className="yy-assistant-command-warning">
                <CircleAlert size={14} aria-hidden="true" />
                This command may change your PC or send data off it. Run it only if that is what you asked for.
              </p>
            )}
            <div className="yy-assistant-approval-actions">
              <button
                type="button"
                className="yy-assistant-command-button"
                aria-describedby={commandId}
                onClick={() => control('reject', state.token)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="yy-assistant-command-button yy-assistant-approve"
                aria-describedby={state.changes ? `${commandId} ${commandId}-changes` : commandId}
                onClick={() => control('approve', state.token)}
              >
                {state.run ? 'Run' : 'Run command'}
              </button>
            </div>
            </div>
          )}
          {answer && (
            <div className="yy-assistant-response">
              {state.phase === 'error' && <CircleAlert className="yy-assistant-alert" size={16} aria-hidden="true" />}
              <div
                ref={detail}
                className="yy-assistant-detail"
                tabIndex={0}
                aria-label="Assistant response"
                onScroll={({ currentTarget: area }) => {
                  followAnswer.current = area.scrollHeight - area.scrollTop - area.clientHeight < 8;
                }}
              >
                {streaming
                  ? <LiveAnswer key={state.id} text={answer} />
                  : plain ? <p className="yy-assistant-answer" dir="auto">{answer}</p>
                  // Finished answers render like Ask Anything's: models write lists, bold and code now and then.
                  : <AnswerMarkdown text={answer} className="yy-assistant-answer" />}
              </div>
              {canCopy && (
                <button
                  type="button"
                  className="yy-assistant-copy"
                  data-feedback={feedback ? 'true' : undefined}
                  aria-label="Copy response"
                  title={feedback ? feedback.copied ? 'Copied' : 'Couldn’t copy' : 'Copy response'}
                  onClick={() => void copy()}
                >
                  {feedback ? feedback.copied ? <Check size={15} aria-hidden="true" /> : <X size={15} aria-hidden="true" />
                    : <Copy size={15} aria-hidden="true" />}
                </button>
              )}
            </div>
          )}
          {offer && (
            <div className="yy-assistant-offer">
              <button type="button" className="yy-assistant-command-button yy-assistant-approve"
                onClick={() => control('accept-offer', offer.token)}>
                {offer.title}
              </button>
            </div>
          )}
          {task && !under && (
            <div className="yy-assistant-offer">
              <button type="button" className="yy-assistant-command-button yy-assistant-approve" onClick={() => control('stop-task')}>Stop</button>
            </div>
          )}
          <span className="yy-assistant-sr-only" aria-live="polite">
            {feedback ? feedback.copied ? 'Response copied.' : 'Couldn’t copy the response.' : undefined}
          </span>
        </section>
      )}
      {captioned.has(visualState) && (
        // The status region below already announces this; the caption is visual only.
        <p className="yy-assistant-caption" aria-hidden="true">{title.endsWith('…') ? title : title + '…'}</p>
      )}
      {attachment && (
        <section className="yy-assistant-attachment" ref={attached} aria-label="Screen area for your next question">
          <img src={attachment.thumb} alt="" draggable={false} />
          <div>
            <p>Ask about this area</p>
            <p className="yy-assistant-attachment-where">
              {attachment.destination ? `Sent to ${attachment.destination} when you speak` : 'Checking the image model…'}
            </p>
          </div>
          <button type="button" className="yy-assistant-copy" aria-label="Remove screen area" title="Remove screen area"
            onClick={() => control('drop-attachment')}>
            <X size={15} aria-hidden="true" />
          </button>
        </section>
      )}
      {field && <TypeField label={acting ? 'Ask or change something' : task ? 'Type your answer' : 'Type a request'} onSend={text => control('type', text)} onClose={() => control('type-close')} />}
      <div className="yy-assistant-dock">
        {mutable && (
          <button data-region type="button" className="yy-assistant-side yy-assistant-mute" aria-pressed={Boolean(state.muted)}
            aria-label="Mute microphone" title={state.muted ? 'Turn the microphone on' : 'Turn the microphone off'} onClick={() => control('mute')}>
            {state.muted ? <MicOff size={15} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
          </button>
        )}
        {typable && (
          <button data-region type="button" className="yy-assistant-side yy-assistant-keys" aria-pressed={field}
            aria-label="Type instead" title={field ? 'Close the text field (Esc)' : 'Type instead'} onClick={() => control(field ? 'type-close' : 'type-open')}>
            <Keyboard size={15} aria-hidden="true" />
          </button>
        )}
        {markable && (
          <button data-region type="button" className="yy-assistant-side yy-assistant-mark-screen" aria-label="Mark screen" title="Mark screen"
            onClick={() => control('mark-screen')}>
            <PenLine size={15} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="yy-assistant-orb"
          ref={orb}
          aria-label={stopped ? 'Close assistant' : task ? 'Stop task' : 'Stop assistant'}
          title={stopped ? 'Close assistant' : task ? 'Stop task (Esc)' : 'Stop assistant (Esc)'}
          disabled={!state.id}
          onClick={() => control('stop')}
        >
          <Orb {...(silent ? activityOrbs.ended : activityOrbs[visualState])} size={56} className="yy-assistant-sphere" />
          <span className="yy-assistant-dismiss" aria-hidden="true"><X size={21} /></span>
        </button>
      </div>
      {under && (
        <div className="yy-assistant-task" ref={pill} data-wanted={(state.phase === 'thinking' && state.wanted) || undefined}>
          {/* The orb looks the same with the microphone on or off while it works. */}
          {hearing && <Mic size={12} aria-label="Still listening" />}
          <span dir="auto" aria-label="Task">{under}</span>
          <button type="button" onClick={() => control('stop-task')}>Stop</button>
        </div>
      )}
      {state.phase === 'thinking' && state.slow && <p className="yy-assistant-slow"><WifiOff size={12} aria-hidden="true" />No answer yet, trying again</p>}
      <p className="yy-assistant-sr-only" role="status" aria-live="polite" aria-atomic="true">{title} {microphone}</p>
      <div className="yy-assistant-sr-only" aria-live="polite" aria-atomic="true">
        {state.phase !== 'thinking' ? said : undefined}
      </div>
    </main>
  );
}

export function DesktopAssistantPanel() {
  const [state, setState] = useState<AssistantPanelState | null>(null);
  const api = window.yapyap?.desktopAssistant;
  useEffect(() => {
    if (!api) return;
    let alive = true;
    // A later state message must win over a delayed initial response.
    let receivedUpdate = false;
    const stop = api.onPanelState(next => {
      receivedUpdate = true;
      setState(next);
    });
    void api.panelReady().then(first => { if (alive && !receivedUpdate) setState(first); }).catch(() => {});
    return () => { alive = false; stop(); };
  }, [api]);
  useEffect(() => {
    if (!state || !api) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') api.control(state.id, state.typing ? 'type-close' : 'cancel');
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [state, api]);
  if (!state) return <DesktopAssistantPanelView state={{ phase: 'starting', id: '' }} control={() => {}} />;
  if (state.phase === 'marking') return null;
  return (
    <DesktopAssistantPanelView
      state={state}
      subscribeLevel={api?.onLevel}
      setHitRegions={api?.setHitRegions}
      enableMarkup={Boolean(api) && (state.phase === 'starting' || state.phase === 'listening')}
      enableInput={Boolean(api)}
      control={(action, token) => api?.control(state.id, action, token)}
      copyResponse={api ? () => api.copyResponse(state.id) : undefined}
    />
  );
}
