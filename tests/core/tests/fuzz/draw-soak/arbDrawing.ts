/**
 * Random drawings for the draw fuzzer: a few flat sheets, arcs and loose
 * lines, most of them starting at a point drawn before, so that sheets in
 * different planes share corners, edges and points of edges. That is where
 * drawing goes wrong; shapes placed at random almost never meet.
 */
import * as fc from 'fast-check';

/** @internal */
export type Point = [number, number, number];

/**
 * One thing drawn: a polyline, one segment at a time, or a circular arc
 * through three points.
 * @internal
 */
export type DrawStep = { op: 'lines'; points: Point[] } | { op: 'arc'; start: Point; through: Point; end: Point };

/** @internal */
export interface Drawing {
    steps: DrawStep[];
}

/** The planes a shape is drawn in, by two directions: the ground, upright, oblique, leaning. */
const PLANES: readonly (readonly [Point, Point])[] = [
    [[1, 0, 0], [0, 1, 0]],
    [[1, 0, 0], [0, 0, 1]],
    [[0, 1, 0], [0, 0, 1]],
    [[1, 1, 0], [0, 0, 1]],
    [[1, 0, 0], [0, 1, 1]],
    [[1, 0.5, 0], [0.3, 0.4, 1]],
    [[0, 1, 0], [1, 0, 0.5]],
];

const SHAPES = ['rectangle', 'triangle', 'line', 'ell', 'window', 'bridged-window', 'arc', 'half-disk', 'circle'] as const;

interface Pick {
    shape: (typeof SHAPES)[number];
    /** Plane index; below 0 the ground. */
    plane: number;
    /** Start at an earlier point (0…1 picks which), or at the free point below. */
    from: number | null;
    free: Point;
    width: number;
    height: number;
    /** An offset of the first corner along the width, so an edge passes the start point. */
    back: number;
    /** A corner's place along the width (a triangle's apex, an L's inner corner). */
    apex: number;
    turned: boolean;
    /** How far an arc bulges, in halves of its chord. */
    bulge: number;
}

const arbPick: fc.Arbitrary<Pick> = fc.record({
    shape: fc.oneof(
        { weight: 6, arbitrary: fc.constantFrom('rectangle' as const, 'triangle' as const, 'line' as const) },
        { weight: 4, arbitrary: fc.constantFrom(...SHAPES) },
    ),
    plane: fc.integer({ min: -PLANES.length, max: PLANES.length - 1 }),
    from: fc.option(fc.double({ min: 0, max: 0.999, noNaN: true }), { freq: 3, nil: null }),
    free: fc.tuple(fc.integer({ min: 0, max: 4 }), fc.integer({ min: 0, max: 4 }), fc.constantFrom(0, 0, 0, 0, 1, 2)),
    width: fc.integer({ min: 1, max: 4 }),
    height: fc.constantFrom(-4, -3, -2, -1, 1, 2, 3, 4),
    back: fc.constantFrom(0, 0, 0, -1, -2),
    apex: fc.integer({ min: 0, max: 3 }),
    turned: fc.constantFrom(false, false, false, false, true),
    bulge: fc.constantFrom(-1, -0.5, 0.5, 1),
});

/** The steps that draw `pick`, given every point drawn before it. */
function stepsOf(pick: Pick, before: readonly Point[]): DrawStep[] {
    const [u, v] = PLANES[Math.max(pick.plane, 0)];
    const o = pick.from === null || before.length === 0 ? pick.free : before[Math.floor(pick.from * before.length)];
    // Turned: half a radian in its plane, so no edge lies on the grid.
    const [c, s] = pick.turned ? [0.8776, 0.4794] : [1, 0];
    const at = (a: number, b: number): Point => {
        const x = a * c - b * s;
        const y = a * s + b * c;
        return [0, 1, 2].map((i) => o[i] + x * u[i] + y * v[i]) as Point;
    };
    const { width: w, height: h, back, apex, bulge } = pick;
    const lines = (...ps: [number, number][]): DrawStep => ({ op: 'lines', points: ps.map(([a, b]) => at(a, b)) });
    const arc = (a: [number, number], m: [number, number], b: [number, number]): DrawStep => ({ op: 'arc', start: at(...a), through: at(...m), end: at(...b) });
    const box = lines([back, 0], [w, 0], [w, h], [back, h], [back, 0]);
    // A window: a smaller outline inside the first, a quarter of the way in.
    const x0 = back + (w - back) / 4, x1 = back + (w - back) * 0.75, y0 = h / 4, y1 = h * 0.75;
    const inner = lines([x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]);
    const rise = (bulge * w) / 2;
    switch (pick.shape) {
        case 'rectangle': return [box];
        case 'triangle': return [lines([0, 0], [w, 0], [apex, h], [0, 0])];
        case 'line': return [lines([0, 0], [w, h])];
        case 'ell': return [lines([0, 0], [w + 1, 0], [w + 1, h / 2], [w / 2, h / 2], [w / 2, h], [0, h], [0, 0])];
        case 'window': return [box, inner];
        case 'bridged-window': return [box, inner, lines([back, 0], [x0, y0])];
        case 'arc': return [arc([0, 0], [w / 2, rise], [w, 0])];
        case 'half-disk': return [lines([0, 0], [w, 0]), arc([w, 0], [w / 2, rise], [0, 0])];
        case 'circle': return [arc([0, 0], [w / 2, w / 2], [w, 0]), arc([w, 0], [w / 2, -w / 2], [0, 0])];
    }
}

const pointsOf = (s: DrawStep): Point[] => (s.op === 'lines' ? s.points : [s.start, s.through, s.end]);

/** @internal */
export const arbDrawing: fc.Arbitrary<Drawing> = fc.array(arbPick, { minLength: 3, maxLength: 8 }).map((picks) => {
    const steps: DrawStep[] = [];
    const seen: Point[] = [];
    for (const pick of picks) {
        const made = stepsOf(pick, seen);
        steps.push(...made);
        seen.push(...made.flatMap(pointsOf));
    }
    return { steps };
});
