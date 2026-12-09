/**
 * A closed curve two surfaces share that passes twice through one point
 * (the point where the surfaces touch), split there into its two loops
 * (`SolidImprint.ts`, step 2).
 *
 * A cylinder inside another and touching it, their axes square (OCCT
 * `bop*_simple` ZE8, ZE9: radius 500 inside radius 1000), meets it in a
 * figure of eight: two loops through the touching point, each round the
 * small cylinder once. The face × face solver traces it as one closed
 * curve through that point twice, which the imprint cannot lay on either
 * wall: on the small one it is two cuts all the way round, on the large
 * one two ovals, each meeting the other at that one point. Split at the
 * point, each loop is a closed curve of its own, through it once.
 *
 * Exact (R1): the loops are slices of the solver's own chart, their ends
 * the point both passes reach to within `tol`.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import type { SurfaceIntersectionCurve } from './EdgeCurve';
import type { FaceFaceCurve } from '../math/FaceIntersection';
import type { ImprintCurve } from './Imprint';
import { imprintCurvePoint } from './ImprintCurvePoint';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { UNIT_ZERO } from '../math/tolerances/basis';

/** Samples along the curve searched for two passes through one point. */
const SAMPLES = 256;
/** Fewest samples apart two passes must be (not one pass, sampled twice). */
const APART = SAMPLES / 16;
/** Step either side of a double point to the chords that place it ({@link splitFaceCurveAtDoublePoint}). */
const CROSS_STEP = 1 / SAMPLES / 64;
/** How far (in the imprint's tolerance) the chords' crossing may lie from the passes' nearest points. */
const CROSS_STEP_FAR = 16;
/** Rounds of refining the two passes' parameters. */
const REFINE_ROUNDS = 40;

/** `t` taken round into `[0, 1)`. */
const wrap = (t: number): number => ((t % 1) + 1) % 1;

/** The `t` in `[lo, hi]` minimizing `f`, by golden section. */
function argMin(f: (t: number) => number, lo: number, hi: number): number {
    const g = (Math.sqrt(5) - 1) / 2;
    let a = lo, b = hi;
    let c = b - g * (b - a), d = a + g * (b - a);
    let fc = f(c), fd = f(d);
    for (let i = 0; i < REFINE_ROUNDS; i++) {
        if (fc < fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = f(c); } else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = f(d); }
    }
    return (a + b) / 2;
}

/** Join two charts end to start, where the first's last node is the second's first point. */
function joinCharts(p: SurfaceIntersectionCurve, q: SurfaceIntersectionCurve): SurfaceIntersectionCurve {
    const last = p.nodes[p.nodes.length - 1], first = q.nodes[0];
    const same = last.every((x, i) => Math.abs(x - first[i]) <= UNIT_ZERO);
    return {
        ...p,
        // Two copies of one point across a closed band's seam: a seam span.
        nodes: [...p.nodes, ...(same ? q.nodes.slice(1) : q.nodes)],
        hold: [...p.hold, ...(same ? [] : ['seam' as const]), ...q.hold],
    };
}

/**
 * The closed `surface-intersection` curve `ic` started again at its own
 * parameter `t` (a loop crossing a closed band's seam, cut there): its
 * chart from `t` round to `t`, or `null` when a slice cannot be solved.
 * @internal
 */
export function reseatSurfaceIntersection(ic: ImprintCurve, t: number, mesh: HalfEdgeMesh): ImprintCurve | null {
    const c = ic.curve;
    const impl = surfaceIntersectionImplOrNull();
    const at = imprintCurvePoint(ic, mesh);
    if (c.type !== 'surface-intersection' || !impl || !at || !(t > 0 && t < 1)) return null;
    const p = at(t);
    const tail = impl.slice(c, t, 1, [p, ic.end]);
    const head = impl.slice(c, 0, t, [ic.start, p]);
    if (!tail || !head) return null;
    return { curve: joinCharts(tail, head), start: p.clone(), end: p.clone() };
}

/** The midpoint of the closest points of the lines through two chords, or `null` for parallel ones. */
function chordsCrossing([a0, a1]: [Vector3, Vector3], [b0, b1]: [Vector3, Vector3]): Vector3 | null {
    const d1 = a1.clone().sub(a0), d2 = b1.clone().sub(b0), r = a0.clone().sub(b0);
    const a = d1.dot(d1), b = d1.dot(d2), c = d2.dot(d2), d = d1.dot(r), e = d2.dot(r);
    const den = a * c - b * b;
    if (!(den > UNIT_ZERO * a * c)) return null;
    const s = (b * e - c * d) / den, t = (a * e - b * d) / den;
    return a0.clone().addScaledVector(d1, s).add(b0.clone().addScaledVector(d2, t)).multiplyScalar(0.5);
}

/**
 * The two parameters where `at` passes one point twice (its two passes
 * refined to within `reach`, by default `tol`), and that point.
 */
function doublePoint(at: (t: number) => Vector3, tol: number, reach = tol): { t1: number; t2: number; P: Vector3 } | null {
    const pts: Vector3[] = Array.from({ length: SAMPLES }, (_, i) => at(i / SAMPLES));
    let best = Infinity, bi = -1, bj = -1;
    for (let i = 0; i < SAMPLES; i++) {
        for (let j = i + APART; j < SAMPLES && j - i <= SAMPLES - APART; j++) {
            const d = pts[i].distanceTo(pts[j]);
            if (d < best) { best = d; bi = i; bj = j; }
        }
    }
    if (bi < 0) return null;
    // Refine both passes: each the point of its pass nearest the other.
    const h = 1 / SAMPLES;
    let t1 = bi * h, t2 = bj * h;
    for (let r = 0; r < 4; r++) {
        const q2 = at(t2);
        t1 = argMin((t) => at(t).distanceTo(q2), Math.max(0, t1 - h), Math.min(1, t1 + h));
        const q1 = at(t1);
        t2 = argMin((t) => at(t).distanceTo(q1), Math.max(0, t2 - h), Math.min(1, t2 + h));
    }
    const p1 = at(t1), p2 = at(t2);
    if (p1.distanceTo(p2) > reach) return null;
    return { t1, t2, P: p1.clone().add(p2).multiplyScalar(0.5) };
}

/**
 * `ic` as its two loops when it is a closed `surface-intersection` curve
 * through one point twice (within `tol`), else `null`.
 * @internal
 */
export function splitSelfTouching(ic: ImprintCurve, mesh: HalfEdgeMesh, tol: number): ImprintCurve[] | null {
    const c = ic.curve;
    if (c.type !== 'surface-intersection' || ic.start.distanceTo(ic.end) > tol) return null;
    const impl = surfaceIntersectionImplOrNull();
    const at = imprintCurvePoint(ic, mesh);
    if (!impl || !at) return null;
    const d = doublePoint(at, tol);
    if (!d) return null;
    const { t1, t2, P } = d;
    const inner = impl.slice(c, t1, t2, [P, P]);
    const tail = impl.slice(c, t2, 1, [P, ic.end]);
    const head = impl.slice(c, 0, t1, [ic.start, P]);
    if (!inner || !tail || !head) return null;
    return [
        { curve: inner, start: P.clone(), end: P.clone() },
        { curve: joinCharts(tail, head), start: P.clone(), end: P.clone() },
    ];
}

/**
 * A closed face × face curve through one point twice (within `tol`), as
 * its two loops, each from that point round to it; else `null`.
 *
 * {@link splitSelfTouching} splits the chart; this splits the solver's
 * curve before a chart is built, for where no chart of the whole curve can
 * be: both surfaces' seams through the point (OCCT ZE7, a cylinder inside
 * another touching it where both seams run). There the traced curve
 * passes the point on either branch from one parameter to the next, so
 * the two seams' crossings cannot be told apart; each loop instead starts
 * and ends at the point, on both seams.
 * @internal
 */
export function splitFaceCurveAtDoublePoint(fc: FaceFaceCurve, tol: number): FaceFaceCurve[] | null {
    if (!fc.closed) return null;
    // The nearest passes are only where to look: refined each to the
    // other's nearest point a few rounds, where they cross at a shallow
    // angle they can stop 5e-5 short of the crossing, as the samples fall
    // (OCCT ZE7 turned). The crossing is placed by the chords below, and
    // each pass must then reach it, so the passes need only come within
    // that reach here.
    const d = doublePoint((t) => fc.point(t), tol, CROSS_STEP_FAR * tol);
    if (!d) return null;
    // Near the point the solver's curve may follow either pass (they cross
    // there), so the point is where the two passes' chords a step either
    // side of it cross, off the true point by their sag (the square of the
    // step): two steps, extrapolated (Richardson), leave none of it.
    const chord = (t: number, k: number): [Vector3, Vector3] => [fc.point(wrap(t - k * CROSS_STEP)), fc.point(wrap(t + k * CROSS_STEP))];
    const near = chordsCrossing(chord(d.t1, 1), chord(d.t2, 1)), far = chordsCrossing(chord(d.t1, 2), chord(d.t2, 2));
    if (!near || !far) return null;
    const P = near.multiplyScalar(4).sub(far).divideScalar(3);
    // Where the passes cross at a shallow angle they stay within `tol` of
    // each other along a stretch, and the nearest pair `doublePoint` found
    // may lie anywhere on it, far from the crossing (OCCT ZE7: 1e-4 off,
    // the crossing found to 1e-9). So each pass is placed again at the
    // crossing, and must reach it.
    const h = 1 / SAMPLES;
    const onPass = (t0: number): number | null => {
        const t = wrap(argMin((t) => fc.point(wrap(t)).distanceTo(P), t0 - h, t0 + h));
        return fc.point(t).distanceTo(P) <= CROSS_STEP_FAR * tol ? t : null;
    };
    const a = onPass(d.t1), b = onPass(d.t2);
    if (a === null || b === null) return null;
    const [t1, t2] = a < b ? [a, b] : [b, a];
    const loop = (from: number, length: number): FaceFaceCurve => {
        const t = (s: number): number => wrap(from + s * length);
        return {
            ...fc,
            point: (s) => (s <= 0 || s >= 1 ? P.clone() : fc.point(t(s))),
            uvA: (s) => fc.uvA(t(s)),
            uvB: (s) => fc.uvB(t(s)),
        };
    };
    return [loop(t1, t2 - t1), loop(t2, 1 - t2 + t1)];
}
