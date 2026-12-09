/**
 * ADR-108 K2 — the math of a curve meeting a surface, with no mesh.
 *
 * `CurveSurfaceIntersection.ts` reads a face into one of the surface
 * forms below and a curve into a {@link CurveEval}, then calls the solver
 * that fits the pair:
 *
 * | Pair | Solver |
 * |---|---|
 * | any polynomial or rational curve × plane | {@link curvePlaneRoots}: the signed distance is a Bernstein polynomial (on the homogeneous numerator), roots by subdivision |
 * | arc × plane | {@link arcPlaneRoots}: `a·cos θ + b·sin θ + c = 0`, closed form |
 * | line × right circular cylinder / cone | {@link lineQuadricRoots}: a quadratic, closed form |
 * | line × any rail-pair surface | {@link lineRailPairRoots}: one equation in the ruling parameter `u` |
 * | everything else | {@link genericCurveSurface}: subdivision of both with conservative boxes, then Newton on `C(t) − S(u, v)` |
 *
 * Every solver returns points that lie on both entities to the caller's
 * tolerance, a `tangent` flag, and overlaps (a curve lying in the
 * surface) as parameter intervals — never a refusal (ADR-108 D3, D4).
 * Where subdivision decides how many points there are, it runs at two
 * resolutions that must agree (ADR-106's check); a pair that never
 * agrees is returned with `certified: false`.
 *
 * **Conventions.** A curve is parameterized on `t ∈ [0, 1]` (a ray is
 * clipped to a segment by the caller and mapped back). A surface has a
 * rectangular parameter domain `[u0, u1] × [v0, v1]`; `closedU` means
 * `u0` and `u1` are one ruling (a full band).
 *
 * **Boxes.** Subdivision prunes with axis-aligned boxes that contain the
 * piece: the control hull for Bézier curves and rational patches (valid
 * because weights are positive), the chord box widened by the sagitta
 * for an arc of at most a quarter turn, the rails' boxes blended for a
 * rail pair (the surface is linear in `v`), and for a surface known only
 * through its point evaluator, the hull of a sample grid widened by the
 * bilinear-interpolation error bound `(δu²·|S_uu| + δv²·|S_vv|) / 8`,
 * with the second derivatives estimated from the samples' second
 * differences and doubled.
 *
 * Pure math: no mesh, no topology.
 * @internal
 */
import { Vector3 } from './linear';
import type { ArcCurve, EllipseCurve } from '../half-edge/EdgeCurve';
import { ellipseDerivative, ellipseMajorRadius, intersectPlaneEllipse, pointOnEllipse } from './EllipseMath';
import { type RailCurveValue, type RailPairValue, railPairPartials, railPairPoint } from './RailPairSurface';
import { railPoint } from './RailPairScale';
import { patchEvalInto, patchPointInto } from './PatchEval';
import { patchLocator } from './PatchLocate';
import { TOLERANCES } from './KernelTolerances';
import { FLOAT64_EPSILON, TINY } from './tolerances/basis';
import { projectToSurface } from './SurfaceProjection';
import { railDerivativeOf } from './RailDerivatives';
import { closedFormReadsInto } from './RailPairEvalInto';
import { decidedBernsteinRoots, evalBernstein } from './BernsteinEval';
import { netExtents } from './PatchNetExtents';
import { homDeriv, homPoint, solve3 } from './HomBezierEval';
export { netExtents };
export { evalBernstein };

// ─── Constants ───────────────────────────────────────────────────────

/**
 * A contact at a sine below this (between the curve's tangent and the
 * surface's tangent plane) is flagged `tangent`. It is the square root of
 * the incidence band: where the curve stays within `tol` of the surface
 * over a stretch, the place along it is known only to `√tol`, and the
 * sine a solver reports there is of that order.
 * @internal
 */
export const CURVE_SURFACE_TANGENT_SIN = Math.sqrt(TOLERANCES.railSurfaceIncidenceRel);

/** Parameter slack when deciding a point is inside a domain. */
const PARAM_SLACK = TOLERANCES.railSurfaceParam;
/** Bernstein subdivision stops looking for a touch below this width. */
const TOUCH_WIDTH = TOLERANCES.curveSurfaceTouchWidth;
/** …and for two separate roots below this one. */
const MIN_WIDTH = TOLERANCES.curveSurfaceRootWidth;
/** Degenerate-branch threshold of the closed forms. */
const DEGENERATE_REL = TOLERANCES.curveSurfaceDegenerateRel;
/** Central-difference step, relative to the domain: `∛ε`, the textbook optimum. */
const FD_STEP = Math.cbrt(FLOAT64_EPSILON);
/** Interval budget of one root search. */
const ROOT_BUDGET = 20000;
/** First Levenberg–Marquardt damping. */
const DAMPING = TOLERANCES.curveSurfaceDamping;
/** Box-pair budget of one generic subdivision. */
const PAIR_BUDGET = 200000;

// ─── Small helpers ───────────────────────────────────────────────────

/**
 * A homogeneous point `(w·x, w·y, w·z, w)`.
 * @internal
 */
export type Hom = [number, number, number, number];

/**
 * Axis-aligned box.
 * @internal
 */
export interface Box3 {
    lo: [number, number, number];
    hi: [number, number, number];
}

function emptyBox(): Box3 {
    return { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
}

function addToBox(b: Box3, x: number, y: number, z: number): void {
    if (x < b.lo[0]) b.lo[0] = x;
    if (y < b.lo[1]) b.lo[1] = y;
    if (z < b.lo[2]) b.lo[2] = z;
    if (x > b.hi[0]) b.hi[0] = x;
    if (y > b.hi[1]) b.hi[1] = y;
    if (z > b.hi[2]) b.hi[2] = z;
}

function padBox(b: Box3, pad: number): Box3 {
    return {
        lo: [b.lo[0] - pad, b.lo[1] - pad, b.lo[2] - pad],
        hi: [b.hi[0] + pad, b.hi[1] + pad, b.hi[2] + pad],
    };
}

/** @internal */
export function boxDiag(b: Box3): number {
    return Math.hypot(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
}

function boxesMeet(a: Box3, b: Box3, pad: number): boolean {
    for (let i = 0; i < 3; i++) {
        if (a.lo[i] > b.hi[i] + pad || b.lo[i] > a.hi[i] + pad) return false;
    }
    return true;
}

function boxOfVectors(pts: readonly Vector3[]): Box3 {
    const b = emptyBox();
    for (const p of pts) addToBox(b, p.x, p.y, p.z);
    return b;
}

/** `α·a + β·b` for boxes, `α, β ≥ 0` (Minkowski blend). */
function blendBoxes(a: Box3, alpha: number, b: Box3, beta: number): Box3 {
    return {
        lo: [0, 1, 2].map((i) => alpha * a.lo[i] + beta * b.lo[i]) as [number, number, number],
        hi: [0, 1, 2].map((i) => alpha * a.hi[i] + beta * b.hi[i]) as [number, number, number],
    };
}

function hullBoxes(a: Box3, b: Box3): Box3 {
    return {
        lo: [Math.min(a.lo[0], b.lo[0]), Math.min(a.lo[1], b.lo[1]), Math.min(a.lo[2], b.lo[2])],
        hi: [Math.max(a.hi[0], b.hi[0]), Math.max(a.hi[1], b.hi[1]), Math.max(a.hi[2], b.hi[2])],
    };
}

// ─── Bernstein polynomials ───────────────────────────────────────────

function splitBernstein(c: readonly number[], s: number): [number[], number[]] {
    const n = c.length;
    const b = c.slice();
    const left = [b[0]];
    const right = new Array<number>(n);
    right[n - 1] = b[n - 1];
    const r = 1 - s;
    for (let k = n - 1; k > 0; k--) {
        for (let i = 0; i < k; i++) b[i] = r * b[i] + s * b[i + 1];
        left.push(b[0]);
        right[k - 1] = b[k - 1];
    }
    return [left, right];
}

/**
 * Product of two Bernstein polynomials, in the Bernstein basis of the summed degree.
 * @internal
 */
export function bernsteinProduct(a: readonly number[], b: readonly number[]): number[] {
    const m = a.length - 1, n = b.length - 1;
    const out = new Array<number>(m + n + 1).fill(0);
    for (let i = 0; i <= m; i++) {
        for (let j = 0; j <= n; j++) {
            out[i + j] += (binom(m, i) * binom(n, j) / binom(m + n, i + j)) * a[i] * b[j];
        }
    }
    return out;
}

function binom(n: number, k: number): number {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
}

/**
 * One root of a Bernstein polynomial on `[0, 1]`.
 * @internal
 */
export interface BernsteinRoot {
    s: number;
    /** No sign change was seen across it (an even-order contact). */
    touch: boolean;
}

/**
 * The roots of `Σ c_i B_i(s)` on `[0, 1]`, by subdivision. A sub-interval
 * whose coefficients are all of one sign by more than `eps` holds no
 * root (convex hull); one sign change between the end values isolates a
 * single simple root, refined by bisection on the original polynomial.
 * Where the coefficients stay within `eps` of zero without changing
 * sign, the interval is narrowed to {@link TOUCH_WIDTH} and the minimum
 * of `|f|` there is reported as a touch when it is within `eps`.
 * `exhausted` reports that the interval budget ran out.
 * @internal
 */
export function bernsteinRoots(coeffs: readonly number[], eps: number): { roots: BernsteinRoot[]; exhausted: boolean } {
    const decided = decidedBernsteinRoots(coeffs, eps); if (decided) return decided;
    const out: BernsteinRoot[] = [];
    let budget = ROOT_BUDGET;
    const n = coeffs.length - 1;
    const f = (s: number) => evalBernstein(coeffs, s);
    const rec = (c: number[], a: number, b: number): void => {
        if (--budget < 0) return;
        let pos = 0, neg = 0, minAbs = Infinity;
        for (const x of c) {
            if (x > 0) pos++;
            else if (x < 0) neg++;
            const ax = Math.abs(x);
            if (ax < minAbs) minAbs = ax;
        }
        if (minAbs > eps && (pos === 0 || neg === 0)) return;
        const fa = c[0], fb = c[n];
        let changes = 0;
        let last = 0;
        for (const x of c) {
            const sg = x > 0 ? 1 : x < 0 ? -1 : 0;
            if (sg === 0) continue;
            if (last !== 0 && sg !== last) changes++;
            last = sg;
        }
        const w = b - a;
        if (changes === 1 && fa * fb < 0 && minAbs > eps) {
            out.push({ s: bisectRoot(f, a, b), touch: false });
            return;
        }
        if (changes === 0 && w <= TOUCH_WIDTH) {
            const m = minimizeAbs(f, a, b);
            if (m.value <= eps) out.push({ s: m.s, touch: true });
            return;
        }
        if (w <= MIN_WIDTH) {
            if (fa * fb < 0) out.push({ s: bisectRoot(f, a, b), touch: false });
            else {
                const m = minimizeAbs(f, a, b);
                if (m.value <= eps) out.push({ s: m.s, touch: true });
            }
            return;
        }
        if (changes === 1 && fa * fb < 0 && w <= TOUCH_WIDTH) {
            out.push({ s: bisectRoot(f, a, b), touch: false });
            return;
        }
        const [l, r] = splitBernstein(c, 0.5);
        const m = (a + b) / 2;
        rec(l, a, m);
        rec(r, m, b);
    };
    rec(coeffs.slice(), 0, 1);
    out.sort((p, q) => p.s - q.s);
    // Adjacent intervals can each report the same root (it sits on their
    // shared end), and a touch band (where |f| stays within eps) spans
    // many narrow intervals that each report its minimum. Keep one per
    // place: a crossing over a touch, else the smaller |f|.
    const merged: BernsteinRoot[] = [];
    for (const r of out) {
        const prev = merged[merged.length - 1];
        const same = prev && (
            r.s - prev.s <= 2 * TOUCH_WIDTH
            || ((prev.touch || r.touch) && Math.abs(f((prev.s + r.s) / 2)) <= eps)
        );
        if (prev && same) {
            if (prev.touch && !r.touch) merged[merged.length - 1] = r;
            else if (prev.touch && r.touch && Math.abs(f(r.s)) < Math.abs(f(prev.s))) merged[merged.length - 1] = r;
            continue;
        }
        merged.push(r);
    }
    return { roots: merged, exhausted: budget < 0 };
}

/** Bisection on a bracket `f(a)·f(b) ≤ 0`, to rounding. */
function bisectRoot(f: (s: number) => number, a: number, b: number): number {
    let fa = f(a);
    if (fa === 0) return a;
    const fb = f(b);
    if (fb === 0) return b;
    if (fa * fb > 0) return Math.abs(fa) < Math.abs(fb) ? a : b;
    for (let i = 0; i < 200; i++) {
        const m = 0.5 * (a + b);
        if (m <= a || m >= b) break;
        const fm = f(m);
        if (fm === 0) return m;
        if ((fm < 0) === (fa < 0)) { a = m; fa = fm; } else { b = m; }
    }
    return 0.5 * (a + b);
}

/** Golden-section minimum of `|f|` on `[a, b]`. */
function minimizeAbs(f: (s: number) => number, a: number, b: number): { s: number; value: number } {
    const g = (Math.sqrt(5) - 1) / 2;
    let x1 = b - g * (b - a), x2 = a + g * (b - a);
    let f1 = Math.abs(f(x1)), f2 = Math.abs(f(x2));
    for (let i = 0; i < 80 && b - a > FLOAT64_EPSILON * FLOAT64_EPSILON; i++) {
        if (f1 < f2) { b = x2; x2 = x1; f2 = f1; x1 = b - g * (b - a); f1 = Math.abs(f(x1)); }
        else { a = x1; x1 = x2; f1 = f2; x2 = a + g * (b - a); f2 = Math.abs(f(x2)); }
    }
    let best = { s: f1 < f2 ? x1 : x2, value: Math.min(f1, f2) };
    for (const s of [a, b]) {
        const v = Math.abs(f(s));
        if (v < best.value) best = { s, value: v };
    }
    return best;
}

// ─── Homogeneous Bézier curves ───────────────────────────────────────

function homOf(p: Vector3, w: number): Hom {
    return [p.x * w, p.y * w, p.z * w, w];
}

function homSplit(ctrl: readonly Hom[], s: number): [Hom[], Hom[]] {
    const n = ctrl.length;
    const b = ctrl.map((h) => h.slice() as Hom);
    const left: Hom[] = [b[0].slice() as Hom];
    const right: Hom[] = new Array<Hom>(n);
    right[n - 1] = b[n - 1].slice() as Hom;
    const r = 1 - s;
    for (let k = n - 1; k > 0; k--) {
        for (let i = 0; i < k; i++) {
            for (let d = 0; d < 4; d++) b[i][d] = r * b[i][d] + s * b[i + 1][d];
        }
        left.push(b[0].slice() as Hom);
        right[k - 1] = b[k - 1].slice() as Hom;
    }
    return [left, right];
}

function homBox(ctrl: readonly Hom[]): Box3 {
    const b = emptyBox();
    for (const h of ctrl) addToBox(b, h[0] / h[3], h[1] / h[3], h[2] / h[3]);
    return b;
}

// ─── Curves ──────────────────────────────────────────────────────────

/**
 * A node of a curve's subdivision.
 * @internal
 */
export interface CurveNode {
    t0: number;
    t1: number;
    box: Box3;
    split(): [CurveNode, CurveNode];
}

/**
 * A curve on `t ∈ [0, 1]`, with what the solvers need: point, first
 * derivative, the subdivision's root nodes, and its own form for the
 * closed-form solvers.
 * @internal
 */
export interface CurveEval {
    point(t: number): Vector3;
    deriv(t: number): Vector3;
    nodes(): CurveNode[];
    /** AABB diagonal of the curve's hull. */
    scale: number;
    form:
        | { kind: 'bernstein'; ctrl: Hom[]; /** degree 1, unit weights */ line: boolean }
        | { kind: 'arc'; arc: ArcCurve }
        | { kind: 'ellipse'; ellipse: EllipseCurve };
}

/**
 * A (rational) Bézier curve from control points and weights. A straight
 * segment is the degree-1 case.
 * @internal
 */
export function bernsteinCurve(controls: readonly Vector3[], weights?: readonly number[]): CurveEval {
    const ctrl = controls.map((p, i) => homOf(p, weights ? weights[i] : 1));
    const node = (c: Hom[], t0: number, t1: number): CurveNode => ({
        t0, t1, box: homBox(c),
        split: () => {
            const [l, r] = homSplit(c, 0.5);
            const m = (t0 + t1) / 2;
            return [node(l, t0, m), node(r, m, t1)];
        },
    });
    return {
        point: (t) => homPoint(ctrl, t),
        deriv: (t) => homDeriv(ctrl, t),
        nodes: () => [node(ctrl, 0, 1)],
        scale: boxDiag(homBox(ctrl)),
        form: { kind: 'bernstein', ctrl, line: controls.length === 2 && !weights },
    };
}

/** @internal */
export function arcCurve(arc: ArcCurve): CurveEval {
    const bin = new Vector3().crossVectors(arc.normal, arc.refAxis);
    const at = (t: number) => {
        const a = arc.startAngle + t * arc.sweepAngle;
        return arc.center.clone()
            .addScaledVector(arc.refAxis, arc.radius * Math.cos(a))
            .addScaledVector(bin, arc.radius * Math.sin(a));
    };
    const node = (t0: number, t1: number): CurveNode => {
        const a = at(t0), b = at(t1);
        const half = Math.abs((t1 - t0) * arc.sweepAngle) / 2;
        const sag = arc.radius * (1 - Math.cos(half));
        return {
            t0, t1, box: padBox(boxOfVectors([a, b]), sag),
            split: () => {
                const m = (t0 + t1) / 2;
                return [node(t0, m), node(m, t1)];
            },
        };
    };
    // Chord + sagitta bounds a piece of at most a quarter turn.
    const pieces = Math.max(1, Math.ceil(Math.abs(arc.sweepAngle) / (Math.PI / 2)));
    return {
        point: at,
        deriv: (t) => {
            const a = arc.startAngle + t * arc.sweepAngle;
            return new Vector3()
                .addScaledVector(arc.refAxis, -Math.sin(a))
                .addScaledVector(bin, Math.cos(a))
                .multiplyScalar(arc.radius * arc.sweepAngle);
        },
        nodes: () => Array.from({ length: pieces }, (_, i) => node(i / pieces, (i + 1) / pieces)),
        scale: boxDiag(Array.from({ length: pieces }, (_, i) => node(i / pieces, (i + 1) / pieces).box)
            .reduce((acc, b) => hullBoxes(acc, b))),
        form: { kind: 'arc', arc },
    };
}

/**
 * ADR-107 — an ellipse arc. A piece of at most a quarter turn lies within
 * `a·(1 − cos(Δθ/2))` of its chord (`a` the major radius: the image of the
 * unit circle's sagitta under a map that stretches no length by more than
 * `a`), so the chord box padded by that bound encloses it.
 * @internal
 */
export function ellipseCurve(e: EllipseCurve): CurveEval {
    const a = ellipseMajorRadius(e);
    const node = (t0: number, t1: number): CurveNode => {
        const half = Math.abs((t1 - t0) * e.sweepAngle) / 2;
        const sag = a * (1 - Math.cos(half));
        return {
            t0, t1, box: padBox(boxOfVectors([pointOnEllipse(e, t0), pointOnEllipse(e, t1)]), sag),
            split: () => {
                const m = (t0 + t1) / 2;
                return [node(t0, m), node(m, t1)];
            },
        };
    };
    const pieces = Math.max(1, Math.ceil(Math.abs(e.sweepAngle) / (Math.PI / 2)));
    return {
        point: (t) => pointOnEllipse(e, t),
        deriv: (t) => ellipseDerivative(e, t),
        nodes: () => Array.from({ length: pieces }, (_, i) => node(i / pieces, (i + 1) / pieces)),
        scale: boxDiag(Array.from({ length: pieces }, (_, i) => node(i / pieces, (i + 1) / pieces).box)
            .reduce((acc, b) => hullBoxes(acc, b))),
        form: { kind: 'ellipse', ellipse: e },
    };
}

// ─── Surfaces ────────────────────────────────────────────────────────

/**
 * A node of a surface's subdivision.
 * @internal
 */
export interface SurfNode {
    u0: number;
    u1: number;
    v0: number;
    v1: number;
    box: Box3;
    split(): SurfNode[];
}

/**
 * A surface over `[u0, u1] × [v0, v1]`.
 * @internal
 */
export interface SurfaceEval {
    u0: number;
    u1: number;
    v0: number;
    v1: number;
    /** `u0` and `u1` are one ruling. */
    closedU: boolean;
    point(u: number, v: number): Vector3;
    partials(u: number, v: number): { su: Vector3; sv: Vector3 };
    /**
     * `point(u, v)` written into `out` (and returned), allocating nothing,
     * where the surface can; read through `surfacePointInto` (`SurfaceEvalInto.ts`).
     */
    pointInto?(u: number, v: number, out: Vector3): Vector3;
    /** `partials(u, v)` written into `su` and `sv`; read through `surfacePartialsInto`. */
    partialsInto?(u: number, v: number, su: Vector3, sv: Vector3): void;
    nodes(): SurfNode[];
    /** AABB diagonal of a sample of the surface. */
    scale: number;
}

/** AABB diagonal of an `n × n` sample of `point` over the domain. */
function sampledScale(
    point: (u: number, v: number) => Vector3, u0: number, u1: number, v0: number, v1: number, n = 8,
): number {
    const b = emptyBox();
    for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= n; j++) {
            const p = point(u0 + ((u1 - u0) * i) / n, v0 + ((v1 - v0) * j) / n);
            addToBox(b, p.x, p.y, p.z);
        }
    }
    return boxDiag(b);
}

/**
 * Box of `f` over `[a0, a1] × [b0, b1]` from an `na × nb` sample, widened
 * by the bilinear-interpolation error bound with second derivatives from
 * the samples' second differences (doubled), plus a rounding floor.
 */
function sampledBox(
    f: (a: number, b: number) => Vector3,
    a0: number, a1: number, b0: number, b1: number,
    na: number, nb: number, floor: number,
): Box3 {
    const pts: Vector3[][] = [];
    const box = emptyBox();
    for (let i = 0; i <= na; i++) {
        const row: Vector3[] = [];
        for (let j = 0; j <= nb; j++) {
            const p = f(a0 + ((a1 - a0) * i) / na, b0 + ((b1 - b0) * j) / nb);
            addToBox(box, p.x, p.y, p.z);
            row.push(p);
        }
        pts.push(row);
    }
    let daa = 0, dbb = 0;
    const tmp = new Vector3();
    for (let i = 1; i < na; i++) {
        for (let j = 0; j <= nb; j++) {
            daa = Math.max(daa, tmp.copy(pts[i - 1][j]).addScaledVector(pts[i][j], -2).add(pts[i + 1][j]).length());
        }
    }
    for (let i = 0; i <= na; i++) {
        for (let j = 1; j < nb; j++) {
            dbb = Math.max(dbb, tmp.copy(pts[i][j - 1]).addScaledVector(pts[i][j], -2).add(pts[i][j + 1]).length());
        }
    }
    // A second difference over spacing δ is `δ²·f''`; the bound is
    // `δ²·|f''| / 8`, doubled for the estimate.
    const pad = 2 * (daa / 8 + dbb / 8) + floor;
    return padBox(box, pad);
}

/** Box of a rail curve over `[u0, u1]`. */
function railBox(c: RailCurveValue, u0: number, u1: number): Box3 {
    if (c.type === 'segment') return boxOfVectors([railPoint(c, u0), railPoint(c, u1)]);
    if (c.type === 'arc') {
        const half = Math.abs((u1 - u0) * c.sweepAngle) / 2;
        const sag = c.radius * (1 - Math.cos(Math.min(half, Math.PI / 2)));
        // Above a half turn the chord box is not enough; take the circle's box.
        if (half > Math.PI / 2) return padBox(boxOfVectors([c.center]), c.radius);
        return padBox(boxOfVectors([railPoint(c, u0), railPoint(c, u1)]), sag);
    }
    if (c.type === 'ellipse') {
        // ADR-107 — the arc's bound with the major semi-axis: the image of
        // a circular piece of sag `1 − cos(half)` lies within `a` times it
        // of the image chord.
        const a = ellipseMajorRadius(c);
        const half = Math.abs((u1 - u0) * c.sweepAngle) / 2;
        if (half > Math.PI / 2) return padBox(boxOfVectors([c.center]), a);
        return padBox(boxOfVectors([railPoint(c, u0), railPoint(c, u1)]), a * (1 - Math.cos(half)));
    }
    if (c.type === 'trim-rim' || c.type === 'patch-intersection') return sampledRailBox(c, u0, u1);
    return homBox(subBezier(c, u0, u1));
}

/**
 * ADR-108 K4 — a box holding a trim rim over `[u0, u1]`: the box of 17
 * samples padded by the longest chord between neighbors (a curve between
 * two samples stays within half its length of either, and its length is
 * within a few per cent of the chord at this density).
 */
function sampledRailBox(c: RailCurveValue, u0: number, u1: number): Box3 {
    const pts: Vector3[] = [];
    for (let i = 0; i <= 16; i++) pts.push(railPoint(c, u0 + ((u1 - u0) * i) / 16));
    let chord = 0;
    for (let i = 0; i + 1 < pts.length; i++) chord = Math.max(chord, pts[i].distanceTo(pts[i + 1]));
    return padBox(boxOfVectors(pts), chord);
}

function subBezier(
    c: Extract<RailCurveValue, { controls: readonly Vector3[] }>,
    u0: number,
    u1: number,
): Hom[] {
    const weights = 'weights' in c ? c.weights : null;
    let ctrl: Hom[] = c.controls.map((p, i) => homOf(p, weights ? weights[i] : 1));
    if (u1 < 1) ctrl = homSplit(ctrl, u1)[0];
    if (u0 > 0) ctrl = homSplit(ctrl, u0 / u1)[1];
    return ctrl;
}

/** Nodes of a rail pair whose rail boxes are given by `rb`. */
function railPairNodes(
    rb: (u0: number, u1: number) => [Box3, Box3],
    u0: number, u1: number, v0: number, v1: number,
): SurfNode {
    const [a, b] = rb(u0, u1);
    const box = hullBoxes(blendBoxes(a, 1 - v0, b, v0), blendBoxes(a, 1 - v1, b, v1));
    return {
        u0, u1, v0, v1, box,
        split: () => {
            // Split the longer side in world terms: the ruling length
            // against the rails' extent.
            const ruling = Math.max(boxDiag(a), boxDiag(b)) < (v1 - v0) * boxDiag(hullBoxes(a, b));
            if (ruling) {
                const m = (v0 + v1) / 2;
                return [railPairNodes(rb, u0, u1, v0, m), railPairNodes(rb, u0, u1, m, v1)];
            }
            const m = (u0 + u1) / 2;
            return [railPairNodes(rb, u0, m, v0, v1), railPairNodes(rb, m, u1, v0, v1)];
        },
    };
}

/**
 * A rail pair carried by value: `S(u, v) = (1 − v)·A(u) + v·B(u)`.
 * @internal
 */
export function railPairSurface(rails: RailPairValue, closedU: boolean): SurfaceEval {
    const point = (u: number, v: number) => railPairPoint(rails, u, v);
    const quarterTurns = Math.max(
        ...[rails.railA, rails.railB].map((c) => (c.type === 'arc' || c.type === 'ellipse' ? Math.abs(c.sweepAngle) : 0)),
    );
    const pieces = Math.max(1, Math.ceil(quarterTurns / (Math.PI / 2)));
    const rb = (u0: number, u1: number): [Box3, Box3] => [railBox(rails.railA, u0, u1), railBox(rails.railB, u0, u1)];
    return {
        u0: 0, u1: 1, v0: 0, v1: 1, closedU, point,
        partials: (u, v) => railPairPartials(rails, u, v),
        ...closedFormReadsInto(rails), // a cylinder or cone's rails read with no allocation (`RailPairEvalInto`)
        nodes: () => Array.from({ length: pieces }, (_, i) => railPairNodes(rb, i / pieces, (i + 1) / pieces, 0, 1)),
        // Two straight rails span a bilinear patch, every point of which is a convex blend of the corners: their box is the samples' box.
        scale: rails.railA.type === 'segment' && rails.railB.type === 'segment'
            ? sampledScale(point, 0, 1, 0, 1, 1)
            : sampledScale(point, 0, 1, 0, 1),
    };
}

/**
 * `f` with its last {@link KEPT_READS} results kept by argument, each
 * handed out as a copy. `f` must give the same point for the same
 * argument (a rail read through its half-edge, while the face is read).
 */
function recentReadsKept(f: (u: number) => Vector3): (u: number) => Vector3 {
    const us = new Float64Array(KEPT_READS).fill(NaN);
    const ps: Array<Vector3 | null> = new Array(KEPT_READS).fill(null);
    let next = 0;
    return (u) => {
        for (let i = 0; i < KEPT_READS; i++) if (Object.is(us[i], u) && ps[i]) return ps[i]!.clone();
        const p = f(u);
        us[next] = u; ps[next] = p.clone();
        next = (next + 1) % KEPT_READS;
        return p;
    };
}

/** `u` taken into `[0, 1)` by whole turns. */
function wrapUnit(u: number): number {
    return u - Math.floor(u); // exact inside [0, 1)
}

/** Rail reads {@link recentReadsKept} keeps: the point and the two finite-difference reads around it. */
const KEPT_READS = 4;

/**
 * A rail pair known only through point evaluators of its two rails at the
 * surface `u` (a rail kind the by-value form does not carry). Rail
 * derivatives are central finite differences of the evaluators, or registered.
 * @internal
 */
export function sampledRailPairSurface(
    a: (u: number) => Vector3,
    b: (u: number) => Vector3,
    closedU: boolean,
): SurfaceEval {
    // A solve reads the point and the partials at one `u`: the rails' recent reads are kept, so the second costs
    // nothing; a rail read through a half-edge can be a Newton solve each (`patch-intersection`: NIST CTC 02 rc's
    // carve, 2026-11-16), and one that knows its tangent (`railDerivativeOf`) is not differenced.
    const da = railDerivativeOf(a), db = railDerivativeOf(b);
    a = recentReadsKept(a);
    b = recentReadsKept(b);
    const point = (u: number, v: number) => a(u).multiplyScalar(1 - v).addScaledVector(b(u), v);
    const scale = sampledScale(point, 0, 1, 0, 1);
    const floor = 64 * FLOAT64_EPSILON * scale;
    // On a closed band the difference runs across the seam (a solve's `u`
    // runs freely there, `newtonCurveSurface`): clamped, a `u` past the end
    // differenced backwards over the whole overshoot, or by 0/0 at `1 + h`.
    const d = (f: (u: number) => Vector3, u: number) => {
        const h = FD_STEP;
        if (closedU) return f(wrapUnit(u + h)).sub(f(wrapUnit(u - h))).divideScalar(2 * h);
        const lo = Math.max(0, u - h), hi = Math.min(1, u + h);
        return f(hi).sub(f(lo)).divideScalar(hi - lo);
    };
    const rb = (u0: number, u1: number): [Box3, Box3] => [
        sampledBox((x) => a(x), u0, u1, 0, 0, 8, 1, floor),
        sampledBox((x) => b(x), u0, u1, 0, 0, 8, 1, floor),
    ];
    return {
        u0: 0, u1: 1, v0: 0, v1: 1, closedU,
        point,
        partials: (u, v) => ({
            su: (da ? da(u) : d(a, u)).multiplyScalar(1 - v).addScaledVector(db ? db(u) : d(b, u), v),
            sv: b(u).sub(a(u)),
        }),
        nodes: () => [0, 1, 2, 3].map((i) => railPairNodes(rb, i / 4, (i + 1) / 4, 0, 1)),
        scale,
    };
}

/** Halves of a homogeneous `(du + 1) × (dv + 1)` net at the middle of u (rows) or v (columns). */
function patchSplit(H: readonly Hom[], dir: 'u' | 'v', du = 3, dv = 3): [Hom[], Hom[]] {
    const nu = du + 1, nv = dv + 1;
    const left: Hom[] = new Array(nu * nv), right: Hom[] = new Array(nu * nv);
    const [lines, along] = dir === 'u' ? [nv, nu] : [nu, nv];
    for (let k = 0; k < lines; k++) {
        const line: Hom[] = [];
        for (let m = 0; m < along; m++) line.push(H[dir === 'u' ? m * nv + k : k * nv + m]);
        const [l, r] = homSplit(line, 0.5);
        for (let m = 0; m < along; m++) {
            const idx = dir === 'u' ? m * nv + k : k * nv + m;
            left[idx] = l[m];
            right[idx] = r[m];
        }
    }
    return [left, right];
}

/**
 * One rational Bézier patch of a {@link patchSurface}, and where it sits in the global domain.
 * Bicubic (4 × 4, row-major along u) unless `degreeU` / `degreeV` say otherwise (ADR-127).
 * @internal
 */
export interface PatchPiece {
    controls: readonly Vector3[];
    weights: readonly number[];
    degreeU?: number;
    degreeV?: number;
    u0: number;
    u1: number;
    v0: number;
    v1: number;
}

/**
 * A grid of rational Bézier patches (one patch, or a decomposed NURBS
 * surface), each mapped onto its rectangle of the global domain.
 * @internal
 */
export function patchSurface(pieces: readonly PatchPiece[]): SurfaceEval {
    const nets = pieces.map((p) => p.controls.map((c, i) => homOf(c, p.weights[i])));
    const u0 = Math.min(...pieces.map((p) => p.u0)), u1 = Math.max(...pieces.map((p) => p.u1));
    const v0 = Math.min(...pieces.map((p) => p.v0)), v1 = Math.max(...pieces.map((p) => p.v1));
    const locate = patchLocator(pieces);
    // The last full evaluation, kept: a solve reads the point and then the
    // partials at the same `(u, v)` (Newton, the projection's step). Copies
    // are handed out, so a caller that changes what it was given changes
    // nothing here. A point alone is read without the partials, and the
    // `…Into` reads write into the caller's vectors: this evaluator is the
    // kernel's most called, and a new vector a call was most of its cost.
    let lastU = NaN, lastV = NaN, lastK = 0;
    const lp = new Vector3(), lsu = new Vector3(), lsv = new Vector3();
    const local = (u: number, v: number): number => {
        // The pieces tile the domain: inside one strictly, no other holds it.
        const q = pieces[lastK];
        if (u > q.u0 && u < q.u1 && v > q.v0 && v < q.v1) return lastK;
        return (lastK = locate(u, v));
    };
    const evalAt = (u: number, v: number): void => {
        if (Object.is(u, lastU) && Object.is(v, lastV)) return;
        const k = local(u, v);
        const p = pieces[k];
        const lu = (u - p.u0) / (p.u1 - p.u0), lv = (v - p.v0) / (p.v1 - p.v0);
        patchEvalInto(nets[k], lu, lv, p.degreeU ?? 3, p.degreeV ?? 3, lp, lsu, lsv);
        lsu.divideScalar(p.u1 - p.u0);
        lsv.divideScalar(p.v1 - p.v0);
        lastU = u; lastV = v;
    };
    const pointInto = (u: number, v: number, out: Vector3): Vector3 => {
        if (Object.is(u, lastU) && Object.is(v, lastV)) return out.copy(lp);
        const k = local(u, v);
        const p = pieces[k];
        const lu = (u - p.u0) / (p.u1 - p.u0), lv = (v - p.v0) / (p.v1 - p.v0);
        return patchPointInto(nets[k], lu, lv, p.degreeU ?? 3, p.degreeV ?? 3, out);
    };
    const point = (u: number, v: number): Vector3 => pointInto(u, v, new Vector3());
    const node = (H: Hom[], a0: number, a1: number, b0: number, b1: number, du: number, dv: number): SurfNode => ({
        u0: a0, u1: a1, v0: b0, v1: b1, box: homBox(H),
        split: () => {
            // Split across the longer direction of the sub-net.
            const [lu, lv] = netExtents(H, du, dv);
            if (lu >= lv) {
                const [l, r] = patchSplit(H, 'u', du, dv);
                const m = (a0 + a1) / 2;
                return [node(l, a0, m, b0, b1, du, dv), node(r, m, a1, b0, b1, du, dv)];
            }
            const [l, r] = patchSplit(H, 'v', du, dv);
            const m = (b0 + b1) / 2;
            return [node(l, a0, a1, b0, m, du, dv), node(r, a0, a1, m, b1, du, dv)];
        },
    });
    return {
        u0, u1, v0, v1, closedU: false,
        point,
        partials: (u, v) => { evalAt(u, v); return { su: lsu.clone(), sv: lsv.clone() }; },
        pointInto,
        partialsInto: (u, v, su, sv) => { evalAt(u, v); su.copy(lsu); sv.copy(lsv); },
        nodes: () => pieces.map((p, k) => node(nets[k], p.u0, p.u1, p.v0, p.v1, p.degreeU ?? 3, p.degreeV ?? 3)),
        scale: sampledScale(point, u0, u1, v0, v1),
    };
}

/**
 * A surface known through its point evaluator alone. Partials are central
 * finite differences (one-sided at the domain's edges); boxes are the
 * sampled bound of {@link sampledBox}. Used for the tangent-developable
 * kind (whose `S_s` the caller supplies exactly) and for an offset
 * surface that is not itself a rail pair.
 * @internal
 */
export function sampledSurface(
    point: (u: number, v: number) => Vector3,
    domain: { u0: number; u1: number; v0: number; v1: number },
    opts: { closedU?: boolean; sv?: (u: number, v: number) => Vector3; linearInV?: boolean } = {},
): SurfaceEval {
    const { u0, u1, v0, v1 } = domain;
    const scale = sampledScale(point, u0, u1, v0, v1);
    const floor = 64 * FLOAT64_EPSILON * scale;
    const hu = FD_STEP * (u1 - u0), hv = FD_STEP * (v1 - v0);
    const wrap = (u: number) => (u >= u0 && u < u1 ? u : u0 + (u1 - u0) * wrapUnit((u - u0) / (u1 - u0)));
    const diff = (u: number, v: number, dir: 'u' | 'v') => {
        // Across the seam on a closed band (see `sampledRailPairSurface`).
        if (dir === 'u' && opts.closedU) return point(wrap(u + hu), v).sub(point(wrap(u - hu), v)).divideScalar(2 * hu);
        const [lo, hi, h] = dir === 'u' ? [u0, u1, hu] : [v0, v1, hv];
        const x = dir === 'u' ? u : v;
        const a = Math.max(lo, x - h), b = Math.min(hi, x + h);
        const pa = dir === 'u' ? point(a, v) : point(u, a);
        const pb = dir === 'u' ? point(b, v) : point(u, b);
        return pb.sub(pa).divideScalar(b - a);
    };
    const node = (a0: number, a1: number, b0: number, b1: number): SurfNode => ({
        u0: a0, u1: a1, v0: b0, v1: b1,
        box: sampledBox(point, a0, a1, b0, b1, 6, opts.linearInV ? 1 : 6, floor),
        split: () => {
            // Through the middle, both ways (a chord alone reads zero
            // across a piece that closes on itself).
            const um = (a0 + a1) / 2, vm = (b0 + b1) / 2, c = point(um, vm);
            const pu = point(a0, vm).distanceTo(c) + c.distanceTo(point(a1, vm));
            const pv = point(um, b0).distanceTo(c) + c.distanceTo(point(um, b1));
            if (pu >= pv) {
                const m = (a0 + a1) / 2;
                return [node(a0, m, b0, b1), node(m, a1, b0, b1)];
            }
            const m = (b0 + b1) / 2;
            return [node(a0, a1, b0, m), node(a0, a1, m, b1)];
        },
    });
    return {
        u0, u1, v0, v1, closedU: !!opts.closedU,
        point,
        partials: (u, v) => ({ su: diff(u, v, 'u'), sv: opts.sv ? opts.sv(u, v) : diff(u, v, 'v') }),
        nodes: () => [0, 1, 2, 3].map((i) => node(u0 + ((u1 - u0) * i) / 4, u0 + ((u1 - u0) * (i + 1)) / 4, v0, v1)),
        scale,
    };
}

/**
 * `S + d·N`, `N` the unit front normal `(S_u × S_v)/|…|` of `base`.
 * @internal
 */
export function offsetSurface(base: SurfaceEval, d: number): SurfaceEval {
    const point = (u: number, v: number) => {
        const { su, sv } = base.partials(u, v);
        const n = su.cross(sv);
        const len = n.length();
        const p = base.point(u, v);
        return len > 0 ? p.addScaledVector(n, d / len) : p;
    };
    return sampledSurface(point, base, { closedU: base.closedU });
}

// ─── Newton on C(t) − S(u, v) ────────────────────────────────────────

/**
 * A converged point of curve and surface.
 * @internal
 */
export interface CurveSurfacePoint {
    t: number;
    u: number;
    v: number;
    point: Vector3;
    /** `|C(t) − S(u, v)|`. */
    residual: number;
    /** `|ĉ′ · n̂|`, the sine of the crossing angle. */
    sin: number;
    tangent: boolean;
}

/**
 * The crossing sine at a converged point.
 * @internal
 */
export function crossingSin(curve: CurveEval, surf: SurfaceEval, t: number, u: number, v: number): number {
    const d = curve.deriv(t);
    const { su, sv } = surf.partials(u, v);
    const n = su.cross(sv);
    const dl = d.length(), nl = n.length();
    if (!(dl > 0) || !(nl > 0)) return 0;
    return Math.abs(d.dot(n)) / (dl * nl);
}

/**
 * Damped Newton (Levenberg–Marquardt when the Jacobian is singular) on
 * `F(t, u, v) = C(t) − S(u, v)`, kept inside the domains widened by a
 * small slack; on a closed band `u` runs freely and is wrapped at the end.
 * @internal
 */
export function newtonCurveSurface(
    curve: CurveEval,
    surf: SurfaceEval,
    t0: number,
    u0: number,
    v0: number,
    scale: number,
): { t: number; u: number; v: number; residual: number } {
    let t = t0, u = u0, v = v0;
    const clampT = (x: number) => Math.min(1, Math.max(0, x));
    const clampU = (x: number) => (surf.closedU ? x : Math.min(surf.u1, Math.max(surf.u0, x)));
    const clampV = (x: number) => Math.min(surf.v1, Math.max(surf.v0, x));
    const F = (tt: number, uu: number, vv: number) => curve.point(tt).sub(surf.point(uu, vv));
    let f = F(t, u, v);
    let r = f.length();
    const stop = 4 * FLOAT64_EPSILON * scale;
    let lambda = 0;
    // The Jacobian `[c, −S_u, −S_v]`, its normal equations and the step,
    // in scratch arrays: one solve runs this loop millions of times.
    const J = new Float64Array(9), JtJ = new Float64Array(9), A = new Float64Array(9);
    const g = new Float64Array(3), Jtg = new Float64Array(3), dx = new Float64Array(3);
    for (let it = 0; it < 80 && r > stop; it++) {
        const c = curve.deriv(t);
        const { su, sv } = surf.partials(u, v);
        J[0] = c.x; J[1] = -su.x; J[2] = -sv.x;
        J[3] = c.y; J[4] = -su.y; J[5] = -sv.y;
        J[6] = c.z; J[7] = -su.z; J[8] = -sv.z;
        g[0] = -f.x; g[1] = -f.y; g[2] = -f.z;
        // Normal equations with damping: (JᵀJ + λ·diag(JᵀJ)) dx = Jᵀg.
        for (let i = 0; i < 3; i++) {
            for (let j = 0; j < 3; j++) JtJ[3 * i + j] = J[i] * J[j] + J[3 + i] * J[3 + j] + J[6 + i] * J[6 + j];
            Jtg[i] = J[i] * g[0] + J[3 + i] * g[1] + J[6 + i] * g[2];
        }
        let moved = false;
        for (let k = 0; k < 12; k++) {
            for (let i = 0; i < 9; i++) A[i] = i % 4 === 0 ? JtJ[i] * (1 + lambda) + TINY : JtJ[i];
            const solved = lambda === 0 ? solve3(J, g, dx) || solve3(A, Jtg, dx) : solve3(A, Jtg, dx);
            if (!solved) { lambda = lambda === 0 ? DAMPING : lambda * 10; continue; }
            const nt = clampT(t + dx[0]), nu = clampU(u + dx[1]), nv = clampV(v + dx[2]);
            const nf = F(nt, nu, nv);
            const nr = nf.length();
            if (nr < r) {
                t = nt; u = nu; v = nv; f = nf;
                moved = Math.abs(r - nr) > 0;
                r = nr;
                lambda = lambda / 10 < DAMPING * DAMPING ? 0 : lambda / 10;
                break;
            }
            lambda = lambda === 0 ? DAMPING : lambda * 10;
        }
        if (!moved) break;
    }
    if (surf.closedU) u = surf.u0 + (((u - surf.u0) % (surf.u1 - surf.u0)) + (surf.u1 - surf.u0)) % (surf.u1 - surf.u0);
    return { t, u, v, residual: r };
}

// ─── Projection ──────────────────────────────────────────────────────

export { projectFromCoarseSeed, projectToSurface } from './SurfaceProjection';

// ─── Closed form: curve × plane ──────────────────────────────────────

/**
 * One root of a closed-form or Bernstein solve, in the curve's `t`.
 * @internal
 */
export interface CurveRoot {
    t: number;
    touch: boolean;
}

/**
 * A Bernstein (polynomial or rational) curve against the plane
 * `n·x = d` (`n` unit): the roots of the signed-distance numerator
 * `Σ B_i(t)·w_i·(n·P_i − d)`. `overlap` when every control point is
 * within `tol` of the plane (the whole curve lies in it). `exhausted`
 * reports a root search that ran out of budget.
 * @internal
 */
export function curvePlaneRoots(
    curve: CurveEval,
    n: Vector3,
    d: number,
    tol: number,
): { roots: CurveRoot[]; overlap: boolean; exhausted: boolean } {
    if (curve.form.kind === 'arc') return { ...arcPlaneRoots(curve.form.arc, n, d, tol), exhausted: false };
    if (curve.form.kind === 'ellipse') {
        // ADR-107 — `n·C − d + cos θ·n·U + sin θ·n·V = 0`, closed form.
        const e = curve.form.ellipse;
        const r = intersectPlaneEllipse(e, n, d, tol);
        if (r === 'in-plane') return { roots: [], overlap: true, exhausted: false };
        const A = n.dot(e.axisU), B = n.dot(e.axisV), K = n.dot(e.center) - d;
        const touch = Math.hypot(A, B) - Math.abs(K) <= tol; // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
        return { roots: r.map((t) => ({ t, touch })), overlap: false, exhausted: false };
    }
    const ctrl = curve.form.ctrl;
    let maxW = 0, maxDist = 0;
    const c = ctrl.map((h) => {
        const w = h[3];
        maxW = Math.max(maxW, w);
        const dist = (n.x * h[0] + n.y * h[1] + n.z * h[2]) / w - d;
        maxDist = Math.max(maxDist, Math.abs(dist));
        return w * dist;
    });
    if (maxDist <= tol) return { roots: [], overlap: true, exhausted: false };
    const { roots, exhausted } = bernsteinRoots(c, tol * maxW);
    return { roots: roots.map((r) => ({ t: r.s, touch: r.touch })), overlap: false, exhausted };
}

/**
 * An arc against the plane `n·x = d`: `a·cos θ + b·sin θ + c = 0` with
 * `a = R·n·ref`, `b = R·n·bin`, `c = n·center − d`. At most two points,
 * one tangent touch when the circle reaches the plane only within `tol`,
 * or the whole arc (`overlap`) when it lies in the plane.
 * @internal
 */
export function arcPlaneRoots(arc: ArcCurve, n: Vector3, d: number, tol: number): { roots: CurveRoot[]; overlap: boolean } {
    const bin = new Vector3().crossVectors(arc.normal, arc.refAxis);
    const a = arc.radius * n.dot(arc.refAxis);
    const b = arc.radius * n.dot(bin);
    const c = n.dot(arc.center) - d;
    const rho = Math.hypot(a, b); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
    if (rho <= tol) return { roots: [], overlap: Math.abs(c) <= tol };
    if (Math.abs(c) > rho + tol) return { roots: [], overlap: false };
    const phi = Math.atan2(b, a);
    const thetas: Array<{ th: number; touch: boolean }> = [];
    if (rho - Math.abs(c) <= tol) {
        // The circle reaches the plane only at its extreme point.
        thetas.push({ th: c < 0 ? phi : phi + Math.PI, touch: true });
    } else {
        const al = Math.acos(-c / rho);
        thetas.push({ th: phi + al, touch: false }, { th: phi - al, touch: false });
    }
    const roots: CurveRoot[] = [];
    for (const { th, touch } of thetas) {
        const t = arcParamOfAngle(arc, th);
        if (t !== null) roots.push({ t, touch });
    }
    roots.sort((p, q) => p.t - q.t);
    return { roots, overlap: false };
}

/**
 * The arc parameter of angle `th` (any branch), or `null` outside the sweep.
 * @internal
 */
export function arcParamOfAngle(arc: ArcCurve, th: number): number | null {
    const TWO_PI = 2 * Math.PI;
    const sw = arc.sweepAngle;
    let dlt = (th - arc.startAngle) % TWO_PI;
    if (sw >= 0) { if (dlt < 0) dlt += TWO_PI; } else if (dlt > 0) dlt -= TWO_PI;
    const slack = PARAM_SLACK;
    let t = dlt / sw;
    if (t > 1 + slack) {
        // Just before the start, read the other way round.
        const alt = (dlt - Math.sign(sw) * TWO_PI) / sw;
        if (alt >= -slack) t = alt;
    }
    if (t < -slack || t > 1 + slack) return null;
    return Math.min(1, Math.max(0, t));
}

// ─── Closed form: line × right circular cylinder / cone ──────────────

/**
 * A right circular cylinder or cone around the axis through `base`
 * along unit `axis`: the radius at height `z = (x − base)·axis` is
 * `r0 + k·z` (`k = 0` for a cylinder). `height` is rail B's height, so
 * the surface's `v` is `z / height`.
 * @internal
 */
export interface QuadricOfRevolution {
    base: Vector3;
    axis: Vector3;
    r0: number;
    k: number;
    height: number;
}

/**
 * A root of the line–quadric solve, or the ruling the line lies on.
 * @internal
 */
export interface LineQuadricResult {
    roots: CurveRoot[];
    /** The line runs along a generator: the `t` range where `0 ≤ v ≤ 1`. */
    overlap: [number, number] | null;
}

/**
 * The line `O + t·D` against a {@link QuadricOfRevolution}:
 * `|W + t·D⊥|² − (r0 + k·(z0 + t·dz))² = 0`, solved in closed form
 * (stable quadratic). A double root, or a vertex within `tol` of the
 * surface, is one tangent touch. A line along a generator returns the
 * generator's `t` range.
 * @internal
 */
export function lineQuadricRoots(
    O: Vector3, D: Vector3, q: QuadricOfRevolution, tol: number,
): LineQuadricResult {
    const w0 = O.clone().sub(q.base);
    const z0 = w0.dot(q.axis), dz = D.dot(q.axis);
    const W = w0.clone().addScaledVector(q.axis, -z0);
    const Dp = D.clone().addScaledVector(q.axis, -dz);
    const r0 = q.r0 + q.k * z0, dr = q.k * dz;
    const A = Dp.dot(Dp) - dr * dr;
    const B = 2 * (W.dot(Dp) - r0 * dr);
    const C = W.dot(W) - r0 * r0;
    const D2 = D.dot(D);
    const slope = Math.sqrt(1 + q.k * q.k);
    const distAt = (t: number) => {
        const p = W.clone().addScaledVector(Dp, t);
        return Math.abs(p.length() - (r0 + t * dr)) / slope;
    };
    if (Math.abs(A) <= DEGENERATE_REL * D2) {
        // D runs along a generator direction (or the cylinder's axis).
        if (Math.abs(B) <= DEGENERATE_REL * Math.sqrt(D2) * (Math.abs(r0) + W.length() + TINY)) {
            if (distAt(0) <= tol) {
                // On the surface: a generator. Its v-range [0, 1] in t.
                if (Math.abs(dz) <= DEGENERATE_REL * Math.sqrt(D2)) return { roots: [], overlap: null };
                const ta = (0 - z0) / dz, tb = (q.height - z0) / dz;
                return { roots: [], overlap: [Math.min(ta, tb), Math.max(ta, tb)] };
            }
            return { roots: [], overlap: null };
        }
        return { roots: [{ t: -C / B, touch: false }], overlap: null };
    }
    const disc = B * B - 4 * A * C;
    if (disc < 0) {
        const t = -B / (2 * A);
        return { roots: distAt(t) <= tol ? [{ t, touch: true }] : [], overlap: null };
    }
    const sq = Math.sqrt(disc);
    const qq = -0.5 * (B + (B >= 0 ? sq : -sq));
    const t1 = qq / A;
    const t2 = qq !== 0 ? C / qq : t1;
    const mid = (t1 + t2) / 2;
    if (distAt(mid) <= tol) return { roots: [{ t: mid, touch: true }], overlap: null };
    return { roots: [{ t: Math.min(t1, t2), touch: false }, { t: Math.max(t1, t2), touch: false }], overlap: null };
}

// ─── One equation in u: line × rail pair ─────────────────────────────

/**
 * What a line against a rail pair produced: candidate rulings `u` where
 * the line meets the ruling (`meets`), and rulings the line runs along.
 * @internal
 */
export interface LineRailPairResult {
    meets: Array<{ u: number; touch: boolean }>;
    alongRuling: number[];
    /** `f` vanished at every sample: the line meets every ruling (it lies
     * on a straight section, or passes through a common point). */
    degenerate: boolean;
}

/**
 * The line `O + t·D` against `S(u, v) = (1 − v)·A(u) + v·B(u)`. It meets
 * ruling `u` exactly when the two lines are coplanar:
 *
 *     f(u) = (A(u) − O) · (D̂ × Ŵ(u)) = 0,   W = B − A
 *
 * (normalized by `|D|·|W|` so it is continuous and dimensioned as a
 * length). `f` is sampled at `n + 1` rulings; each sign change is
 * bisected to rounding, and each sampled local minimum of `|f|` within
 * `tol` is refined as a candidate touch. A ruling parallel to the line
 * and within `tol` of it is reported in `alongRuling`.
 * @internal
 */
export function lineRailPairRoots(
    O: Vector3, D: Vector3,
    a: (u: number) => Vector3, b: (u: number) => Vector3,
    n: number, tol: number,
): LineRailPairResult {
    const Dn = D.clone().normalize();
    const f = (u: number): number => {
        const A = a(u);
        const Wv = b(u).sub(A);
        const wl = Wv.length();
        if (!(wl > 0)) return A.sub(O).cross(Dn).length();
        return A.sub(O).dot(Dn.clone().cross(Wv)) / wl;
    };
    const us: number[] = [], fs: number[] = [];
    for (let i = 0; i <= n; i++) { us.push(i / n); fs.push(f(i / n)); }
    if (fs.every((x) => Math.abs(x) <= tol)) return { meets: [], alongRuling: [], degenerate: true };
    const meets: Array<{ u: number; touch: boolean }> = [];
    for (let i = 0; i < n; i++) {
        if (fs[i] === 0) meets.push({ u: us[i], touch: false });
        else if (fs[i] * fs[i + 1] < 0) meets.push({ u: bisectRoot(f, us[i], us[i + 1]), touch: false });
    }
    if (fs[n] === 0) meets.push({ u: 1, touch: false });
    for (let i = 0; i <= n; i++) {
        const l = i > 0 ? Math.abs(fs[i - 1]) : Infinity, r = i < n ? Math.abs(fs[i + 1]) : Infinity;
        const m = Math.abs(fs[i]);
        if (m > l || m > r) continue;
        const sameSide = (i === 0 || fs[i - 1] * fs[i] > 0) && (i === n || fs[i + 1] * fs[i] > 0);
        if (!sameSide) continue;
        const lo = us[Math.max(0, i - 1)], hi = us[Math.min(n, i + 1)];
        // A candidate touch: the caller keeps it only when the line's
        // point there is within `tol` of the surface.
        meets.push({ u: minimizeAbs(f, lo, hi).s, touch: true });
    }
    // A ruling parallel to the line, lying on it.
    const alongRuling: number[] = [];
    for (let i = 0; i <= n; i++) {
        const A = a(us[i]);
        const Wv = b(us[i]).sub(A);
        const sinSq = Dn.clone().cross(Wv).lengthSq() / Math.max(Wv.lengthSq(), TINY);
        if (sinSq > TOLERANCES.ruledIntersectionParallelSinSq) continue;
        if (A.sub(O).cross(Dn).length() <= tol) alongRuling.push(us[i]);
    }
    meets.sort((p, q) => p.u - q.u);
    return { meets, alongRuling, degenerate: false };
}

// ─── Generic: subdivision of both, then Newton ───────────────────────

/**
 * What a generic solve found.
 * @internal
 */
export interface GenericResult {
    points: CurveSurfacePoint[];
    /** `t` intervals along which the curve lies on the surface. */
    overlaps: Array<[number, number]>;
    certified: boolean;
}

/**
 * Subdivide the curve and the surface together, pruning pairs whose boxes
 * (padded by `tol`) do not meet, down to pairs of boxes no larger than
 * `leaf`; seed Newton at every surviving pair's center; keep converged
 * points within `tol` of both.
 */
function subdivideOnce(
    curve: CurveEval, surf: SurfaceEval, tol: number, leaf: number, scale: number,
): { points: CurveSurfacePoint[]; complete: boolean } {
    const stack: Array<[CurveNode, SurfNode]> = [];
    for (const c of curve.nodes()) for (const s of surf.nodes()) stack.push([c, s]);
    const seeds: Array<[number, number, number]> = [];
    let budget = PAIR_BUDGET;
    while (stack.length > 0) {
        if (--budget < 0) break;
        const [c, s] = stack.pop()!;
        if (!boxesMeet(c.box, s.box, tol)) continue;
        const cd = boxDiag(c.box), sd = boxDiag(s.box);
        if (cd <= leaf && sd <= leaf) {
            seeds.push([(c.t0 + c.t1) / 2, (s.u0 + s.u1) / 2, (s.v0 + s.v1) / 2]);
            continue;
        }
        if (cd >= sd) for (const ch of c.split()) stack.push([ch, s]);
        else for (const ch of s.split()) stack.push([c, ch]);
    }
    const points: CurveSurfacePoint[] = [];
    for (const [t0, u0, v0] of seeds) {
        const r = newtonCurveSurface(curve, surf, t0, u0, v0, scale);
        if (!(r.residual <= tol)) continue;
        const sin = crossingSin(curve, surf, r.t, r.u, r.v);
        points.push({
            t: r.t, u: r.u, v: r.v, point: curve.point(r.t), residual: r.residual,
            sin, tangent: sin <= CURVE_SURFACE_TANGENT_SIN,
        });
    }
    return { points: dedupePoints(points, scale), complete: budget >= 0 };
}

/**
 * One point per place: two converged points closer than a fraction of the
 * scale are one (the tangent ones within `√tol`, as their position is only
 * known to that).
 * @internal
 */
export function dedupePoints(points: CurveSurfacePoint[], scale: number): CurveSurfacePoint[] {
    const sorted = points.slice().sort((p, q) => p.t - q.t);
    const out: CurveSurfacePoint[] = [];
    for (const p of sorted) {
        const near = out.find((q) => {
            const r = (p.tangent && q.tangent ? TOLERANCES.curveSurfaceTangentMergeRel : TOLERANCES.curveSurfacePointMergeRel) * scale;
            return q.point.distanceTo(p.point) <= r;
        });
        if (!near) { out.push(p); continue; }
        if (p.residual < near.residual) Object.assign(near, p);
    }
    return out;
}

/**
 * The generic curve × surface solve (ADR-108 D2): subdivision for
 * topology, Newton for points, at two resolutions that must agree on the
 * number of points (at most four refinements). Points within `tol` of
 * each other along a stretch where the curve stays on the surface are
 * returned as an overlap interval, its ends found by bisection on "the
 * curve's point is within `tol` of the surface's domain".
 * @internal
 */
export function genericCurveSurface(curve: CurveEval, surf: SurfaceEval, tol: number): GenericResult {
    const scale = Math.max(curve.scale, surf.scale);
    let prev: ReturnType<typeof subdivideOnce> | null = null;
    let certified = false;
    let leafRel = 1 / 16;
    let cur = subdivideOnce(curve, surf, tol, leafRel * scale, scale);
    for (let level = 0; level < 4; level++) {
        prev = cur;
        leafRel /= 2;
        cur = subdivideOnce(curve, surf, tol, leafRel * scale, scale);
        if (cur.complete && prev.complete && samePointSets(prev.points, cur.points, scale)) {
            certified = true;
            break;
        }
    }
    const { points, overlaps } = splitOverlaps(curve, surf, cur.points, tol);
    // Stretches that meet are one.
    const joined: Array<[number, number]> = [];
    for (const o of overlaps.sort((a, b) => a[0] - b[0])) {
        const last = joined[joined.length - 1];
        if (last && o[0] <= last[1] + PARAM_SLACK) last[1] = Math.max(last[1], o[1]);
        else joined.push([o[0], o[1]]);
    }
    return { points, overlaps: joined, certified };
}

function samePointSets(a: readonly CurveSurfacePoint[], b: readonly CurveSurfacePoint[], scale: number): boolean {
    // A tangent stretch (an overlap) yields one point per leaf, so its
    // count follows the resolution; compare transversal points only, and
    // whether tangent contact was seen at all.
    const ta = a.filter((p) => !p.tangent), tb = b.filter((p) => !p.tangent);
    if (ta.length !== tb.length) return false;
    if ((a.length > ta.length) !== (b.length > tb.length)) return false;
    return ta.every((p) => tb.some((q) => q.point.distanceTo(p.point) <= TOLERANCES.curveSurfaceAgreementRel * scale));
}

/** Is the curve's point at `t` within `tol` of the surface's domain (seeded near `seed`)? */
function onSurfaceAt(
    curve: CurveEval, surf: SurfaceEval, t: number, seed: { u: number; v: number }, tol: number,
): { on: boolean; u: number; v: number } {
    const p = curve.point(t);
    const pr = projectToSurface(surf, p, seed);
    return { on: pr.dist <= tol, u: pr.u, v: pr.v };
}

/**
 * Split the tangent points that chain into stretches of contact (each
 * consecutive pair's mid-curve point also on the surface) off as
 * overlaps, with ends refined by bisection; the other points are returned
 * as they are.
 */
function splitOverlaps(
    curve: CurveEval, surf: SurfaceEval, pts: CurveSurfacePoint[], tol: number,
): { points: CurveSurfacePoint[]; overlaps: Array<[number, number]> } {
    const sorted = pts.slice().sort((p, q) => p.t - q.t);
    const overlaps: Array<[number, number]> = [];
    const keep: CurveSurfacePoint[] = [];
    let i = 0;
    while (i < sorted.length) {
        let j = i;
        while (
            j + 1 < sorted.length && sorted[j].tangent && sorted[j + 1].tangent
            && onSurfaceAt(curve, surf, (sorted[j].t + sorted[j + 1].t) / 2, midSeed(surf, sorted[j], sorted[j + 1]), tol).on
        ) j++;
        if (j - i >= 2) {
            const lo = extendOverlap(curve, surf, sorted[i], i > 0 ? sorted[i - 1].t : 0, tol);
            const hi = extendOverlap(curve, surf, sorted[j], j + 1 < sorted.length ? sorted[j + 1].t : 1, tol);
            overlaps.push([lo, hi]);
        } else {
            for (let k = i; k <= j; k++) keep.push(sorted[k]);
        }
        i = j + 1;
    }
    return { points: keep, overlaps };
}

/** The `(u, v)` halfway between two points, the short way round a closed band. */
function midSeed(surf: SurfaceEval, a: { u: number; v: number }, b: { u: number; v: number }): { u: number; v: number } {
    let du = b.u - a.u;
    if (surf.closedU) {
        const per = surf.u1 - surf.u0;
        du -= per * Math.round(du / per);
    }
    return { u: a.u + du / 2, v: (a.v + b.v) / 2 };
}

/** Walk from a contact point toward `limit` while the curve stays on the surface; bisect the edge. */
function extendOverlap(curve: CurveEval, surf: SurfaceEval, from: CurveSurfacePoint, limit: number, tol: number): number {
    let inT = from.t;
    let seed = { u: from.u, v: from.v };
    if (onSurfaceAt(curve, surf, limit, seed, tol).on) {
        // March to confirm the whole way (the seed follows the curve).
        const steps = 32;
        let ok = true;
        for (let k = 1; k <= steps; k++) {
            const t = from.t + ((limit - from.t) * k) / steps;
            const r = onSurfaceAt(curve, surf, t, seed, tol);
            if (!r.on) { ok = false; break; }
            seed = { u: r.u, v: r.v };
        }
        if (ok) return limit;
    }
    let outT = limit;
    for (let k = 0; k < 60 && Math.abs(outT - inT) > FLOAT64_EPSILON; k++) {
        const m = (inT + outT) / 2;
        const r = onSurfaceAt(curve, surf, m, seed, tol);
        if (r.on) { inT = m; seed = { u: r.u, v: r.v }; } else outT = m;
    }
    return inT;
}
