// Shapes a model can ask for, worked out as strokes of the mouse. A model is good at saying where the corners of a board go
// and bad at working out where its 18 lines run, so the lines are computed here.

export type DrawPoint = [number, number];
/** One stroke with the button held. A stroke of one point is a click. */
export type DrawStroke = DrawPoint[];

const MAX_CELLS = 40;
const ELLIPSE_POINTS = 40;

const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Points as [[x, y], …], and also as [x, y, x, y, …] or [{ x, y }, …], which models mix up. */
export function drawPoints(value: unknown): DrawPoint[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  if (value.every(number)) return value.length % 2 ? undefined : Array.from({ length: value.length / 2 }, (_, i): DrawPoint => [value[2 * i], value[2 * i + 1]]);
  const points = value.map((one): DrawPoint | undefined => {
    const [x, y] = Array.isArray(one) ? one : one && typeof one === 'object' ? [(one as { x?: unknown }).x, (one as { y?: unknown }).y] : [];
    return number(x) && number(y) ? [x, y] : undefined;
  });
  return points.every((point) => point !== undefined) ? points as DrawPoint[] : undefined;
}

/**
 * Where the point (u, v) of a unit square lies on a four-cornered surface seen in perspective: cells that are further away
 * come out smaller. The corners go around the surface. Undefined when they span no surface.
 */
export function onSurface([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]: readonly DrawPoint[]): ((u: number, v: number) => DrawPoint) | undefined {
  const [dx1, dx2, dx3] = [x1 - x2, x3 - x2, x0 - x1 + x2 - x3];
  const [dy1, dy2, dy3] = [y1 - y2, y3 - y2, y0 - y1 + y2 - y3];
  const size = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(size) < 1e-6) return undefined;
  const g = (dx3 * dy2 - dx2 * dy3) / size;
  const h = (dx1 * dy3 - dx3 * dy1) / size;
  // Corners that cross over, or a surface seen from behind.
  if (1 + g <= 0 || 1 + h <= 0 || 1 + g + h <= 0) return undefined;
  return (u, v) => {
    const w = g * u + h * v + 1;
    return [((x1 - x0 + g * x1) * u + (x3 - x0 + h * x3) * v + x0) / w, ((y1 - y0 + g * y1) * u + (y3 - y0 + h * y3) * v + y0) / w];
  };
}

/** The strokes of one shape, undefined when it makes no sense. */
export function shapeStrokes(shape: unknown): DrawStroke[] | undefined {
  if (!shape || typeof shape !== 'object') return undefined;
  const { type, points: given, rows, columns } = shape as Record<string, unknown>;
  const points = drawPoints(given);
  if (!points) return undefined;
  switch (type) {
    case 'line': return points.length > 1 ? [points] : undefined;
    case 'clicks': return points.map((point) => [point]);
    case 'polygon': return points.length > 2 ? [[...points, points[0]]] : undefined;
    case 'rectangle':
    case 'ellipse': {
      if (points.length < 2) return undefined;
      const xs = points.map(([x]) => x);
      const ys = points.map(([, y]) => y);
      const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      if (type === 'rectangle') return [[[left, top], [right, top], [right, bottom], [left, bottom], [left, top]]];
      return [Array.from({ length: ELLIPSE_POINTS + 1 }, (_, i): DrawPoint => {
        // It ends exactly where it began. Off by a rounding, a color would run out through the gap.
        const turn = (2 * Math.PI * (i % ELLIPSE_POINTS)) / ELLIPSE_POINTS;
        return [(left + right) / 2 + ((right - left) / 2) * Math.cos(turn), (top + bottom) / 2 + ((bottom - top) / 2) * Math.sin(turn)];
      })];
    }
    case 'grid':
    case 'every_second_cell': {
      const count = (value: unknown) => (number(value) && value >= 1 && value <= MAX_CELLS ? Math.round(value) : undefined);
      const [down, across] = [count(rows), count(columns)];
      const at = points.length === 4 ? onSurface(points) : undefined;
      if (!down || !across || !at) return undefined;
      if (type === 'every_second_cell') {
        return Array.from({ length: down * across }, (_, i) => [Math.floor(i / across), i % across]).filter(([row, column]) => (row + column) % 2)
          .map(([row, column]) => [at((column + 0.5) / across, (row + 0.5) / down)]);
      }
      return [
        ...Array.from({ length: down + 1 }, (_, i) => [at(0, i / down), at(1, i / down)]),
        ...Array.from({ length: across + 1 }, (_, i) => [at(i / across, 0), at(i / across, 1)]),
      ];
    }
    default: return undefined;
  }
}

// --- Planning a whole picture -------------------------------------------------------------------------------------------

/**
 * For the text model, which plans far better than one that sees. It says which colored shapes lie over each other. Which
 * lines are hidden, and where to click to fill an area so that no color runs out, is worked out here.
 */
export const DRAWING_PROMPT = [
  'You design a picture that Yap Yap then draws in a paint app. The input is JSON: draw (what to draw), asked (the words of the user, who can also have asked for other things than the picture), canvas (its width and height), and controls (what can be pressed in the app).',
  'Reply with one JSON object and nothing else: {"pencil":"id","fill":"id","shapes":[{"type":"polygon","points":[[0,0],[10,0],[10,10]],"color":"id","line":"id"}]}',
  'With before and change in the input, before is your last design of the picture. Do what change says, and all that asked wants in the picture, and keep everything else exactly as it was. Reply with the whole new design.',
  'pencil: the id of the pencil, or of a thin brush. fill: the id of the tool that fills an area, null when there is none.',
  'shapes: from back to front. A later shape covers what is behind it, as with paper cut-outs. So draw every thing whole, and put what is in front after it. color: the id of its color, null when it only has an outline. line: the id of the color of its outline, usually black, never white.',
  'Types: "polygon" with its corners in order. "rectangle" and "ellipse" with two opposite corners. "line" through all its points, not closed and without color. "board", a surface of squares in two colors, with its four corners in order around it, "rows", "columns" and "color2"; it comes out in true perspective.',
  'Points run from [0,0] at the top left to [width,height] at the bottom right, in equal units both ways, so a circle is as wide as it is high. Use most of the canvas, and leave a margin of a twentieth.',
  'Something in 3D is made of its visible faces. Faces that touch share the same corner points. The far side is narrower and higher up. A flat box seen from the front and above on a canvas of 1000 by 500: top face [[250,100],[750,100],[950,350],[50,350]], front face [[50,350],[950,350],[950,410],[50,410]]. A pattern lies on the top face and gets its corners.',
  'Make it look good: right proportions, the details that make it easy to recognize, and fitting colors. At most 40 shapes.',
].join('\n');

export type DrawingCanvas = { left: number; top: number; width: number; height: number };
const CANVAS_UNITS = 1000;
/** The canvas in the units of the plan. */
export const canvasUnits = ({ width, height }: DrawingCanvas) => ({ width: CANVAS_UNITS, height: Math.round((CANVAS_UNITS * height) / width) });

type Pixels = { data: ArrayLike<number>; width: number; height: number };
/** How much a color may differ and still be the same one. Pictures of windows have none that are nearly the same by chance. */
const SAME_COLOR = 12;

/** The empty rectangle around a point: how far its color goes to each side. A model cannot tell this to the pixel. */
export function emptyArea({ data, width, height }: Pixels, x: number, y: number): DrawingCanvas {
  const at = (px: number, py: number) => 4 * (py * width + px);
  const [cx, cy] = [Math.min(width - 1, Math.max(0, Math.round(x))), Math.min(height - 1, Math.max(0, Math.round(y)))];
  const start = at(cx, cy);
  const same = (px: number, py: number) => { const i = at(px, py); return [0, 1, 2].every((k) => Math.abs(data[i + k] - data[start + k]) <= SAME_COLOR); };
  let [left, right, top, bottom] = [cx, cx, cy, cy];
  while (left > 0 && same(left - 1, cy)) left--;
  while (right < width - 1 && same(right + 1, cy)) right++;
  // Beside the point as well, because the canvas can be narrower somewhere, as next to a round corner.
  const columns = [0.1, 0.3, 0.5, 0.7, 0.9].map((part) => Math.round(left + (right - left) * part));
  while (top > 0 && columns.every((px) => same(px, top - 1))) top--;
  while (bottom < height - 1 && columns.every((px) => same(px, bottom + 1))) bottom++;
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

const MAX_SHAPES = 80;
const NONE = 0;
type Control = { id: string; name: string };
/** A shape as it lies on the canvas: its lines, and the areas it covers with a color. */
type Layer = { lines: DrawStroke[]; line: string; areas: { corners: DrawPoint[]; color: string }[]; covers: DrawPoint[][] };

/** Even-odd rule, for one height: where the shape begins and ends from left to right. */
function crossings(corners: readonly DrawPoint[], y: number): number[] {
  const found: number[] = [];
  corners.forEach(([x1, y1], i) => {
    const [x2, y2] = corners[(i + 1) % corners.length];
    if ((y1 <= y) !== (y2 <= y)) found.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
  });
  return found.sort((a, b) => a - b);
}
/** Whether a point lies inside a shape and not on its edge. */
function isInside(corners: readonly DrawPoint[], [x, y]: DrawPoint, edge = 1.5): boolean {
  if (crossings(corners, y + 0.01).filter((at) => at < x).length % 2 === 0) return false;
  return corners.every(([x1, y1], i) => {
    const [x2, y2] = corners[(i + 1) % corners.length];
    const length = (x2 - x1) ** 2 + (y2 - y1) ** 2;
    const along = length ? Math.min(1, Math.max(0, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / length)) : 0;
    return Math.hypot(x - x1 - along * (x2 - x1), y - y1 - along * (y2 - y1)) > edge;
  });
}
/** The points of a line, two pixels apart, with its corners. */
function samples(line: DrawStroke): { at: DrawPoint; corner: boolean }[] {
  return line.flatMap(([x, y], i) => {
    if (i === line.length - 1) return [{ at: [x, y] as DrawPoint, corner: true }];
    const [x2, y2] = line[i + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x, y2 - y) / 2));
    return Array.from({ length: steps }, (_, step) => ({ at: [x + ((x2 - x) * step) / steps, y + ((y2 - y) * step) / steps] as DrawPoint, corner: step === 0 }));
  });
}
/** The parts of a line that nothing covers. */
function visibleParts(line: DrawStroke, over: readonly DrawPoint[][]): DrawStroke[] {
  const parts: DrawStroke[] = [];
  let part: { at: DrawPoint; corner: boolean }[] = [];
  const end = () => {
    if (part.length > 1) parts.push(part.filter(({ corner }, i) => corner || i === 0 || i === part.length - 1).map(({ at }) => at));
    part = [];
  };
  for (const one of samples(line)) { if (over.some((corners) => isInside(corners, one.at))) end(); else part.push(one); }
  end();
  return parts;
}

function layerOf(shape: Record<string, unknown>, place: (point: DrawPoint) => DrawPoint, control: (id: unknown) => string | undefined, black: string): Layer | undefined {
  const line = control(shape.line) ?? black;
  const color = control(shape.color);
  if (shape.type === 'board') {
    const lines = shapeStrokes({ ...shape, type: 'grid' });
    const corners = drawPoints(shape.points);
    const at = corners && onSurface(corners);
    if (!lines || !at) return undefined;
    const [rows, columns] = [Math.round(shape.rows as number), Math.round(shape.columns as number)];
    const second = control(shape.color2);
    const areas = Array.from({ length: rows * columns }, (_, i) => {
      const [row, column] = [Math.floor(i / columns), i % columns];
      const cell = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => place(at((column + u) / columns, (row + v) / rows)));
      return { corners: cell, color: (row + column) % 2 ? second : color };
    }).filter((area): area is { corners: DrawPoint[]; color: string } => area.color !== undefined);
    return { lines: lines.map((stroke) => stroke.map(place)), line, areas, covers: [corners.map(place)] };
  }
  const strokes = shape.type === 'line' || shape.type === 'polygon' || shape.type === 'rectangle' || shape.type === 'ellipse' ? shapeStrokes(shape) : undefined;
  if (!strokes) return undefined;
  const lines = strokes.map((stroke) => stroke.map(place));
  const corners = lines[0].slice(0, -1);
  return shape.type === 'line' || !color ? { lines, line, areas: [], covers: [] } : { lines, line, areas: [{ corners, color }], covers: [corners] };
}

const areaOf = (corners: readonly DrawPoint[]) => Math.abs(corners.reduce((sum, [x, y], i) => { const [x2, y2] = corners[(i + 1) % corners.length]; return sum + x * y2 - x2 * y; }, 0)) / 2;

/**
 * Nobody draws what cannot be seen, so a shape that a later one hides completely was only put in the wrong order, such as the
 * squares of a board before its plain top. It goes on top of that one.
 */
function inOrder(layers: readonly Layer[]): Layer[] {
  const order = [...layers];
  for (const layer of layers) {
    // The middle of each area, and points just inside its corners.
    const points = layer.areas.flatMap(({ corners }) => {
      const middle: DrawPoint = [corners.reduce((sum, [x]) => sum + x, 0) / corners.length, corners.reduce((sum, [, y]) => sum + y, 0) / corners.length];
      return [middle, ...corners.map(([x, y]): DrawPoint => [x + (middle[0] - x) * 0.1, y + (middle[1] - y) * 0.1])];
    });
    if (!points.length) continue;
    // Of two that are the same size, the one with a pattern belongs on top.
    const hides = (other: Layer) => other.covers.some((corners) => points.every((point) => isInside(corners, point, 0)))
      && (other.areas.length < layer.areas.length || areaOf(other.covers[0]) > 1.02 * areaOf(layer.covers[0]));
    const over = layers.slice(layers.indexOf(layer) + 1).filter(hides).map((other) => order.indexOf(other));
    if (!over.length) continue;
    const at = order.indexOf(layer);
    if (Math.max(...over) < at) continue;
    order.splice(at, 1);
    order.splice(Math.max(...over), 0, layer);
  }
  return order;
}

/** Where to click with the fill tool, by color: the point of each closed area that is furthest from its edges. */
function fillPoints(layers: readonly Layer[], lines: readonly DrawStroke[], { left, top, width, height }: DrawingCanvas): Map<string, DrawPoint[]> {
  const [w, h] = [Math.floor(width), Math.floor(height)];
  const colors: string[] = [''];
  const color = new Uint8Array(w * h);
  for (const { areas } of layers) {
    for (const area of areas) {
      let index = colors.indexOf(area.color);
      if (index < 0) index = colors.push(area.color) - 1;
      const corners = area.corners.map(([x, y]): DrawPoint => [x - left, y - top]);
      const ys = corners.map(([, y]) => y);
      for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(h - 1, Math.max(...ys)); y++) {
        const at = crossings(corners, y + 0.01);
        for (let i = 0; i + 1 < at.length; i += 2) color.fill(index, y * w + Math.max(0, Math.ceil(at[i])), y * w + Math.min(w, Math.floor(at[i + 1]) + 1));
      }
    }
  }
  // How far each pixel is from the nearest line or edge, at most: two passes over the picture.
  const room = new Uint16Array(w * h).fill(60_000);
  for (const line of lines) {
    for (const { at: [x, y] } of samples(line)) {
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1], [-1, 0], [0, -1]]) {
        const [px, py] = [Math.round(x - left) + dx, Math.round(y - top) + dy];
        if (px >= 0 && py >= 0 && px < w && py < h) room[py * w + px] = 0;
      }
    }
  }
  const near = (i: number, x: number, y: number, step: number) => Math.min(x + step < 0 || x + step >= w ? 0 : room[i + step], y + step < 0 || y + step >= h ? 0 : room[i + step * w]) + 1;
  for (let i = 0; i < w * h; i++) room[i] = Math.min(room[i], near(i, i % w, Math.floor(i / w), -1));
  for (let i = w * h - 1; i >= 0; i--) room[i] = Math.min(room[i], near(i, i % w, Math.floor(i / w), 1));
  // Every closed area once.
  const seen = new Uint8Array(w * h);
  const found = new Map<string, DrawPoint[]>();
  const queue = new Int32Array(w * h);
  for (let from = 0; from < w * h; from++) {
    if (seen[from] || !room[from]) continue;
    let [size, best] = [1, from];
    queue[0] = from;
    seen[from] = 1;
    for (let read = 0; read < size; read++) {
      const i = queue[read];
      if (room[i] > room[best]) best = i;
      const x = i % w;
      for (const next of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (next >= 0 && next < w * h && !seen[next] && room[next]) { seen[next] = 1; queue[size++] = next; }
    }
    // A sliver between two lines is too narrow to hit.
    if (color[best] === NONE || room[best] < 3) continue;
    const name = colors[color[best]];
    found.set(name, [...(found.get(name) ?? []), [left + (best % w), top + Math.floor(best / w)]]);
  }
  return found;
}

/** One step takes up to 300 lines with 2,500 points, see `parseAgentAction`. */
function inSteps(strokes: readonly DrawStroke[]): DrawStroke[][] {
  const steps: DrawStroke[][] = [];
  let points = Infinity;
  for (const stroke of strokes) {
    if (points + stroke.length > 2_000 || steps[steps.length - 1].length >= 250) { steps.push([]); points = 0; }
    steps[steps.length - 1].push(stroke);
    points += stroke.length;
  }
  return steps;
}

/** The plan as actions, in pixels of the screenshot: the outlines first, then color by color. Undefined when it makes no sense. */
export function drawingActions(plan: string, canvas: DrawingCanvas, controls: readonly Control[]): Record<string, unknown>[] | undefined {
  let read: Record<string, unknown>;
  try { read = JSON.parse(plan.slice(plan.indexOf('{'), plan.lastIndexOf('}') + 1)) as Record<string, unknown>; } catch { return undefined; }
  if (!read || !Array.isArray(read.shapes) || !read.shapes.length || read.shapes.length > MAX_SHAPES) return undefined;
  const control = (id: unknown) => (typeof id === 'string' ? controls.find((one) => one.id === id) ?? controls.find((one) => one.name.toLowerCase() === id.toLowerCase()) : undefined)?.id;
  const pencil = control(read.pencil);
  const fill = control(read.fill);
  const black = (read.shapes as (Record<string, unknown> | null)[]).map((shape) => control(shape?.line)).find((id) => id !== undefined);
  if (!pencil || !black) return undefined;
  const scale = canvas.width / CANVAS_UNITS;
  // A point on the very edge would land on the frame around the canvas.
  const place = ([x, y]: DrawPoint): DrawPoint => [
    Math.round(canvas.left + Math.min(canvas.width - 4, Math.max(3, x * scale))), Math.round(canvas.top + Math.min(canvas.height - 4, Math.max(3, y * scale)))];
  // One odd shape is left out: what is missing shows afterwards.
  const layers = inOrder((read.shapes as unknown[]).flatMap((shape) => (shape && typeof shape === 'object' ? layerOf(shape as Record<string, unknown>, place, control, black) ?? [] : [])));
  const byLine = new Map<string, DrawStroke[]>();
  layers.forEach(({ lines, line }, i) => {
    const over = layers.slice(i + 1).flatMap(({ covers }) => covers);
    const visible = lines.flatMap((stroke) => visibleParts(stroke, over)).map((stroke) => stroke.map(([x, y]): DrawPoint => [Math.round(x), Math.round(y)]));
    if (visible.length) byLine.set(line, [...(byLine.get(line) ?? []), ...visible]);
  });
  if (!byLine.size) return undefined;
  const pick = (id: string) => ({ action: 'click', element: id, english: controls.find((one) => one.id === id)!.name, effect: `Choose ${controls.find((one) => one.id === id)!.name} for the drawing`, risky: false });
  // What it shows stays out of the words: "remove the tree" would read like a step that deletes something.
  const draw = (strokes: DrawStroke[], part: string) => ({ action: 'draw', strokes, english: 'Canvas', effect: `Draw the picture: ${part}`, risky: false });
  const actions: Record<string, unknown>[] = [pick(pencil)];
  for (const [color, strokes] of byLine) actions.push(pick(color), ...inSteps(strokes).map((some) => draw(some, 'the lines')));
  const points = fill ? fillPoints(layers, [...byLine.values()].flat(), canvas) : new Map<string, DrawPoint[]>();
  if (fill && points.size) {
    actions.push(pick(fill));
    for (const [color, at] of points) actions.push(pick(color), ...inSteps(at.map((point) => [point])).map((some) => draw(some, 'the colors')));
  }
  return actions;
}
