import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { insideArea, needsSheet, overlap, placeBlocks, type AssistantBlocksBridge, type ScreenBlock, type ScreenScene } from '../../electron/desktopAssistantBlocksLayout';
import type { HudHitRect } from '../../electron/hudBounds';
import { AnswerMarkdown } from './AnswerMarkdown';
import './DesktopAssistantBlocks.css';

declare global {
  interface Window { yapBlocks?: AssistantBlocksBridge }
}

const X_SIZE = 24;
/** The X sits on the frame's corner, or inside it at the edge of the screen. */
const corner = (box: HudHitRect) => ({
  left: Math.min(window.innerWidth - X_SIZE, box.right - X_SIZE / 2 + 2),
  top: Math.max(0, box.top - X_SIZE / 2 - 2),
});

/** A line around a box as a hand draws it: a bit uneven, and its end crosses its beginning. */
export function handDrawnLoop(width: number, height: number): string {
  const [rx, ry] = [width / 2, height / 2];
  const points = Array.from({ length: 15 }, (_, i) => {
    const angle = -2.2 + (i / 13) * Math.PI * 2;
    const uneven = 1 + 0.035 * Math.sin(i * 2.3) + (i > 12 ? 0.05 : 0);
    // Between an ellipse and a rectangle, so that it stays clear of the corners of what is in it.
    const [x, y] = [Math.cos(angle), Math.sin(angle)].map(value => Math.sign(value) * Math.abs(value) ** 0.72);
    return [rx + rx * uneven * x, ry + ry * uneven * y];
  });
  const middle = (a: number[], b: number[]) => `${((a[0] + b[0]) / 2).toFixed(1)} ${((a[1] + b[1]) / 2).toFixed(1)}`;
  return `M ${middle(points[0], points[1])} ` + points.slice(1, -1).map((point, i) => `Q ${point[0].toFixed(1)} ${point[1].toFixed(1)} ${middle(point, points[i + 2])}`).join(' ');
}

const LOOP_PAD = 8;
function Loop({ box }: { box: HudHitRect }) {
  const [width, height] = [box.right - box.left + LOOP_PAD * 2, box.bottom - box.top + LOOP_PAD * 2];
  const path = handDrawnLoop(width, height);
  return (
    <svg className="yy-blocks-loop" aria-hidden="true" width={width} height={height} style={{ left: box.left - LOOP_PAD, top: box.top - LOOP_PAD }}>
      <path d={path} pathLength={1} className="yy-blocks-loop-edge" />
      <path d={path} pathLength={1} />
    </svg>
  );
}

/** Each paragraph is a shape of its own that follows its lines. `**` is all the Markdown that short answers hold. */
function Words({ text, markdown }: Pick<ScreenBlock, 'text' | 'markdown'>) {
  return text.split(/\n+/).filter(line => line.trim()).map((line, i) => (
    <p key={i} dir="auto"><span className="yy-blocks-ink">{markdown ? line.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1') : line}</span></p>
  ));
}

export function DesktopAssistantBlocks({ api = window.yapBlocks }: { api?: AssistantBlocksBridge }) {
  const [scene, setScene] = useState<ScreenScene>();
  const [places, setPlaces] = useState<Record<string, HudHitRect>>({});
  const [copied, setCopied] = useState<string>();
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!api) return;
    let live = true;
    // A scene that was sent after the first one must win.
    let newer = false;
    const stop = api.onScene(next => { newer = true; setScene(next ?? undefined); });
    void api.ready().then(first => { if (live && !newer && first) setScene(first); }).catch(() => {});
    return () => { live = false; stop(); };
  }, [api]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(undefined), 1_800);
    return () => clearTimeout(timer);
  }, [copied]);

  useLayoutEffect(() => {
    if (!scene || !root.current) return;
    const boxes = [...root.current.querySelectorAll<HTMLElement>('[data-block]')];
    const area = { width: window.innerWidth, height: window.innerHeight };
    const next: Record<string, HudHitRect> = {};
    const fresh: ScreenBlock[] = [];
    const sizes = new Map(scene.blocks.map(block => {
      const box = boxes.find(candidate => candidate.dataset.block === block.id)!;
      return [block.id, { width: box.offsetWidth, height: box.offsetHeight, near: block.near, within: block.within }];
    }));
    // A block that is on the screen stays where it is when another one goes, and while more is written into it.
    for (const block of scene.blocks) {
      const kept = places[block.id];
      const size = sizes.get(block.id)!;
      if (!kept) { fresh.push(block); continue; }
      const grown = kept.right - kept.left !== size.width || kept.bottom - kept.top !== size.height;
      const place = grown ? insideArea(kept, size, area) : kept;
      if (grown && scene.avoid.some(other => overlap(place, other) > 0)) fresh.push(block); else next[block.id] = place;
    }
    const found = placeBlocks(fresh.map(({ id }) => sizes.get(id)!), scene.marks.map(mark => mark.box), [...scene.avoid, ...Object.values(next)], area, scene.busy);
    fresh.forEach(({ id }, i) => { next[id] = found[i]; });
    const same = (a?: HudHitRect, b?: HudHitRect) => a?.left === b?.left && a?.top === b?.top && a?.right === b?.right && a?.bottom === b?.bottom;
    if (Object.keys(next).length !== Object.keys(places).length || Object.keys(next).some(id => !same(next[id], places[id]))) setPlaces(next);
  }, [scene, places]);

  const placed = scene?.blocks.every(({ id }) => places[id]);
  useLayoutEffect(() => {
    if (!api || !scene || !placed || !root.current) return;
    api.hitRegions([...root.current.querySelectorAll<HTMLElement>('[data-hit]')].map(element => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return { left, top, right, bottom };
    }));
  }, [api, scene, placed, places]);

  const turn = scene?.turn;
  useEffect(() => {
    if (!api || turn === undefined || !placed) return;
    // Two frames, so that it has been painted before main says that it is on the screen.
    let second = 0;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => api.presented(turn)); });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [api, turn, placed]);

  if (!scene) return null;
  return (
    <main className="yy-blocks" ref={root} data-behind={scene.dark === false ? 'light' : 'dark'} aria-label="Yap Yap on your screen">
      {scene.marks.map(({ id, box, pick, loop }) => (
        <div key={id} className="yy-blocks-item">
          {loop ? <Loop box={box} /> : (
            <div className="yy-blocks-frame" data-pick={pick ? 'true' : undefined} style={{ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top }}>
              {pick && <button type="button" data-hit className="yy-blocks-pick" aria-label={`Choose ${pick}`} onClick={() => api?.pick(id)} />}
            </div>
          )}
          <button type="button" data-hit className="yy-blocks-x" style={corner(box)} aria-label="Remove marking" onClick={() => api?.dismiss(id)}><X size={13} aria-hidden="true" /></button>
        </div>
      ))}
      {scene.blocks.map(block => {
        const { id, title, code, text, markdown } = block;
        const place = places[id];
        const sheet = needsSheet(block);
        return (
          <section key={id} className="yy-blocks-item yy-blocks-text" data-sheet={sheet || undefined} data-block={id} data-hit data-placed={Boolean(place)}
            style={place ? { left: place.left, top: place.top } : undefined}>
            <div className="yy-blocks-scroll">
              {title && <p className="yy-blocks-title" dir="auto">{sheet ? title : <span className="yy-blocks-ink">{title}</span>}</p>}
              {code && <code className="yy-blocks-code" dir="ltr">{code}</code>}
              {!sheet ? <Words text={text} markdown={markdown} /> : markdown ? <AnswerMarkdown text={text} className="yy-blocks-answer" /> : <p dir="auto" className="yy-blocks-plain">{text}</p>}
            </div>
            <div className="yy-blocks-tools">
              <button type="button" data-hit className="yy-blocks-x" aria-label={copied === id ? 'Copied' : 'Copy'}
                onClick={() => void api?.copy(id).then(done => { if (done) setCopied(id); }, () => {})}>
                {copied === id ? <Check size={13} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
              </button>
              <button type="button" data-hit className="yy-blocks-x" aria-label="Remove note" onClick={() => api?.dismiss(id)}><X size={13} aria-hidden="true" /></button>
            </div>
          </section>
        );
      })}
    </main>
  );
}
