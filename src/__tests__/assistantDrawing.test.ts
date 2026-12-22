import { describe, expect, it } from 'vitest';
import { canvasUnits, drawingActions, drawingChange, drawingControls, drawingFault, drawingMarks, drawPoints, emptyArea, onSurface, planProblem, planWith, shapeStrokes, type DrawingMark, type DrawPoint } from '../services/providers/assistantDrawing';
import { assistantToolReply } from '../services/providers/assistantTools';
import { agentActionVerdict, parseAgentAction, type AgentObservation } from '../../electron/desktopAssistantAgentActions';

const square: DrawPoint[] = [[0, 0], [80, 0], [80, 80], [0, 80]];
const far: DrawPoint[] = [[30, 0], [70, 0], [100, 60], [0, 60]];

describe('shapes', () => {
  it('reads points in the forms models use', () => {
    for (const points of [[[1, 2], [3, 4]], [1, 2, 3, 4], [{ x: 1, y: 2 }, { x: 3, y: 4 }]]) expect(drawPoints(points)).toEqual([[1, 2], [3, 4]]);
    for (const points of [undefined, [], [1, 2, 3], [[1]], [['1', 2]], [[1, NaN]]]) expect(drawPoints(points)).toBeUndefined();
  });

  it('draws a board of 8 by 8 with 18 lines and colors 32 of its cells', () => {
    const lines = shapeStrokes({ type: 'grid', points: square, rows: 8, columns: 8 })!;
    expect(lines).toHaveLength(18);
    expect(lines[1]).toEqual([[0, 10], [80, 10]]);
    const cells = shapeStrokes({ type: 'every_second_cell', points: square, rows: 8, columns: 8 })!;
    expect(cells).toHaveLength(32);
    expect(cells.slice(0, 5)).toEqual([[[15, 5]], [[35, 5]], [[55, 5]], [[75, 5]], [[5, 15]]]);
  });

  it('makes the cells that are further away smaller', () => {
    const at = onSurface(far)!;
    [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => at(u, v).forEach((n, k) => expect(n).toBeCloseTo(far[i][k])));
    expect(at(0.5, 0.5)[1]).toBeLessThan(30);
    expect(at(0.5, 0.5)[0]).toBeCloseTo(50);
  });

  it('closes a polygon, and takes two opposite corners in any order', () => {
    expect(shapeStrokes({ type: 'polygon', points: [[0, 0], [1, 0], [0, 1]] })).toEqual([[[0, 0], [1, 0], [0, 1], [0, 0]]]);
    expect(shapeStrokes({ type: 'rectangle', points: [[9, 8], [1, 2]] })).toEqual([[[1, 2], [9, 2], [9, 8], [1, 8], [1, 2]]]);
    expect(shapeStrokes({ type: 'ellipse', points: [[0, 0], [20, 10]] })![0][0]).toEqual([20, 5]);
  });

  it.each([null, {}, { type: 'star', points: square }, { type: 'line', points: [[1, 1]] }, { type: 'grid', points: square }, { type: 'grid', points: square, rows: 0, columns: 8 }, { type: 'grid', points: square, rows: 9999, columns: 8 },
    { type: 'grid', points: [[0, 0], [1, 1], [2, 2], [3, 3]], rows: 2, columns: 2 }, { type: 'grid', points: [[0, 0], [80, 80], [80, 0], [0, 80]], rows: 2, columns: 2 }])('makes nothing of %j', (shape) => {
    expect(shapeStrokes(shape)).toBeUndefined();
  });
});

describe('a whole picture', () => {
  const canvas = { left: 100, top: 200, width: 1000, height: 500 };
  const controls = ['Pencil', 'Fill', 'Black', 'Red', 'Blue', 'White'].map((name, i) => ({ id: `e${i + 1}`, name }));
  const plan = (shapes: unknown, more = {}) => drawingActions('Here: ' + JSON.stringify({ pencil: 'e1', fill: 'e2', shapes, ...more }), canvas, controls);
  type Made = { action: string; element?: string; strokes: [number, number][][] };
  const made = (shapes: unknown, more = {}) => (plan(shapes, more) as Made[]).map((step) => step.element ?? step.strokes);

  /** A paint app that is as simple as it gets: lines one pixel wide, and a fill that runs until another color. */
  const painted = (marks: readonly DrawingMark[], [right, down] = [0, 0]) => {
    const [width, height] = [1200, 750];
    const colors: Record<string, number[]> = { Black: [0, 0, 0], Red: [230, 30, 30], Blue: [60, 70, 200], White: [255, 255, 255] };
    const seen = Array<string>(width * height).fill('White');
    const put = (x: number, y: number, color: string) => { seen[Math.round(y) * width + Math.round(x)] = color; };
    for (const { tool, color, stroke } of marks) {
      stroke.slice(1).forEach(([x2, y2], i) => {
        const [x, y] = stroke[i];
        const steps = Math.max(Math.abs(x2 - x), Math.abs(y2 - y), 1);
        for (let step = 0; step <= steps; step++) put(x + ((x2 - x) * step) / steps, y + ((y2 - y) * step) / steps, color);
      });
      if (tool === 'line') continue;
      const from = stroke[0][1] * width + stroke[0][0];
      const old = seen[from];
      const queue = old === color ? [] : [from];
      while (queue.length) {
        const i = queue.pop()!;
        if (seen[i] !== old || i % width < 100 || i % width >= 1100 || i < 200 * width || i >= 700 * width) continue;
        seen[i] = color;
        queue.push(i - 1, i + 1, i - width, i + width);
      }
    }
    const data = new Uint8ClampedArray(width * height * 4);
    seen.forEach((_, i) => { const [x, y] = [(i % width) - right, Math.floor(i / width) - down]; if (x >= 0 && y >= 0 && x < width && y < height) data.set(colors[seen[y * width + x]], i * 4); });
    return { seen, pixels: { data, width, height } };
  };
  const design = (...shapes: object[]) => JSON.stringify({ pencil: 'Pencil', fill: 'Fill', line: 'Black', shapes });
  const board = (side = 'Red') => ({ type: 'board', points: [[300, 100], [700, 100], [800, 350], [200, 350]], rows: 8, columns: 8, color: 'White', color2: 'Blue', depth: 40, side });
  const ball = { type: 'ellipse', points: [[430, 180], [520, 270]], color: 'Red' };

  it.each([['a ball on the board', design(board()), design(board(), ball)], ['the ball away again', design(board(), ball), design(board())], ['another color and a ball', design(board()), design(board('Blue'), ball)]])('paints %s over what is there, and it looks like drawn anew', (_what, before, after) => {
    const made = drawingMarks(before, canvas, controls)!;
    const { back, marks } = drawingChange(made, before, after, canvas, controls)!;
    expect(back).toBe(0);
    expect(marks.length).toBeLessThan(45);
    const [now, anew] = [painted([...made, ...marks]).seen, painted(drawingMarks(after, canvas, controls)!).seen];
    // Of half a million: single pixels next to a line.
    expect(now.filter((color, i) => color !== anew[i]).length).toBeLessThan(90);
  });

  it('tells the planner what is missing in its plan', () => {
    const shape = { type: 'rectangle', points: [[1, 1], [9, 9]], color: 'e4' };
    const problem = (plan: object) => planProblem(JSON.stringify(plan), controls);
    expect(problem({ pencil: 'e1', fill: 'e2', line: 'e3', shapes: [shape] })).toBeUndefined();
    expect(problem({ pencil: 'e1', fill: null, line: 'e3', shapes: [{ ...shape, color: null }] })).toBeUndefined();
    expect(problem({ pencil: 'e1', line: 'e3', shapes: [shape] })).toContain('paint bucket');
    expect(problem({ pencil: 'e1', fill: 'bucket', line: 'e3', shapes: [{ ...shape, color: 'e99' }] })).toContain('bucket, e99');
    expect(planProblem('sorry', controls)).toContain('JSON');
  });

  it('sees whether the picture came out right, also when it lies a little beside its place', () => {
    const plan = design(board());
    const marks = drawingMarks(plan, canvas, controls)!;
    const fault = (some: readonly DrawingMark[], beside?: [number, number]) => drawingFault(painted(some, beside).pixels, plan, canvas, controls, [255, 255, 255]);
    expect(fault(marks)).toBeUndefined();
    expect(fault(marks, [0, -2])).toBeUndefined();
    // One color that was missed is clicked again; a line that is missing lets the colors run out.
    const blue = marks.find(({ color }) => color === 'Blue')!;
    expect(fault(marks.filter((mark) => mark !== blue))).toEqual([blue]);
    expect(fault(marks.map((mark, i) => (i ? mark : { ...mark, stroke: [mark.stroke[0], mark.stroke.at(-1)!] })))).toBe('all');
  });

  describe('changing it', () => {
    const box = (x: number, color: string | null, line = 'Black') => ({ type: 'rectangle', points: [[x, 100], [x + 100, 200]], color, line });
    const change = (before: string, after: string, made = drawingMarks(before, canvas, controls)!) => {
      const { back, marks } = drawingChange(made, before, after, canvas, controls)!;
      return { back, marks: marks.map(({ tool, color }) => `${tool} ${color}`), all: [...made.slice(0, made.length - back), ...marks] };
    };
    const two = design(box(100, 'Red'), box(400, 'Blue'));

    it('gives one area another color, and touches nothing else', () => {
      expect(change(two, design(box(100, 'White'), box(400, 'Blue')))).toMatchObject({ back: 0, marks: ['fill White'] });
      expect(change(two, design(box(100, 'Red', 'Blue'), box(400, 'Blue')))).toMatchObject({ back: 0, marks: ['line Blue'] });
    });

    it('adds something without drawing the rest again', () => {
      expect(change(two, design(box(100, 'Red'), box(400, 'Blue'), box(700, 'Red')))).toMatchObject({ back: 0, marks: ['line Black', 'fill Red'] });
    });

    it('takes back only what came last, and only that', () => {
      const three = design(box(100, 'Red'), box(400, 'Blue'), box(700, 'Red'));
      const { all } = change(two, three);
      expect(change(three, two, all)).toMatchObject({ back: 2, marks: [] });
      // An older one has its color and those after it, and its line, on top of what stays.
      const without = change(two, design(box(100, 'Red')));
      expect(without).toMatchObject({ back: 1 + 1 + 1, marks: ['fill Red'] });
    });

    it('goes back when a color has to go, or a line moves', () => {
      expect(change(two, design(box(100, 'Red'), box(400, null)))).toMatchObject({ back: 1, marks: [] });
      expect(change(two, design(box(150, 'Red'), box(400, 'Blue')))).toMatchObject({ back: 4 });
      expect(change(two, two)).toMatchObject({ back: 0, marks: [] });
    });
  });

  it('draws the lines first, then clicks into each area with its color', () => {
    expect(canvasUnits(canvas)).toEqual({ width: 1000, height: 500 });
    const [pencil, black, lines, fill, red, clicks, ...rest] = made([{ type: 'rectangle', points: [[100, 100], [300, 200]], color: 'e4', line: 'e3' }, { type: 'star', points: [[1, 1]] }]);
    expect([pencil, black, fill, red, rest]).toEqual(['e1', 'e3', 'e2', 'e4', []]);
    expect(lines).toEqual([[[200, 300], [400, 300], [400, 400], [200, 400], [200, 300]]]);
    const [[[x, y]]] = clicks as [number, number][][];
    expect(Math.abs(y - 350)).toBeLessThan(3);
    expect(x).toBeGreaterThan(240);
    expect(x).toBeLessThan(360);
  });

  it('never draws on the edge of the canvas', () => {
    expect(made([{ type: 'line', points: [[0, 0], [1000, 500]], line: 'black' }])[2]).toEqual([[[103, 203], [1096, 696]]]);
  });

  it('leaves out what is hidden, and colors each piece that is left', () => {
    // A blue bar across a red one: the red one is left in two pieces.
    const steps = made([{ type: 'rectangle', points: [[100, 200], [900, 300]], color: 'e4', line: 'e3' }, { type: 'rectangle', points: [[400, 100], [600, 400]], color: 'e5', line: 'e3' }]);
    const lines = steps[2] as [number, number][][];
    const inBlue = ([x, y]: [number, number]) => x > 505 && x < 695 && y > 305 && y < 595;
    expect(lines.flat().filter(inBlue)).toEqual([]);
    expect(steps.slice(3).map((step) => (Array.isArray(step) ? step.length : step))).toEqual(['e2', 'e5', 1, 'e4', 2]);
  });

  it('colors all 64 squares of a board, half in each color', () => {
    const steps = made([{ type: 'board', points: [[250, 50], [750, 50], [950, 400], [50, 400]], rows: 8, columns: 8, color: 'White', color2: 'Black', line: 'Black' }, { type: 'polygon', points: [[50, 400], [950, 400], [950, 450], [50, 450]], color: 'Red', line: 'Black' }]);
    expect(steps[2]).toHaveLength(19);
    expect(steps.slice(3).map((step) => (Array.isArray(step) ? step.length : step))).toEqual(['e2', 'e6', 32, 'e3', 32, 'e4', 1]);
  });

  it('puts what would be hidden completely on top of what hides it', () => {
    const corners = [[250, 50], [750, 50], [950, 400], [50, 400]];
    const board = { type: 'board', points: corners, rows: 8, columns: 8, color: 'White', color2: 'Black', line: 'Black' };
    const top = { type: 'polygon', points: corners, color: 'Red', line: 'Black' };
    expect(made([board, top])).toEqual(made([top, board]));
    expect(made([board, top]).slice(3).map((step) => (Array.isArray(step) ? step.length : step))).toEqual(['e2', 'e6', 32, 'e3', 32]);
    const [wall, window] = [{ type: 'rectangle', points: [[100, 100], [500, 400]], color: 'Red', line: 'Black' }, { type: 'rectangle', points: [[200, 200], [300, 300]], color: 'White', line: 'Black' }];
    expect(made([window, wall])).toEqual(made([wall, window]));
  });

  it('splits a large picture into steps that are allowed', () => {
    const steps = plan(Array.from({ length: 60 }, (_, i) => ({ type: 'ellipse', points: [[10 + i * 15, 10], [22 + i * 15, 480]], color: 'e4', line: 'e3' }))) as Made[];
    const draws = steps.filter((step) => step.action === 'draw');
    expect(draws.length).toBeGreaterThan(2);
    for (const { strokes } of draws) { expect(strokes.length).toBeLessThanOrEqual(300); expect(strokes.flat().length).toBeLessThanOrEqual(2500); }
  });

  // Paint draws a line one pixel wide, on a window that can be larger than the picture of it.
  it.each([1, 1.5, 2, 2.4])('lets no color run out when the window is %s times as large as its picture', (scale) => {
    const board = { type: 'board', points: [[250, 50], [750, 50], [950, 400], [50, 400]], rows: 8, columns: 8, color: 'White', color2: 'Black', line: 'Black' };
    const scene = [{ type: 'rectangle', points: [[100, 200], [420, 440]], color: 'Blue', line: 'Black' }, { type: 'polygon', points: [[80, 205], [260, 90], [440, 205]], color: 'Red', line: 'Black' }, { type: 'rectangle', points: [[220, 300], [300, 440]], color: 'White', line: 'Black' },
      { type: 'ellipse', points: [[390, 150], [560, 330]], color: 'Red', line: 'Black' }, { type: 'ellipse', points: [[480, 230], [640, 380]], color: 'Blue', line: 'Black' }, { type: 'polygon', points: [[600, 60], [903, 217], [555, 411]], color: 'Red', line: 'Black' }];
    // This ellipse once ended half a pixel from where it began.
    const ellipse = [{ type: 'ellipse', points: [[433, 87], [539, 222]], color: 'Blue', line: 'Black' }];
    for (const shapes of [ellipse, [board, { type: 'polygon', points: [[50, 400], [950, 400], [950, 450], [50, 450]], color: 'Red', line: 'Black' }], scene]) {
      const [w, h] = [Math.round(1000 * scale), Math.round(500 * scale)];
      const at = ([x, y]: readonly number[]) => [Math.round((x - 100) * scale), Math.round((y - 200) * scale)];
      const wall = new Uint8Array(w * h);
      const draws = (plan(shapes) as (Made & { effect: string })[]).filter((step) => step.action === 'draw');
      for (const { strokes } of draws.filter(({ effect }) => effect.endsWith('lines'))) for (const stroke of strokes) for (let i = 1; i < stroke.length; i++) {
        const [[x1, y1], [x2, y2]] = [at(stroke[i - 1]), at(stroke[i])];
        const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1), 1);
        for (let k = 0; k <= steps; k++) wall[Math.round(y1 + ((y2 - y1) * k) / steps) * w + Math.round(x1 + ((x2 - x1) * k) / steps)] = 1;
      }
      for (const { strokes } of draws.filter(({ effect }) => effect.endsWith('colors'))) for (const [point] of strokes) {
        const [x, y] = at(point);
        const seen = new Uint8Array(wall);
        expect(seen[y * w + x]).toBe(0);
        const queue = [y * w + x];
        seen[queue[0]] = 1;
        for (let read = 0; read < queue.length; read++) {
          const from = queue[read];
          for (const next of [from - 1, from + 1, from - w, from + w]) if (next >= 0 && next < seen.length && !seen[next]) { seen[next] = 1; queue.push(next); }
        }
        // The empty canvas around the picture was never reached.
        expect(seen[0], `${point} at ${scale}`).toBe(0);
      }
    }
  });

  it('only draws lines without a fill tool or a color', () => {
    const box = { type: 'rectangle', points: [[100, 100], [300, 200]], line: 'e3' };
    expect(made([{ ...box, color: 'e4' }], { fill: null })).toHaveLength(3);
    expect(made([{ ...box, color: null }])).toHaveLength(3);
  });

  it('is nothing when the plan has no pencil, draws nothing or cannot be read', () => {
    const line = { type: 'line', points: [[0, 0], [5, 5]], line: 'e3' };
    expect(plan([line], { pencil: 'e9' })).toBeUndefined();
    for (const shapes of [undefined, [], [null], [{ ...line, line: 'e9' }], [{ type: 'star', line: 'e3' }]]) expect(plan(shapes)).toBeUndefined();
    expect(drawingActions('I cannot', canvas, controls)).toBeUndefined();
  });

  it('finds the edges of the canvas around a point', () => {
    const [width, height] = [60, 40];
    const data = new Uint8Array(width * height * 4).fill(200);
    for (let y = 10; y < 35; y++) for (let x = 5; x < 55; x++) data.fill(y < 12 && x > 50 ? 200 : 255, 4 * (y * width + x), 4 * (y * width + x) + 4);
    expect(emptyArea({ data, width, height }, 20, 20)).toEqual({ left: 5, top: 10, width: 50, height: 25 });
    expect(emptyArea({ data, width, height }, 999, 999)).toMatchObject({ left: 0, width: 60 });
  });
});

describe('a plan for a real paint app', () => {
  const controls = ['Pencil', 'Color 1: Black', 'Black', 'Blue', 'Size: small'].map((name, i) => ({ id: `e${i}`, name }));
  const canvas = { left: 100, top: 50, width: 1000, height: 500 };
  const drawn = (shape: object) => (drawingActions(JSON.stringify({ pencil: 'e0', fill: null, shapes: [{ line: 'e2', ...shape }] }), canvas, controls) ?? [])
    .flatMap((one) => (one as { strokes?: DrawPoint[][] }).strokes ?? []).flat();

  it('is not offered the button that shows the color in use', () => {
    expect(drawingControls(controls).map(({ name }) => name)).toEqual(['Pencil', 'Black', 'Blue', 'Size: small']);
  });

  it('keeps its controls when their ids are others at the next look', () => {
    const plan = JSON.stringify({ pencil: 'e0', fill: null, shapes: [{ type: 'line', points: [[1, 2], [3, 4]], line: 'e2', color2: 'gone' }] });
    const named = planWith(plan, controls, 'name');
    expect(JSON.parse(named)).toMatchObject({ pencil: 'Pencil', fill: null, shapes: [{ line: 'Black', color2: 'gone' }] });
    expect(JSON.parse(planWith(named, [{ id: 'e40', name: 'Black' }, { id: 'e41', name: 'Pencil' }], 'id'))).toMatchObject({ pencil: 'e41', shapes: [{ line: 'e40' }] });
    expect(planWith('no plan', controls, 'name')).toBe('no plan');
  });

  it('is made smaller as a whole when it does not fit, and else left as it is', () => {
    // Twice as wide as the canvas: half the size, in the middle, with a margin, and still a square.
    const [a, b, c] = drawn({ type: 'polygon', points: [[-500, 0], [1500, 0], [1500, 2000], [-500, 2000]] });
    expect([b[0] - a[0], c[1] - b[1]]).toEqual([400, 400]);
    expect([a, c]).toEqual([[400, 100], [800, 500]]);
    expect(drawn({ type: 'line', points: [[10, 20], [990, 480]] })).toEqual([[110, 70], [1090, 530]]);
  });

  it('gives a solid board the sides that can be seen, and only those', () => {
    const sides = (points: number[][]) => {
      const plan = JSON.stringify({ pencil: 'e0', fill: null, line: 'e2', shapes: [{ type: 'board', points, rows: 1, columns: 1, depth: 50, side: 'e3' }] });
      const strokes = drawingActions(plan, canvas, controls)!.flatMap((one) => (one as { strokes?: DrawPoint[][] }).strokes ?? []);
      return Math.max(...strokes.flat().map(([, y]) => y)) - 50;
    };
    // From the front, and standing on a corner: the lowest point is the thickness below the board.
    expect(sides([[300, 100], [700, 100], [900, 300], [100, 300]])).toBe(350);
    expect(sides([[500, 50], [900, 200], [500, 350], [100, 200]])).toBe(400);
  });

  it('may call its points corners', () => {
    expect(drawn({ type: 'line', corners: [[10, 20], [30, 40]] })).toEqual([[110, 70], [130, 90]]);
  });
});

describe('the step', () => {
  const observation = (process = 'mspaint'): AgentObservation => ({ window: { hwnd: '1', title: 't', process }, elements: [], windows: [], screenshot: { pngDataUrl: '', width: 1280, height: 720, window: { left: 0, top: 0, right: 1280, bottom: 720 } } });
  const step = (shapes: unknown, seen = observation(), more = {}) => parseAgentAction(assistantToolReply([{ name: 'draw', args: { shapes, effect: 'Draw a line', risky: false, ...more } }], { dataUrl: '', across: 1280, down: 1280 })!, seen);

  it('holds the strokes in pixels of the picture', () => {
    expect(step([{ type: 'line', points: [[100, 100], [500, 250]] }])).toEqual({ action: { action: 'draw', strokes: [[[128, 128], [640, 320]]], english: 'Canvas', effect: 'Draw a line', risky: false } });
  });

  it('is refused outside the window, in File Explorer, and when one shape makes no sense', () => {
    expect(step([{ type: 'line', points: [[100, 100], [500, 900]] }])).toEqual({ error: 'draw has points outside the window' });
    expect(step([{ type: 'line', points: [[1, 1], [5, 9]] }], observation('explorer.exe'))).toHaveProperty('error');
    expect(step([{ type: 'line', points: [[1, 1], [5, 9]] }, { type: 'grid', points: square }])).toHaveProperty('error');
    expect(step('x')).toHaveProperty('error');
    expect(step(Array.from({ length: 20 }, () => ({ type: 'grid', points: square, rows: 20, columns: 20 })))).toEqual({ error: 'draw has too many shapes for one step; draw it in parts' });
  });

  it('is checked with the user’s words when it moves something', () => {
    const judged = (risky: boolean) => { const parsed = step([{ type: 'line', points: [[1, 1], [5, 9]] }], observation(), { risky }); return 'action' in parsed && agentActionVerdict(parsed.action, observation()).reasons; };
    expect(judged(false)).toEqual(['unknown']);
    expect(judged(true)).toContain('model');
  });
});
