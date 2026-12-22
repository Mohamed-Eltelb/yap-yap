import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { placeBlocks, type AssistantBlocksBridge, type ScreenScene } from '../../electron/desktopAssistantBlocksLayout';
import type { HudHitRect } from '../../electron/hudBounds';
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

export function DesktopAssistantBlocks({ api = window.yapBlocks }: { api?: AssistantBlocksBridge }) {
  const [scene, setScene] = useState<ScreenScene>();
  const [places, setPlaces] = useState<Record<string, HudHitRect>>({});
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

  useLayoutEffect(() => {
    if (!scene || !root.current) return;
    const boxes = [...root.current.querySelectorAll<HTMLElement>('[data-block]')];
    // A block that is on the screen stays where it is when another one goes.
    const kept = (id: string) => places[id];
    const fresh = scene.blocks.filter(({ id }) => !kept(id));
    if (!fresh.length) return;
    const found = placeBlocks(fresh.map(block => {
      const box = boxes.find(candidate => candidate.dataset.block === block.id)!;
      return { width: box.offsetWidth, height: box.offsetHeight, near: block.near };
    }), scene.marks.map(mark => mark.box), [...scene.avoid, ...scene.blocks.flatMap(({ id }) => kept(id) ?? [])],
    { width: window.innerWidth, height: window.innerHeight });
    setPlaces({ ...Object.fromEntries(scene.blocks.flatMap(({ id }) => (kept(id) ? [[id, kept(id)]] : []))), ...Object.fromEntries(fresh.map(({ id }, i) => [id, found[i]])) });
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
    <main className="yy-blocks" ref={root} aria-label="Yap Yap on your screen">
      {scene.marks.map(({ id, box, pick }) => (
        <div key={id} className="yy-blocks-item">
          <div className="yy-blocks-frame" data-pick={pick ? 'true' : undefined} style={{ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top }}>
            {pick && <button type="button" data-hit className="yy-blocks-pick" aria-label={`Choose ${pick}`} onClick={() => api?.pick(id)} />}
          </div>
          <button type="button" data-hit className="yy-blocks-x" style={corner(box)} aria-label="Remove marking" onClick={() => api?.dismiss(id)}><X size={13} aria-hidden="true" /></button>
        </div>
      ))}
      {scene.blocks.map(({ id, title, code, text }) => {
        const place = places[id];
        return (
          <section key={id} className="yy-blocks-item yy-blocks-text" data-asks={code ? 'true' : undefined} data-block={id} data-hit data-placed={Boolean(place)}
            style={place ? { left: place.left, top: place.top } : undefined}>
            <div className="yy-blocks-scroll">
              {title && <p className="yy-blocks-title" dir="auto">{title}</p>}
              {code && <code className="yy-blocks-code" dir="ltr">{code}</code>}
              <p dir="auto">{text}</p>
            </div>
            <button type="button" data-hit className="yy-blocks-x" aria-label="Remove note" onClick={() => api?.dismiss(id)}><X size={13} aria-hidden="true" /></button>
          </section>
        );
      })}
    </main>
  );
}
