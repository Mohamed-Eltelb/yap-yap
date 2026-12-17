import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react';
import { GripVertical, MousePointer2, Move, Pencil, Square, Trash2, Undo2, X } from 'lucide-react';
import { isHighlightLayout, type HighlightLayout } from '../../electron/desktopAssistantHighlightGeometry';
import type { AssistantMarkupBridge } from '../../electron/desktopAssistantProtocol';
import './DesktopAssistantMarkup.css';

declare global {
  interface Window { yapMarkup?: AssistantMarkupBridge }
}

type Point = { x: number; y: number };
type Tool = 'pen' | 'box' | 'move';
type Mark = { kind: 'pen' | 'box'; points: Point[]; offset: Point };
type Gesture = { kind: 'draw'; mark: Mark } | { kind: 'move'; index: number; from: Point; to: Point };
// Smaller boxes are almost always an accidental click with the box tool.
const MIN_BOX = 4;
const tools = [
  { id: 'pen', label: 'Draw', Icon: Pencil },
  { id: 'box', label: 'Box an area', Icon: Square },
  { id: 'move', label: 'Move mark', Icon: Move },
] as const;

function shift(mark: Mark, from: Point, to: Point): Mark {
  return { ...mark, offset: { x: mark.offset.x + to.x - from.x, y: mark.offset.y + to.y - from.y } };
}

function isBox(mark: Mark) {
  const start = mark.points[0], end = mark.points[mark.points.length - 1];
  return mark.points.length > 1 && Math.abs(end.x - start.x) >= MIN_BOX && Math.abs(end.y - start.y) >= MIN_BOX;
}

/** The most recent box, in window pixels and inside its stroke, for Ask. */
function lastBox(marks: Mark[]) {
  const mark = [...marks].reverse().find(candidate => candidate.kind === 'box' && isBox(candidate));
  if (!mark) return undefined;
  const start = mark.points[0], end = mark.points[mark.points.length - 1];
  const inset = 3;
  const box = {
    left: Math.min(start.x, end.x) + mark.offset.x + inset, top: Math.min(start.y, end.y) + mark.offset.y + inset,
    right: Math.max(start.x, end.x) + mark.offset.x - inset, bottom: Math.max(start.y, end.y) + mark.offset.y - inset,
  };
  return box.right - box.left >= 12 && box.bottom - box.top >= 12 ? box : undefined;
}

function Shape({ mark, index }: { mark: Mark; index?: number }) {
  const start = mark.points[0], end = mark.points[mark.points.length - 1];
  const line = mark.points.map(point => point.x + ',' + point.y).join(' ');
  return (
    <g data-mark={index} transform={'translate(' + mark.offset.x + ', ' + mark.offset.y + ')'}>
      {mark.kind === 'box'
        ? <rect x={Math.min(start.x, end.x)} y={Math.min(start.y, end.y)}
          width={Math.abs(start.x - end.x)} height={Math.abs(start.y - end.y)} rx={4} className="yy-markup-box" />
        : mark.points.length === 1
          ? <>
            <circle cx={start.x} cy={start.y} r={10} className="yy-markup-hit" />
            <circle cx={start.x} cy={start.y} r={2.5} className="yy-markup-dot" />
          </>
          : <>
            {/* A wide invisible stroke makes thin lines easy to grab with Move. */}
            <polyline points={line} className="yy-markup-hit" />
            <polyline points={line} className="yy-markup-stroke" />
          </>}
    </g>
  );
}

export function DesktopAssistantMarkup({ api = window.yapMarkup }: { api?: AssistantMarkupBridge }) {
  const [mode, setMode] = useState<'draw' | 'highlight' | null>(null);
  const [layout, setLayout] = useState<HighlightLayout>();
  const [tool, setTool] = useState<Tool>('pen');
  const [pinned, setPinned] = useState(false);
  const [board, setBoard] = useState<{ marks: Mark[]; prior: Mark[][] }>({ marks: [], prior: [] });
  const [preview, setPreview] = useState<Gesture>();
  const toolbar = useRef<HTMLDivElement>(null);
  const highlightRing = useRef<HTMLDivElement>(null);
  const active = useRef<{ pointer: number; gesture: Gesture } | undefined>(undefined);
  // Toolbar position in window pixels; undefined keeps it centred at the top.
  const [place, setPlace] = useState<Point>();
  const [dragging, setDragging] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [notice, setNotice] = useState('');
  const grab = useRef<{ pointer: number; offset: Point } | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void api?.ready().then(next => { if (live) setMode(next); }).catch(() => {});
    return () => { live = false; };
  }, [api]);

  useEffect(() => {
    if (mode !== 'highlight' || !api) return;
    let live = true;
    void api.layout().then(next => { if (live && isHighlightLayout(next)) setLayout(next); }).catch(() => {});
    return () => { live = false; };
  }, [api, mode]);

  useEffect(() => {
    if (mode !== 'highlight' || !api || !layout) return;
    // Main shows the transparent native window before returning this mode. Allow
    // its mounted ring a paint opportunity before acknowledging presentation.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        const ring = highlightRing.current;
        if (ring?.isConnected && ring.offsetWidth > 0 && ring.offsetHeight > 0) api.highlightPresented();
      });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [api, mode, layout]);

  useLayoutEffect(() => {
    if (mode !== 'draw' || !api) return;
    const publish = () => {
      const bounds = toolbar.current?.getBoundingClientRect();
      // While dragging, the whole window takes the mouse so the drag can't fall through to apps.
      api.pin(pinned && !dragging && bounds ? { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom } : null);
    };
    publish();
    window.addEventListener('resize', publish);
    return () => window.removeEventListener('resize', publish);
  }, [api, mode, pinned, dragging, place]);

  /** Keep the whole toolbar inside the window. */
  function clamp(next: Point): Point {
    const bar = toolbar.current?.getBoundingClientRect();
    const width = bar?.width ?? 0, height = bar?.height ?? 0;
    return {
      x: Math.round(Math.max(0, Math.min(window.innerWidth - width, next.x))),
      y: Math.round(Math.max(0, Math.min(window.innerHeight - height, next.y))),
    };
  }

  function currentPlace(): Point {
    const bar = toolbar.current?.getBoundingClientRect();
    return place ?? { x: bar?.left ?? 0, y: bar?.top ?? 0 };
  }

  function startGrab(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || grab.current) return;
    const from = currentPlace();
    grab.current = { pointer: event.pointerId, offset: { x: event.clientX - from.x, y: event.clientY - from.y } };
    setPlace(from);
    setDragging(true);
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* The drag still follows moves over the handle. */ }
  }

  function moveGrab(event: PointerEvent<HTMLButtonElement>) {
    const held = grab.current;
    if (!held || held.pointer !== event.pointerId) return;
    setPlace(clamp({ x: event.clientX - held.offset.x, y: event.clientY - held.offset.y }));
  }

  function endGrab(event: PointerEvent<HTMLButtonElement>) {
    if (grab.current?.pointer !== event.pointerId) return;
    grab.current = undefined;
    setDragging(false);
  }

  function nudge(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const step = event.shiftKey ? 40 : 10;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!delta) return;
    event.preventDefault();
    const from = currentPlace();
    setPlace(clamp({ x: from.x + delta[0], y: from.y + delta[1] }));
  }

  // Keep a moved toolbar on screen when the window changes size.
  useEffect(() => {
    if (!place) return;
    const keep = () => setPlace(current => current && clamp(current));
    window.addEventListener('resize', keep);
    return () => window.removeEventListener('resize', keep);
  }, [place]);

  function undo() {
    setBoard(current => {
      const previous = current.prior.at(-1);
      return previous ? { marks: previous, prior: current.prior.slice(0, -1) } : current;
    });
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && mode === 'draw') {
        event.preventDefault();
        api?.cancelSession();
        return;
      }
      if (mode === 'draw' && event.ctrlKey && event.key.toLowerCase() === 'z') undo();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [mode, api]);

  function commit(next: (marks: Mark[]) => Mark[]) {
    setBoard(current => ({ marks: next(current.marks), prior: [...current.prior.slice(-49), current.marks] }));
  }

  function point(event: PointerEvent<SVGSVGElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(rect.width, Math.round(event.clientX - rect.left))),
      y: Math.max(0, Math.min(rect.height, Math.round(event.clientY - rect.top))),
    };
  }

  function begin(event: PointerEvent<SVGSVGElement>) {
    if (pinned || event.button !== 0 || active.current) return;
    const start = point(event);
    let gesture: Gesture;
    if (tool === 'move') {
      const selected = (event.target as Element).closest('[data-mark]')?.getAttribute('data-mark');
      if (selected == null || !board.marks[Number(selected)]) return;
      gesture = { kind: 'move', index: Number(selected), from: start, to: start };
    } else {
      gesture = { kind: 'draw', mark: { kind: tool, points: [start], offset: { x: 0, y: 0 } } };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    active.current = { pointer: event.pointerId, gesture };
    setPreview(gesture);
  }

  function track(event: PointerEvent<SVGSVGElement>) {
    const current = active.current;
    if (!current || current.pointer !== event.pointerId) return;
    const next = point(event);
    const gesture = current.gesture;
    if (gesture.kind === 'move') current.gesture = { ...gesture, to: next };
    else {
      const { mark } = gesture;
      const previous = mark.points.at(-1)!;
      if (previous.x === next.x && previous.y === next.y) return;
      const points = mark.kind === 'box' ? [mark.points[0], next] : [...mark.points.slice(0, 1599), next];
      current.gesture = { kind: 'draw', mark: { ...mark, points } };
    }
    setPreview(current.gesture);
  }

  function finish(event: PointerEvent<SVGSVGElement>, save: boolean) {
    if (active.current?.pointer !== event.pointerId) return;
    if (save) track(event);
    const gesture = active.current.gesture;
    active.current = undefined;
    setPreview(undefined);
    if (!save) return;
    if (gesture.kind === 'move') {
      if (gesture.from.x === gesture.to.x && gesture.from.y === gesture.to.y) return;
      commit(marks => marks.map((mark, index) => index === gesture.index ? shift(mark, gesture.from, gesture.to) : mark));
    } else if (gesture.mark.kind === 'pen' || isBox(gesture.mark)) {
      commit(marks => [...marks.slice(-79), gesture.mark]);
    }
  }

  if (mode === 'highlight') return layout ? (
    <div className="yy-markup-spot" aria-hidden="true">
      <div ref={highlightRing} className="yy-markup-focus" style={{
        left: layout.ring.x, top: layout.ring.y, width: layout.ring.width, height: layout.ring.height,
      }} />
      <svg className="yy-markup-pointer" viewBox="0 0 22 28" width="22" height="28" data-flip-x={layout.flipX} data-flip-y={layout.flipY}
        style={{ left: layout.tip.x - (layout.flipX ? 20.5 : 1.5), top: layout.tip.y - (layout.flipY ? 26.5 : 1.5) }}>
        <path d="M1.5 1.5v20.2l5.3-5 3.6 8.6 3.6-1.5-3.5-8.4h7.4z" />
      </svg>
    </div>
  ) : null;
  if (mode !== 'draw') return null;
  const askArea = lastBox(board.marks);

  async function ask() {
    if (!api || !askArea || capturing) return;
    setNotice('');
    // Hide the toolbar and tint first; the marks stay in the picture.
    setCapturing(true);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const sent = await api.ask(askArea).catch(() => false);
    if (!sent) {
      setCapturing(false);
      setNotice('Couldn’t capture that area. Try again.');
    }
  }

  return (
    <main className="yy-markup" data-tool={tool} data-pinned={pinned} data-moving={preview?.kind === 'move'} data-capturing={capturing || undefined}>
      <svg className="yy-markup-canvas" aria-hidden="true" onPointerDown={begin} onPointerMove={track}
        onPointerUp={event => finish(event, true)} onPointerCancel={event => finish(event, false)}
        onLostPointerCapture={event => finish(event, false)}>
        {board.marks.map((mark, index) => (
          <Shape key={index} index={index} mark={preview?.kind === 'move' && preview.index === index
            ? shift(mark, preview.from, preview.to) : mark} />
        ))}
        {preview?.kind === 'draw' && <Shape mark={preview.mark} />}
      </svg>
      <div className="yy-markup-toolbar" role="group" aria-label="Screen markup" ref={toolbar}
        data-placed={Boolean(place)} data-dragging={dragging}
        style={place ? { left: place.x, top: place.y } : undefined}>
        <button type="button" className="yy-markup-grip" title="Move toolbar (arrow keys, double-click to reset)"
          aria-label="Move toolbar" onPointerDown={startGrab} onPointerMove={moveGrab}
          onPointerUp={endGrab} onPointerCancel={endGrab} onLostPointerCapture={endGrab}
          onKeyDown={nudge} onDoubleClick={() => setPlace(undefined)}>
          <GripVertical size={16} aria-hidden="true" />
        </button>
        {tools.map(({ id, label, Icon }) => (
          <button key={id} type="button" title={label} aria-label={label} aria-pressed={tool === id && !pinned}
            onClick={() => { setTool(id); setPinned(false); }}><Icon size={16} aria-hidden="true" /></button>
        ))}
        <button type="button" title="Use apps under markup" aria-label="Use apps under markup" aria-pressed={pinned}
          onClick={() => setPinned(value => !value)}><MousePointer2 size={16} aria-hidden="true" /></button>
        <span aria-hidden="true" className="yy-markup-divider" />
        <button type="button" title="Undo" aria-label="Undo" disabled={!board.prior.length} onClick={undo}><Undo2 size={16} aria-hidden="true" /></button>
        <button type="button" title="Clear marks" aria-label="Clear marks" disabled={!board.marks.length}
          onClick={() => commit(() => [])}><Trash2 size={16} aria-hidden="true" /></button>
        <span aria-hidden="true" className="yy-markup-divider" />
        <button type="button" className="yy-markup-ask" disabled={!askArea || capturing}
          title={askArea ? 'Ask about the last box by voice' : 'Draw a box around what you want to ask about'}
          onClick={() => { void ask(); }}>Ask</button>
        <button type="button" title="Close markup and return to the assistant" aria-label="Close markup" onClick={() => api?.close()}><X size={16} aria-hidden="true" /></button>
      </div>
      <p className="yy-markup-notice" role="status">{notice}</p>
    </main>
  );
}
