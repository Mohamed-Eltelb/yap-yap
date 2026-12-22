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

/** A little longer at both ends, so that no color gets through where it meets the edge. */
function reaching([[x1, y1], [x2, y2]]: DrawPoint[]): DrawPoint[] {
  const by = 0.7 / (Math.hypot(x2 - x1, y2 - y1) || 1);
  return [[x1 + (x1 - x2) * by, y1 + (y1 - y2) * by], [x2 + (x2 - x1) * by, y2 + (y2 - y1) * by]];
}

// --- Planning a whole picture -------------------------------------------------------------------------------------------

/**
 * For the text model, which plans far better than one that sees. It says which colored shapes lie over each other. Which
 * lines are hidden, and where to click to fill an area so that no color runs out, is worked out here.
 */
export const DRAWING_PROMPT = [
  'You design a picture that Yap Yap then draws in a paint app. The input is JSON: draw (what to draw), asked (the words of the user, who can also have asked for other things than the picture), canvas (its width and height), and controls (what can be pressed in the app).',
  'Reply with one JSON object and nothing else: {"pencil":"id","fill":"id","outline":"id","shapes":[{"type":"polygon","points":[[0,0],[10,0],[10,10]],"color":"id"}]}',
  'With before and change in the input, before is your last design of the picture. Do what change says, and all that asked wants in the picture, and keep everything else exactly as it was. Reply with the whole new design.',
  'With problem in the input, that is what was wrong with your last reply. Put it right.',
  'pencil: the id of the tool that draws a thin line wherever the mouse goes: the pencil, or else a thin brush. Never a tool for one kind of shape, such as a line, a curve or a polygon. fill: the id of the paint bucket, which fills an area with one click, null when there is none. It is not the setting that gives new shapes a filling.',
  'shapes: from back to front. A later shape covers what is behind it, as with paper cut-outs. So draw every thing whole, and put what is in front after it. color: the id of its color, null when it only has an outline. outline, next to pencil: the id of the color that all lines are drawn in, usually black, never white, and never a tool. A shape whose lines have another color gets an outline of its own.',
  'Types: "polygon" with its corners in order. "rectangle" and "ellipse" with two opposite corners. "line" through all its points, not closed and without color. "board", a surface of squares in two colors, with its four corners in order around it, "rows", "columns" and "color2"; it comes out in true perspective. In 3D its far edge is higher up and clearly shorter than its near edge, or it stands on one corner; never a rectangle. A board that is a solid thing, as every chess board in 3D, also gets "depth", its thickness, usually 40, and "side", the id of the color of its sides. The sides that can be seen are worked out from that, so never add shapes for them.',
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
  const line = control(shape.outline ?? shape.line) ?? black;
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
    // The lines inside it run a little over its edge.
    const inner = (i: number) => (i <= rows ? i > 0 && i < rows : i > rows + 1 && i < rows + 1 + columns);
    return { lines: lines.map((stroke, i) => (inner(i) ? reaching(stroke.map(place)) : stroke.map(place))), line, areas, covers: [corners.map(place)] };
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
function fillPoints(layers: readonly Layer[], lines: readonly DrawStroke[], { left, top, width, height }: DrawingCanvas, narrow = 3, tooNarrow?: (color: string, at: DrawPoint, size: number) => void): Map<string, DrawPoint[]> {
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
    if (color[best] === NONE) continue;
    const name = colors[color[best]];
    const at: DrawPoint = [left + (best % w), top + Math.floor(best / w)];
    if (room[best] < narrow) tooNarrow?.(name, at, size);
    else found.set(name, [...(found.get(name) ?? []), at]);
  }
  return found;
}

/** Red, green and blue. */
export type PixelColor = readonly [number, number, number];
const MISSED_LINES = 0.04;
/** Colors of a screenshot that was made smaller are never quite the same. */
const OTHER_COLOR = 40;
/** Pixels that may keep an old color, because they lie between lines where nothing can be clicked. */
const MAX_LEFT_OVER = 40;
/**
 * What is wrong with a picture that was just drawn: nothing (undefined), everything, or colors that are only missing (`marks`). An app that is busy misses a corner of a line now and then, and through that gap a
 * color runs out over the canvas. `blank`: the color of the canvas before anything was on it.
 */
export function drawingFault(pixels: Pixels, plan: string, canvas: DrawingCanvas, controls: readonly Control[], blank: PixelColor): 'all' | DrawingMark[] | undefined {
  const laid = laidOut(plan, canvas, controls);
  if (!laid) return undefined;
  const { data, width, height } = pixels;
  const at = ([x, y]: DrawPoint): PixelColor => { const i = 4 * (Math.min(height - 1, Math.max(0, Math.round(y))) * width + Math.min(width - 1, Math.max(0, Math.round(x)))); return [data[i], data[i + 1], data[i + 2]]; };
  const differs = (one: PixelColor, other: PixelColor) => one.some((value, i) => Math.abs(value - other[i]) > OTHER_COLOR);
  // Every area of one color has that color, and no area of another one has it.
  const shown: PixelColor[] = [];
  const missed: DrawingMark[] = [];
  for (const [name, places] of laid.points) {
    const seen = places.map(at);
    const first = seen.find((color) => differs(color, blank)) ?? seen[0];
    if (seen.some((color) => differs(color, first) && differs(color, blank)) || shown.some((color) => !differs(color, first))) return 'all';
    missed.push(...places.filter((_, i) => differs(seen[i], first)).map((point): DrawingMark => ({ tool: 'fill', color: nameOf(controls, name), stroke: [point] })));
    shown.push(first);
  }
  const along = [...laid.byLine.values()].flat().flatMap((line) => samples(line).filter((_, i) => i % 3 === 0).map(({ at: point }) => point));
  const around = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
  // The picture of a window can lie some pixels beside the window itself.
  const lost = (right: number, down: number) => along.filter(([x, y]) => around.every(([dx, dy]) => !differs(at([x + right + dx, y + down + dy]), blank))).length;
  const beside = [0, -2, 2, -4, 4];
  if (!beside.some((down) => beside.some((right) => lost(right, down) <= along.length * MISSED_LINES))) return 'all';
  // What nothing covers is still blank.
  const covers = laid.layers.flatMap((layer) => [...layer.covers, ...layer.areas.map(({ corners }) => corners)]);
  const near = (x: number, y: number) => along.some(([lx, ly]) => Math.abs(lx - x) < 8 && Math.abs(ly - y) < 8);
  for (let row = 1; row < 12; row++) {
    for (let column = 1; column < 12; column++) {
      const [x, y] = [canvas.left + (canvas.width * column) / 12, canvas.top + (canvas.height * row) / 12];
      if (!covers.some((corners) => isInside(corners, [x, y], 0)) && !near(x, y) && closedIn(laid.layers, [x, y]) === false && differs(at([x, y]), blank)) return 'all';
    }
  }
  return missed.length ? missed : undefined;
}
/** Whether a place lies within an outline without a color of its own, where a color may get in from another shape. */
const closedIn = (layers: readonly Layer[], point: DrawPoint) => layers.some(({ lines }) => lines.some((line) => line.length > 3 && isInside(line, point, 0)));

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

/**
 * What can be pressed for a picture. Paint also has "Color 1: Black" next to "Black": that shows the color in use, is called
 * otherwise as soon as another one is chosen, and pressing it chooses no color.
 */
export function drawingControls<T extends Control>(controls: readonly T[]): T[] {
  const names = new Set(controls.map(({ name }) => name));
  return controls.filter(({ name }) => { const end = name.lastIndexOf(':'); return end < 0 || !names.has(name.slice(end + 1).trim()); });
}

/** Pushes and shrinks a picture that does not fit on the canvas as a whole. Point by point, its lines would bend. */
function fitted(points: readonly DrawPoint[], width: number, height: number): (point: DrawPoint) => DrawPoint {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  if (!points.length || (left >= 0 && top >= 0 && right <= width && bottom <= height)) return (point) => point;
  const margin = width / 20;
  const scale = Math.min(1, (width - 2 * margin) / (right - left || 1), (height - 2 * margin) / (bottom - top || 1));
  const [dx, dy] = [(width - scale * (right - left)) / 2, (height - scale * (bottom - top)) / 2];
  return ([x, y]) => [dx + scale * (x - left), dy + scale * (y - top)];
}

const PLAN_CONTROLS = ['pencil', 'fill', 'color', 'color2', 'side', 'line', 'outline'];
/** The same plan with every control under its name in place of its id, or the other way round. An id is only good for one look. */
export function planWith(plan: string, controls: readonly Control[], as: 'id' | 'name'): string {
  const [from, to] = as === 'id' ? (['name', 'id'] as const) : (['id', 'name'] as const);
  try {
    return JSON.stringify(JSON.parse(plan.slice(plan.indexOf('{'), plan.lastIndexOf('}') + 1)), (key, value: unknown) =>
      (PLAN_CONTROLS.includes(key) && typeof value === 'string' ? controls.find((one) => one[from] === value)?.[to] ?? value : value));
  } catch { return plan; }
}

/** What the planner should put right, in words for it. Undefined when every tool and color of the plan is there. */
export function planProblem(plan: string, controls: readonly Control[]): string | undefined {
  const unknown = new Set<string>();
  let colored = false;
  let read: Record<string, unknown>;
  try {
    read = JSON.parse(plan.slice(plan.indexOf('{'), plan.lastIndexOf('}') + 1), (key, value: unknown) => {
      if (PLAN_CONTROLS.includes(key) && typeof value === 'string' && !controls.some((one) => one.id === value || one.name.toLowerCase() === value.toLowerCase())) unknown.add(value);
      if (['color', 'color2', 'side'].includes(key) && value) colored = true;
      return value;
    }) as Record<string, unknown>;
  } catch { return 'It was no JSON object.'; }
  if (unknown.size) return `Not among the ids in controls: ${[...unknown].slice(0, 10).join(', ')}.`;
  return colored && !read?.fill ? 'Its shapes have colors, but "fill" does not name the paint bucket, so nothing would be colored.' : undefined;
}

/** A board that is a solid thing, with the sides that can be seen from above behind it: those under the edges that face down. */
function withSides(shape: unknown): unknown[] {
  const { type, points, depth: thick, side, line, outline = line } = (shape ?? {}) as Record<string, unknown>;
  const depth = number(thick) ? thick : 0;
  const corners = type === 'board' && depth > 0 ? drawPoints(points) : undefined;
  if (corners?.length !== 4 || side === undefined || side === null) return [shape];
  const middle = corners.reduce((sum, [, y]) => sum + y, 0) / 4;
  const across = corners.reduce((sum, [x]) => sum + x, 0) / 4;
  const sides = corners.flatMap(([x1, y1], i) => {
    const [x2, y2] = corners[(i + 1) % 4];
    if (Math.abs(x2 - x1) < 1) return [];
    // Seen from the middle of the board, the edge is further down.
    const edge = y1 + ((across - x1) * (y2 - y1)) / (x2 - x1);
    return edge > middle ? [{ type: 'polygon', points: [[x1, y1], [x2, y2], [x2, y2 + depth], [x1, y1 + depth]], color: side, outline }] : [];
  });
  return [...sides, shape];
}

/** The plan in pixels of the screenshot: every line, and where to click for every color. Undefined when it makes no sense. */
function laidOut(plan: string, canvas: DrawingCanvas, controls: readonly Control[]) {
  let read: Record<string, unknown>;
  try { read = JSON.parse(plan.slice(plan.indexOf('{'), plan.lastIndexOf('}') + 1)) as Record<string, unknown>; } catch { return undefined; }
  if (!read || !Array.isArray(read.shapes) || !read.shapes.length || read.shapes.length > MAX_SHAPES) return undefined;
  const control = (id: unknown) => (typeof id === 'string' ? controls.find((one) => one.id === id) ?? controls.find((one) => one.name.toLowerCase() === id.toLowerCase()) : undefined)?.id;
  const pencil = control(read.pencil);
  const fill = control(read.fill);
  const black = (read.shapes as (Record<string, unknown> | null)[]).map((shape) => control(shape?.outline ?? shape?.line)).find((id) => id !== undefined);
  const outline = control(read.outline ?? read.line) ?? black;
  if (!pencil || !outline) return undefined;
  // Some plans say corners where they mean points.
  const given = (read.shapes as unknown[]).map((shape) => (shape && typeof shape === 'object' && 'corners' in shape && !('points' in shape) ? { ...shape, points: shape.corners } : shape));
  const shapes = given.flatMap(withSides);
  const scale = canvas.width / CANVAS_UNITS;
  const fit = fitted(shapes.flatMap((shape) => drawPoints((shape as { points?: unknown } | null)?.points) ?? []), CANVAS_UNITS, canvas.height / scale);
  // A point on the very edge would land on the frame around the canvas.
  const place = (point: DrawPoint): DrawPoint => {
    const [x, y] = fit(point);
    return [Math.round(canvas.left + Math.min(canvas.width - 4, Math.max(3, x * scale))), Math.round(canvas.top + Math.min(canvas.height - 4, Math.max(3, y * scale)))];
  };
  // One odd shape is left out: what is missing shows afterwards.
  const layers = inOrder(shapes.flatMap((shape) => (shape && typeof shape === 'object' ? layerOf(shape as Record<string, unknown>, place, control, outline) ?? [] : [])));
  const byLine = new Map<string, DrawStroke[]>();
  layers.forEach(({ lines, line }, i) => {
    const over = layers.slice(i + 1).flatMap(({ covers }) => covers);
    const visible = lines.flatMap((stroke) => visibleParts(stroke, over)).map((stroke) => stroke.map(([x, y]): DrawPoint => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]));
    if (visible.length) byLine.set(line, [...(byLine.get(line) ?? []), ...visible]);
  });
  if (!byLine.size) return undefined;
  return { pencil, fill, layers, byLine, points: fill ? fillPoints(layers, [...byLine.values()].flat(), canvas) : new Map<string, DrawPoint[]>() };
}

/** One line or one click with the fill tool, in the order it was made. Controls by name, because their ids change at every look. */
export type DrawingMark = { tool: 'line' | 'fill'; color: string; stroke: DrawStroke };
type Laid = NonNullable<ReturnType<typeof laidOut>>;
const nameOf = (controls: readonly Control[], id: string) => controls.find((one) => one.id === id)?.name ?? id;
/** The outlines first, then color by color. */
const marksOf = ({ byLine, points }: Laid, controls: readonly Control[]): DrawingMark[] => [
  ...[...byLine].flatMap(([color, strokes]) => strokes.map((stroke): DrawingMark => ({ tool: 'line', color: nameOf(controls, color), stroke }))),
  ...[...points].flatMap(([color, at]) => at.map((point): DrawingMark => ({ tool: 'fill', color: nameOf(controls, color), stroke: [point] }))),
];
/** Everything that the plan draws. Undefined when it makes no sense. */
export function drawingMarks(plan: string, canvas: DrawingCanvas, controls: readonly Control[]): DrawingMark[] | undefined {
  const laid = laidOut(plan, canvas, controls);
  return laid && marksOf(laid, controls);
}

/** The marks as actions, with the tools that the plan names. */
export function drawingSteps(marks: readonly DrawingMark[], plan: string, controls: readonly Control[]): Record<string, unknown>[] | undefined {
  const laid = laidOut(plan, { left: 0, top: 0, width: CANVAS_UNITS, height: CANVAS_UNITS }, controls);
  if (!laid) return undefined;
  const pick = (id: string) => ({ action: 'click', element: id, english: nameOf(controls, id), effect: `Choose ${nameOf(controls, id)} for the drawing`, risky: false });
  // What it shows stays out of the words: "remove the tree" would read like a step that deletes something.
  const draw = (strokes: DrawStroke[], part: string) => ({ action: 'draw', strokes, english: 'Canvas', effect: `Draw the picture: ${part}`, risky: false });
  const actions: Record<string, unknown>[] = [];
  for (const tool of ['line', 'fill'] as const) {
    const some = marks.filter((mark) => mark.tool === tool);
    const use = tool === 'line' ? laid.pencil : laid.fill;
    if (!some.length || !use) continue;
    actions.push(pick(use));
    for (const color of new Set(some.map((mark) => mark.color))) {
      const id = controls.find((one) => one.name === color)?.id;
      if (!id) return undefined;
      actions.push(pick(id), ...inSteps(some.filter((mark) => mark.color === color).map(({ stroke }) => stroke)).map((strokes) => draw(strokes, tool === 'line' ? 'the lines' : 'the colors')));
    }
  }
  return actions;
}

/** The whole plan as actions. Undefined when it makes no sense. */
export function drawingActions(plan: string, canvas: DrawingCanvas, controls: readonly Control[]): Record<string, unknown>[] | undefined {
  const marks = drawingMarks(plan, canvas, controls);
  return marks && drawingSteps(marks, plan, controls);
}

/**
 * The shortest way from one picture to the next: what is new is drawn over it, and an area gets its new color, without
 * touching the rest. Only when a line has to go, as many of the last marks as needed are taken back (`back`), and what they
 * held is drawn again. `made`: every mark on the canvas in the order it was made. Undefined when a plan makes no sense.
 */
export function drawingChange(made: readonly DrawingMark[], before: string, after: string, canvas: DrawingCanvas, controls: readonly Control[]): { back: number; marks: DrawingMark[] } | undefined {
  const [old, next] = [laidOut(before, canvas, controls), laidOut(after, canvas, controls)];
  if (!next) return undefined;
  const wanted = marksOf(next, controls);
  const key = ({ tool, color, stroke }: DrawingMark) => `${tool} ${color} ${JSON.stringify(stroke)}`;
  // From the end: every line that stays, and after all of them the colors that stay.
  const missing = new Map(wanted.map((mark) => [key(mark), mark]));
  let kept = 0;
  while (kept < made.length && missing.has(key(made[kept])) && (made[kept].tool === 'line' || ![...missing.values()].some(({ tool }) => tool === 'line'))) missing.delete(key(made[kept++]));
  const back = { back: made.length - kept, marks: [...missing.values()] };
  if (!old || !back.marks.length) return back;
  // In place. A line that is no longer seen is painted over in the color of the area that is there now.
  const spot = ([x, y]: DrawPoint) => `${Math.round(x)} ${Math.round(y)}`;
  const spots = (laid: Laid) => new Map([...laid.byLine].flatMap(([color, strokes]) => strokes.flatMap((stroke) => samples(stroke).map(({ at }): [string, string] => [spot(at), color]))));
  const [drawn, stay] = [spots(old), spots(next)];
  const around = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => [dx, dy]));
  const on = (map: ReadonlyMap<string, string>, [x, y]: DrawPoint) => around.some(([dx, dy]) => map.has(spot([x + dx, y + dy])));
  const marks: DrawingMark[] = [];
  for (const stroke of [...old.byLine.values()].flat()) {
    let part: DrawPoint[] = [];
    let color = '';
    // A little wider than the line, because the same slanted line takes other pixels when it begins elsewhere.
    const end = () => {
      if (part.length > 1) {
        const [[x1, y1], [x2, y2]] = [part[0], part.at(-1)!];
        const long = Math.hypot(x2 - x1, y2 - y1) || 1;
        for (const by of [0, 0.7, -0.7]) marks.push({ tool: 'line', color: nameOf(controls, color), stroke: part.map(([x, y]): DrawPoint => [x + (by * (y1 - y2)) / long, y + (by * (x2 - x1)) / long]) });
      }
      part = [];
    };
    for (const { at } of samples(stroke)) {
      if (on(stay, at)) { end(); continue; }
      const now = colorAt(next.layers, at);
      if (!now) return back;
      if (now !== color) { const last = part.at(-1); end(); if (last) part.push(last); color = now; }
      // Along a straight line its two ends are enough.
      const [a, b] = part.slice(-2);
      if (b && Math.abs((b[0] - a[0]) * (at[1] - a[1]) - (b[1] - a[1]) * (at[0] - a[0])) < 0.3 * Math.hypot(at[0] - a[0], at[1] - a[1])) part.pop();
      part.push(at);
    }
    end();
  }
  marks.push(...wanted.filter(({ tool, color, stroke }) => tool === 'line' && samples(stroke).some(({ at }) => { const there = drawn.get(spot(at)); return there === undefined ? !on(drawn, at) : nameOf(controls, there) !== color; })));
  // A color cannot be taken out of an area without knowing what was under it.
  if ([...old.points.values()].flat().some((point) => !colorAt(next.layers, point) && !on(stay, point))) return back;
  // The lines that were there still divide an area until every part of it has its color.
  let left = 0;
  const parts = fillPoints(next.layers, [...old.byLine.values(), ...next.byLine.values()].flat(), canvas, 2, (color, at, size) => { if (colorAt(old.layers, at) !== color) left += size; });
  if (left > MAX_LEFT_OVER) return back;
  for (const [color, points] of parts) for (const point of points) if (colorAt(old.layers, point) !== color) marks.push({ tool: 'fill', color: nameOf(controls, color), stroke: [point] });
  return back.back && marks.length <= back.marks.length ? { back: 0, marks } : back;
}
/** The color of the area on top at a point, by its id. */
const colorAt = (layers: readonly Layer[], point: DrawPoint) => layers.flatMap(({ areas }) => areas).filter(({ corners }) => isInside(corners, point, 0)).at(-1)?.color ?? '';
