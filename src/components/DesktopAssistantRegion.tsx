import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import { ScanLine, X } from 'lucide-react';
import { ASSISTANT_REGION_MAX_QUESTION, type AssistantRegionBridge, type AssistantRegionPreview } from '../../electron/desktopAssistantProtocol';
import './DesktopAssistantRegion.css';

declare global {
  interface Window { yapRegion?: AssistantRegionBridge }
}

type Point = { x: number; y: number };
const selection = (a: Point, b: Point) => ({
  left: Math.min(a.x, b.x), top: Math.min(a.y, b.y),
  right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y),
});

export function DesktopAssistantRegion({ api = window.yapRegion }: { api?: AssistantRegionBridge }) {
  const [destination, setDestination] = useState<string>();
  const [preview, setPreview] = useState<AssistantRegionPreview>();
  const [question, setQuestion] = useState('');
  const [selectionBox, setSelection] = useState<ReturnType<typeof selection>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const gesture = useRef<{ id: number; from: Point } | undefined>(undefined);
  const working = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const enabled = useRef(true);

  useEffect(() => {
    enabled.current = true;
    let live = true;
    void api?.ready().then(next => { if (live && next) setDestination(next.destination); }).catch(() => {});
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      enabled.current = false;
      void api?.cancel(true);
    };
    window.addEventListener('keydown', onKey);
    return () => { live = false; enabled.current = false; window.removeEventListener('keydown', onKey); };
  }, [api]);

  useEffect(() => { if (preview) input.current?.focus(); }, [preview]);

  function cancel() {
    enabled.current = false;
    setPreview(undefined);
    setQuestion('');
    void api?.cancel(false);
  }

  function point(event: PointerEvent<HTMLElement>) {
    return {
      x: Math.max(0, Math.min(window.innerWidth, event.clientX)),
      y: Math.max(0, Math.min(window.innerHeight, event.clientY)),
    };
  }

  function begin(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || working.current || gesture.current) return;
    const from = point(event);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    gesture.current = { id: event.pointerId, from };
    setError('');
    setSelection(selection(from, from));
  }

  function move(event: PointerEvent<HTMLElement>) {
    if (gesture.current?.id === event.pointerId) setSelection(selection(gesture.current.from, point(event)));
  }

  async function finish(event: PointerEvent<HTMLElement>) {
    if (gesture.current?.id !== event.pointerId || !api || working.current) return;
    const rect = selection(gesture.current.from, point(event));
    gesture.current = undefined;
    setSelection(undefined);
    if (rect.right - rect.left < 12 || rect.bottom - rect.top < 12) {
      setError('Drag a rectangle around the area you want to share.');
      return;
    }
    working.current = true;
    setBusy(true);
    try {
      const crop = await api.capture(rect);
      if (!enabled.current) return;
      if (crop) setPreview(crop);
      else setError('Could not capture that region. Select a smaller area and try again.');
    } catch {
      if (enabled.current) setError('Could not capture that region. Try again.');
    } finally {
      working.current = false;
      if (enabled.current) setBusy(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || !api || working.current || !enabled.current || !question.trim()) return;
    working.current = true;
    setBusy(true);
    try {
      if (await api.send(preview.token, question.trim())) {
        setPreview(undefined);
        setQuestion('');
      } else if (enabled.current) setError('This preview expired. Nothing was sent.');
    } catch {
      if (enabled.current) setError('This preview could not be sent. Try again.');
    } finally {
      working.current = false;
      if (enabled.current) setBusy(false);
    }
  }

  if (!destination) return null;
  return (
    <main className="yy-region" aria-label="Ask about a screen area">
      {!preview ? <>
        <section className="yy-region-scene" aria-label="Draw a screen region" onPointerDown={begin} onPointerMove={move}
          onPointerUp={event => { void finish(event); }} onPointerCancel={() => { gesture.current = undefined; setSelection(undefined); }}>
          {selectionBox && <div className="yy-region-selection" aria-hidden="true" style={{
            left: selectionBox.left, top: selectionBox.top,
            width: selectionBox.right - selectionBox.left, height: selectionBox.bottom - selectionBox.top,
          }} />}
        </section>
        <div className="yy-region-hint">
          <ScanLine size={19} aria-hidden="true" />
          <div role="status">{busy ? 'Preparing your preview…' : error || 'Drag to select an area. Nothing is sent until you choose Send.'}</div>
          <button type="button" onClick={cancel}><X size={16} aria-hidden="true" /> Cancel</button>
        </div>
      </> : (
        <form className="yy-region-preview" aria-label="Review the exact screenshot" onSubmit={event => { void send(event); }}>
          <div className="yy-region-title">
            <div><h1>Review screenshot</h1><p>Only this crop and your question will be sent.</p></div>
            <button type="button" onClick={cancel} aria-label="Cancel without sending"><X size={20} aria-hidden="true" /></button>
          </div>
          <figure><img src={preview.dataUrl} alt="Exact crop to be sent" draggable={false} /></figure>
          <label htmlFor="yy-region-question">Your question</label>
          <textarea id="yy-region-question" rows={2} maxLength={ASSISTANT_REGION_MAX_QUESTION}
            ref={input} value={question} onChange={event => setQuestion(event.target.value)} />
          {error && <p role="status">{error}</p>}
          <div className="yy-region-actions">
            <button type="button" onClick={cancel}>Cancel</button>
            <button type="submit" disabled={busy || !question.trim()}>Send to {destination}</button>
          </div>
        </form>
      )}
    </main>
  );
}
