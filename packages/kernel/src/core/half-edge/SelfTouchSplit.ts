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
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import type { PatchIntersectionCurve, SurfaceIntersectionCurve } from './EdgeCurve';
import type { FaceFaceCurve } from '../math/FaceIntersection';
import type { ImprintCurve } from './Imprint';
import { imprintCurvePoint } from './ImprintCurvePoint';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { projectToRailPair, railPairNormal, railPairPoint, railPairScale } from '../math/RailPairEval';
import { TOLERANCES } from '../math/KernelTolerances';
import { Vector3 } from '../math/linear';
import { hypot2 } from '../math/hypot';
import { railPairOfFace } from './RailPairOfFace';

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
/** Most Gauss–Newton steps placing two passes' crossing (each step must shorten the gap). */
const GAUSS_NEWTON_ROUNDS = 24;
/** Most Newton–Raphson steps placing the point where two surfaces touch ({@link ontoBothFaces}). */
const TOUCH_NEWTON_ROUNDS = 12;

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
 * The closed `surface-intersection` (or `patch-intersection`) curve `ic`
 * started again at its own parameter `t` (a loop crossing a closed band's
 * seam, or a patch's edge, cut there): its chart from `t` round to `t`, or
 * `null` when a slice cannot be solved.
 * @internal
 */
export function reseatSurfaceIntersection(ic: ImprintCurve, t: number, mesh: HalfEdgeMesh): ImprintCurve | null {
    const c = ic.curve;
    const at = imprintCurvePoint(ic, mesh);
    if (!at || !(t > 0 && t < 1)) return null;
    if (c.type === 'patch-intersection') return reseatPatchIntersection(c, t, at(t), ic);
    const impl = surfaceIntersectionImplOrNull();
    if (c.type !== 'surface-intersection' || !impl) return null;
    const p = at(t);
    const tail = impl.slice(c, t, 1, [p, ic.end]);
    const head = impl.slice(c, 0, t, [ic.start, p]);
    if (!tail || !head) return null;
    return { curve: joinCharts(tail, head), start: p.clone(), end: p.clone() };
}

/**
 * {@link reseatSurfaceIntersection} for a closed `patch-intersection` (a
 * ring on a revolve's patch that crosses the patch's edge): its chart from
 * `p` round to `p`. The two slices meet at the curve's old start, one node.
 */
function reseatPatchIntersection(c: PatchIntersectionCurve, t: number, p: Vector3, ic: ImprintCurve): ImprintCurve | null {
    const impl = patchIntersectionImplOrNull();
    if (!impl) return null;
    const tail = impl.slice(c, t, 1, [p, ic.end]), head = impl.slice(c, 0, t, [ic.start, p]);
    if (!tail || !head) return null;
    const curve: PatchIntersectionCurve = { ...tail, nodes: [...tail.nodes, ...head.nodes.slice(1)], points: [...tail.points, ...head.points.slice(1)] };
    return { curve, start: curve.points[0].clone(), end: curve.points[curve.points.length - 1].clone() };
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
 * The parameters `[t1, t2]` where two passes of `at` cross, from `s1`,
 * `s2`, by Gauss–Newton iteration on both parameters: the residual
 * `at(t1) − at(t2)` is linearized by central differences and the 2 × 2
 * normal equations solved for the step, each step held within `h` and
 * each parameter within `h` of its start. `null` where the tangents are
 * parallel (no transversal crossing to converge on).
 */
function crossingByGaussNewton(at: (t: number) => Vector3, s1: number, s2: number, h: number): [number, number] | null {
    const k = CROSS_STEP;
    const tangent = (t: number): Vector3 => at(wrap(t + k)).sub(at(wrap(t - k))).divideScalar(2 * k);
    let t1 = s1, t2 = s2;
    let gap = at(wrap(t1)).distanceTo(at(wrap(t2)));
    for (let i = 0; i < GAUSS_NEWTON_ROUNDS; i++) {
        const r = at(wrap(t1)).sub(at(wrap(t2)));
        const d1 = tangent(t1), d2 = tangent(t2).negate();
        const a = d1.dot(d1), b = d1.dot(d2), c = d2.dot(d2);
        const den = a * c - b * b;
        if (!(den > UNIT_ZERO * a * c)) return null;
        const g1 = -d1.dot(r), g2 = -d2.dot(r);
        let x1 = (c * g1 - b * g2) / den, x2 = (a * g2 - b * g1) / den;
        const m = Math.max(Math.abs(x1), Math.abs(x2));
        if (m > h) { x1 *= h / m; x2 *= h / m; }
        const n1 = t1 + x1, n2 = t2 + x2;
        if (Math.abs(n1 - s1) > h || Math.abs(n2 - s2) > h) break;
        const next = at(wrap(n1)).distanceTo(at(wrap(n2)));
        if (!(next < gap)) break;
        t1 = n1; t2 = n2; gap = next;
    }
    return [wrap(t1), wrap(t2)];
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
    // Where the passes cross at a shallow angle, each refined to the
    // other's nearest point drifts along the crossing rather than onto it
    // (OCCT ZE7 turned and moved: samples 0.012 apart refined to 0.027).
    // Gauss–Newton iteration on both parameters at once converges onto a
    // transversal crossing whatever the angle; the nearer pair is kept.
    const gn = crossingByGaussNewton(at, bi * h, bj * h, h);
    if (gn && at(gn[0]).distanceTo(at(gn[1])) < at(t1).distanceTo(at(t2))) [t1, t2] = gn;
    const p1 = at(t1), p2 = at(t2);
    if (p1.distanceTo(p2) > reach) return null;
    const P = p1.clone().add(p2).multiplyScalar(0.5);
    // Each loop must leave the point. A chart holds a closed band's seam
    // crossing as a span of no length (one point at `u` 0 and at 1), and
    // the passes refine onto its two ends (DeepCAD 0090-00904404: a thin
    // cylinder through a wall's seam, split into the whole curve and a loop
    // of no length, which no imprint can cut).
    const leaves = (lo: number, hi: number): boolean => Array.from({ length: APART }, (_, k) => at(wrap(lo + (hi - lo) * (k + 1) / (APART + 1)))).some((q) => q.distanceTo(P) > reach);
    if (!leaves(t1, t2) || !leaves(t2, t1 + 1)) return null;
    return { t1, t2, P };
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
 * A point near where faces `a` and `b` touch, put on both surfaces.
 *
 * Where two surfaces touch and cross (a saddle contact, as a cylinder
 * inside another touching it, their axes square), the signed gap `g`
 * between them, read over `a`'s tangent plane, has a critical point at
 * the touch: `g = 0` and `∇g = 0` there, its Hessian indefinite but not
 * singular. So the touch is found by Newton–Raphson iteration on `∇g = 0`
 * (gradient and Hessian by central differences), which is well posed,
 * where the curves through it are not: off the touch by `δ`, a point is
 * off the surfaces by only `|λ|δ²`. The point is kept when it is on `b`'s
 * surface within the on-surface band (validator rule 37's) and within {@link CROSS_STEP_FAR} `tol` of where it
 * started; else `null`. `undefined` where either face is not a rail pair
 * by value.
 * @internal
 */
export function ontoBothFaces(a: Face, b: Face, tol: number): ((p: Vector3) => Vector3 | null) | undefined {
    const ra = railPairOfFace(a)?.rails, rb = railPairOfFace(b)?.rails;
    if (!ra || !rb) return undefined;
    const on = TOLERANCES.railSurfaceIncidenceRel * Math.min(railPairScale(ra), railPairScale(rb));
    return (p) => {
        const qa = projectToRailPair(ra, p);
        const q = railPairPoint(ra, qa.u, qa.v);
        const n = railPairNormal(ra, qa.u, qa.v);
        if (!(n.lengthSq() > 0)) return null;
        const e1 = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
        e1.sub(n.clone().multiplyScalar(e1.dot(n))).normalize();
        const e2 = n.clone().cross(e1);
        const onA = (x: number, y: number): Vector3 => {
            const w = q.clone().addScaledVector(e1, x).addScaledVector(e2, y);
            const r = projectToRailPair(ra, w, qa);
            return railPairPoint(ra, r.u, r.v);
        };
        const gap = (x: number, y: number): number => {
            const pa = onA(x, y);
            const r = projectToRailPair(rb, pa);
            return pa.sub(railPairPoint(rb, r.u, r.v)).dot(n);
        };
        // A step of a few `tol`: the gap changes by `|λ|k²` across it, far
        // above rounding, and the step's own error in `∇g` is `O(k²)`.
        const k = Math.sqrt(CROSS_STEP_FAR) * tol;
        let x = 0, y = 0;
        for (let i = 0; i < TOUCH_NEWTON_ROUNDS; i++) {
            const g0 = gap(x, y);
            const gxp = gap(x + k, y), gxm = gap(x - k, y), gyp = gap(x, y + k), gym = gap(x, y - k);
            const gx = (gxp - gxm) / (2 * k), gy = (gyp - gym) / (2 * k);
            const hxx = (gxp - 2 * g0 + gxm) / (k * k), hyy = (gyp - 2 * g0 + gym) / (k * k);
            const hxy = (gap(x + k, y + k) - gap(x + k, y - k) - gap(x - k, y + k) + gap(x - k, y - k)) / (4 * k * k);
            const det = hxx * hyy - hxy * hxy;
            if (!(Math.abs(det) > UNIT_ZERO * (hxx * hxx + hyy * hyy + hxy * hxy))) return null;
            const dx = -(hyy * gx - hxy * gy) / det, dy = -(hxx * gy - hxy * gx) / det;
            x += dx; y += dy;
            if (!(hypot2(x, y) <= CROSS_STEP_FAR * tol)) return null;
            if (hypot2(dx, dy) <= UNIT_ZERO * CROSS_STEP_FAR * tol) break;
        }
        const t = onA(x, y);
        const r = projectToRailPair(rb, t);
        return r.dist <= on ? t : null;
    };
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
export function splitFaceCurveAtDoublePoint(fc: FaceFaceCurve, tol: number, onBoth?: (p: Vector3) => Vector3 | null): FaceFaceCurve[] | null {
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
    const crossing = near.multiplyScalar(4).sub(far).divideScalar(3);
    // The solver's points by a touching point are off both surfaces along
    // their common normal (the tangent point is ill-posed: OCCT ZE7–ZF1
    // turned and moved, 3e-8 off), so the chords' crossing is too. Along
    // that normal it is well posed: the point is put back on the surfaces.
    const P = onBoth?.(crossing) ?? crossing;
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
