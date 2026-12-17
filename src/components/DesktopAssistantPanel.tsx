import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AssistantPanelAction, AssistantPanelState } from '../../electron/desktopAssistantProtocol';
import './DesktopAssistantPanel.css';

type SubscribeLevel = (listener: (level: number) => void) => () => void;
type Activity = 'starting' | 'listening' | 'thinking' | 'answering' | 'searching' | 'opening' | 'running' | 'preview' | 'error' | 'ended';

const activityLabels: Record<Activity, string> = {
  starting: 'Getting ready',
  listening: 'Listening',
  thinking: 'Thinking',
  answering: 'Answering',
  searching: 'Searching the web',
  opening: 'Opening',
  running: 'Running command',
  preview: 'Review command',
  error: "Couldn't complete that",
  ended: 'Listening stopped',
};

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

type Props = {
  state: AssistantPanelState;
  control(action: AssistantPanelAction, token?: string): void;
  subscribeLevel?: SubscribeLevel;
};

export function DesktopAssistantPanelView({ state, control, subscribeLevel }: Props) {
  const visualState = state.phase === 'thinking' ? state.activity ?? 'thinking' : state.phase;
  const title = state.phase === 'thinking' && state.activity === 'opening' && state.targetLabel
    ? `Opening ${state.targetLabel}…`
    : activityLabels[visualState];
  const microphone = state.phase === 'listening' ? 'Microphone on.' : 'Microphone off.';
  const answer = 'message' in state ? state.message : undefined;
  const streaming = state.phase === 'thinking' && state.activity === 'answering' && !!answer;
  const commandId = useId();
  const orb = useRef<HTMLSpanElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const followAnswer = useRef(true);
  const scrollTurn = useRef<{ id: string; streaming: boolean } | null>(null);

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
    scrollTurn.current = { id: state.id, streaming };
  }, [answer, state.id, streaming]);

  useEffect(() => {
    const mark = orb.current;
    if (!mark) return;
    const showLevel = (level: number) => {
      const safe = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
      mark.style.setProperty('--yy-assistant-level', String(safe));
    };
    showLevel(0);
    if (!subscribeLevel || state.phase !== 'listening') return;
    return subscribeLevel(showLevel);
  }, [state.phase, state.id, subscribeLevel]);

  return (
    <main
      className="yy-assistant"
      data-phase={visualState}
      data-result={answer && state.phase === 'listening' ? 'true' : undefined}
      aria-label="Yap Yap Desktop Assistant"
    >
      <div className="yy-assistant-pill">
        <header className="yy-assistant-header">
          <div className="yy-assistant-status" role="status" aria-live="polite" aria-atomic="true">
            <span className="yy-assistant-title">{title}</span>
            <span className="yy-assistant-sr-only">{' '}{microphone}</span>
          </div>
          <button type="button" className="yy-assistant-stop" disabled={!state.id} onClick={() => control('stop')}>
            {state.phase === 'error' || state.phase === 'ended' ? 'Close' : 'Stop'}
          </button>
        </header>
        {state.phase === 'preview' && (
          <div className="yy-assistant-approval" role="group" aria-label="Command approval">
            <p>{state.title}</p>
            <code id={commandId}>{state.command}</code>
            <div className="yy-assistant-approval-actions">
              <button
                type="button"
                className="yy-assistant-stop"
                aria-describedby={commandId}
                onClick={() => control('reject', state.token)}
              >
                Reject
              </button>
              <button
                type="button"
                className="yy-assistant-stop yy-assistant-approve"
                aria-describedby={commandId}
                onClick={() => control('approve', state.token)}
              >
                Approve
              </button>
            </div>
          </div>
        )}
        {answer && (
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
              : <p className="yy-assistant-answer" dir="auto">{answer}</p>}
          </div>
        )}
      </div>
      <div className="yy-assistant-sr-only" aria-live="polite" aria-atomic="true">
        {state.phase !== 'thinking' ? answer : undefined}
      </div>
      <span className="yy-assistant-orb" ref={orb} aria-hidden="true">
        <span className="yy-assistant-sphere" />
      </span>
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
      if (event.key === 'Escape') api.control(state.id, 'cancel');
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [state, api]);
  if (!state) return <DesktopAssistantPanelView state={{ phase: 'starting', id: '' }} control={() => {}} />;
  return <DesktopAssistantPanelView state={state} subscribeLevel={api?.onLevel} control={(action, token) => api?.control(state.id, action, token)} />;
}
