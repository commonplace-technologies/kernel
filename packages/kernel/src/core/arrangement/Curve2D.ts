/**
 * Curve2D — the curved fragments of an `Arrangement2D` (ADR-108 K6,
 * ADR-080 Phase 3 arc admission).
 *
 * A curved fragment is a circular arc, an elliptic arc (ADR-107) or a
 * Bézier (any degree, rational or not) in the arrangement's own 2D plane
 * coordinates. Its parameter
 * `t ∈ [0, 1]` runs from the fragment's `a` vertex to its `b` vertex and is
 * the SAME affine parameter as the 3D curve it came from (an arc's angle is
 * linear in `t`; a planar Bézier projects onto its plane control point by
 * control point), so a split at `t` here is a split at `t` on the mesh's
 * curve.
 *
 * What lives here:
 *  - evaluation (point, first and second derivative), the end tangent and
 *    signed curvature the vertex star sort reads;
 *  - splitting, projection of a point, and dense sampling (one sampling per
 *    fragment, reused for both of its darts — ADR-108 D10);
 *  - the exact Green's-theorem area term of a dart (chord + circular
 *    segment for an arc; Gauss–Legendre for a Bézier, exact for any
 *    polynomial degree up to 15);
 *  - the half-open horizontal-ray crossings a point-in-cell test and an
 *    interior-point search read, on the curve itself, never its chord;
 *  - {@link intersectGeoms}, the bridge to ADR-108 K1 `intersectCurves`
 *    (the curves are lifted to `z = 0` in 3D; the parameters come back on
 *    each curve's own `t`).
 *
 * The curve solver is lazy (off first paint). {@link curvedArrangementReady}
 * says whether it has loaded; until it has, a curved insertion is refused
 * (the arrangement records the failure) and the sync declines to the legacy
 * route, exactly as it did for every curve before K6.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import {
    curveIntersectionSolverOrNull,
    intersectCurves,
    type CurveRef,
} from '../math/CurveIntersection';
import type { Pt } from './predicates';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { BEZIER2D_DERIVATIVE_STEP, CURVATURE_END_INSET, CURVE_PROJECT_PARAM_STALL, PARAM_FD_STEP } from '../math/tolerances/other';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * A circular arc: `P(t) = c + r·(cos θ, sin θ)`, `θ = a0 + t·sweep`
 * (`sweep` signed: positive is counter-clockwise).
 * @internal
 */
export interface Arc2D {
    readonly kind: 'arc';
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly a0: number;
    readonly sweep: number;
    /** Opaque lineage (the 3D curve this came from and the stretch of it). */
    readonly src?: CurveSource;
}

/**
 * A Bézier of degree `ctrl.length − 1`, rational when `w` is given.
 * @internal
 */
export interface Bezier2D {
    readonly kind: 'bezier';
    readonly ctrl: readonly Pt[];
    readonly w?: readonly number[];
    readonly src?: CurveSource;
}

/**
 * An elliptic arc (ADR-107): `P(t) = c + u·cos θ + v·sin θ`,
 * `θ = a0 + t·sweep`, with `u`, `v` conjugate semi-diameters (the 3D
 * curve's `axisU`, `axisV` in the plane). It runs counterclockwise when
 * `(u × v)·sweep > 0`.
 * @internal
 */
export interface Ellipse2D {
    readonly kind: 'ellipse';
    readonly cx: number;
    readonly cy: number;
    readonly ux: number;
    readonly uy: number;
    readonly vx: number;
    readonly vy: number;
    readonly a0: number;
    readonly sweep: number;
    readonly src?: CurveSource;
}

/** @internal */
export type Curve2D = Arc2D | Ellipse2D | Bezier2D;

/**
 * Where a curved fragment came from: an opaque reference (the sync keeps the
 * mesh's 3D curve here) and the stretch `[t0, t1]` of it this fragment is.
 * The arrangement maps it through every split; it never reads `ref`.
 * @internal
 */
export interface CurveSource {
    readonly ref: unknown;
    readonly t0: number;
    readonly t1: number;
}

/**
 * A fragment's geometry: its two end points and its curve (`null` = straight).
 * @internal
 */
export interface Geom {
    readonly a: Pt;
    readonly b: Pt;
    readonly curve: Curve2D | null;
}

const TWO_PI = 2 * Math.PI;

/**
 * Is `c` a closed curve (it starts and ends at one point)?
 * @internal
 */
export function isClosedCurve(c: Curve2D): boolean {
    if (c.kind !== 'bezier') return Math.abs(Math.abs(c.sweep) - TWO_PI) <= UNIT_ZERO * TWO_PI;
    const p = c.ctrl[0];
    const q = c.ctrl[c.ctrl.length - 1];
    return p.x === q.x && p.y === q.y;
}

// ─── Evaluation ──────────────────────────────────────────────────

/** Homogeneous de Casteljau: the point at `t`. */
function bezierPoint(c: Bezier2D, t: number): Pt {
    const n = c.ctrl.length;
    const xs = new Array<number>(n);
    const ys = new Array<number>(n);
    const ws = new Array<number>(n);
    for (let i = 0; i < n; i++) {
        const w = c.w ? c.w[i] : 1;
        xs[i] = c.ctrl[i].x * w;
        ys[i] = c.ctrl[i].y * w;
        ws[i] = w;
    }
    for (let k = 1; k < n; k++) {
        for (let i = 0; i < n - k; i++) {
            xs[i] = xs[i] + (xs[i + 1] - xs[i]) * t;
            ys[i] = ys[i] + (ys[i + 1] - ys[i]) * t;
            ws[i] = ws[i] + (ws[i + 1] - ws[i]) * t;
        }
    }
    return { x: xs[0] / ws[0], y: ys[0] / ws[0] };
}

/**
 * The point at `t` on the curve.
 * @internal
 */
export function curvePoint(c: Curve2D, t: number): Pt {
    if (c.kind === 'arc') {
        const th = c.a0 + t * c.sweep;
        return { x: c.cx + c.r * libm.cos(th), y: c.cy + c.r * libm.sin(th) };
    }
    if (c.kind === 'ellipse') return ellipseAt(c, c.a0 + t * c.sweep);
    return bezierPoint(c, t);
}

/** The point of `e` at angle `θ`. */
function ellipseAt(e: Ellipse2D, th: number): Pt {
    const co = libm.cos(th), si = libm.sin(th);
    return { x: e.cx + e.ux * co + e.vx * si, y: e.cy + e.uy * co + e.vy * si };
}

/** `u × v`: positive when `θ` runs counterclockwise. */
function ellipseTurn(e: Ellipse2D): number {
    return e.ux * e.vy - e.uy * e.vx;
}

/** First and second derivative at `t` (finite differences for a Bézier interior). */
function derivatives(c: Curve2D, t: number): { d1: Pt; d2: Pt } {
    if (c.kind === 'arc') {
        const th = c.a0 + t * c.sweep;
        const s = c.sweep;
        return {
            d1: { x: -c.r * s * libm.sin(th), y: c.r * s * libm.cos(th) },
            d2: { x: -c.r * s * s * libm.cos(th), y: -c.r * s * s * libm.sin(th) },
        };
    }
    if (c.kind === 'ellipse') {
        const th = c.a0 + t * c.sweep;
        const s = c.sweep, co = libm.cos(th), si = libm.sin(th);
        return {
            d1: { x: s * (-c.ux * si + c.vx * co), y: s * (-c.uy * si + c.vy * co) },
            d2: { x: -s * s * (c.ux * co + c.vx * si), y: -s * s * (c.uy * co + c.vy * si) },
        };
    }
    const h = BEZIER2D_DERIVATIVE_STEP;
    const t0 = Math.max(0, Math.min(1 - 2 * h, t - h));
    const p0 = bezierPoint(c, t0);
    const p1 = bezierPoint(c, t0 + h);
    const p2 = bezierPoint(c, t0 + 2 * h);
    return {
        d1: { x: (p2.x - p0.x) / (2 * h), y: (p2.y - p0.y) / (2 * h) },
        d2: { x: (p2.x - 2 * p1.x + p0.x) / (h * h), y: (p2.y - 2 * p1.y + p0.y) / (h * h) },
    };
}

/**
 * The direction a dart leaves its start vertex along `c` (not normalized),
 * and its signed curvature there (positive = turning left, in the dart's
 * direction). `atStart` is the end of the curve the dart leaves: `t = 0`
 * for the forward dart, `t = 1` for the reverse one.
 * @internal
 */
export function dartTangent(c: Curve2D, atStart: boolean): { t: Pt; kappa: number } {
    if (c.kind === 'arc') {
        const th = atStart ? c.a0 : c.a0 + c.sweep;
        const sgn = c.sweep >= 0 ? 1 : -1;
        // Forward: the arc's own direction; reverse: the opposite way round.
        const dir = atStart ? sgn : -sgn;
        return { t: { x: -libm.sin(th) * dir, y: libm.cos(th) * dir }, kappa: dir / c.r };
    }
    if (c.kind === 'ellipse') {
        // Closed form: the reverse dart leaves along −P′(1) and turns the other way.
        const { d1, d2 } = derivatives(c, atStart ? 0 : 1);
        const sp = hypot2(d1.x, d1.y);
        const cr = d1.x * d2.y - d1.y * d2.x;
        const kappa = sp > 0 ? (atStart ? cr : -cr) / (sp * sp * sp) : 0;
        return { t: atStart ? d1 : { x: -d1.x, y: -d1.y }, kappa };
    }
    // Bézier: leave toward the first control point distinct from the end
    // (weights scale that derivative; they do not turn it). Curvature from
    // the first three controls in closed form.
    const ctrl = atStart ? c.ctrl : [...c.ctrl].reverse();
    const w = c.w ? (atStart ? c.w : [...c.w].reverse()) : null;
    const n = ctrl.length - 1;
    const p0 = ctrl[0];
    let k = 1;
    while (k <= n && ctrl[k].x === p0.x && ctrl[k].y === p0.y) k++;
    if (k > n) return { t: { x: 0, y: 0 }, kappa: 0 };
    const d = { x: ctrl[k].x - p0.x, y: ctrl[k].y - p0.y };
    let kappa = 0;
    if (k === 1 && n >= 2) {
        const p1 = ctrl[1];
        const p2 = ctrl[2];
        const cross = (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x);
        const len = hypot2(d.x, d.y);
        const wf = w ? (w[0] * w[2]) / (w[1] * w[1]) : 1;
        kappa = (((n - 1) / n) * wf * cross) / (len * len * len);
    } else {
        // Degenerate handle: read the curvature numerically just inside the end.
        const tt = atStart ? CURVATURE_END_INSET : 1 - CURVATURE_END_INSET;
        const { d1, d2 } = derivatives(c, tt);
        const sp = hypot2(d1.x, d1.y);
        const cr = d1.x * d2.y - d1.y * d2.x;
        kappa = sp > 0 ? (atStart ? cr : -cr) / (sp * sp * sp) : 0;
    }
    return { t: d, kappa };
}

// ─── Splitting and projection ────────────────────────────────────

function sourceSlice(src: CurveSource | undefined, t0: number, t1: number): CurveSource | undefined {
    if (!src) return undefined;
    return { ref: src.ref, t0: src.t0 + (src.t1 - src.t0) * t0, t1: src.t0 + (src.t1 - src.t0) * t1 };
}

/** Homogeneous de Casteljau split of a control polygon at `t`. */
function splitBezier(c: Bezier2D, t: number): [Bezier2D, Bezier2D] {
    const n = c.ctrl.length;
    let xs = c.ctrl.map((p, i) => p.x * (c.w ? c.w[i] : 1));
    let ys = c.ctrl.map((p, i) => p.y * (c.w ? c.w[i] : 1));
    let ws = c.ctrl.map((_, i) => (c.w ? c.w[i] : 1));
    const L: Array<[number, number, number]> = [[xs[0], ys[0], ws[0]]];
    const R: Array<[number, number, number]> = [[xs[n - 1], ys[n - 1], ws[n - 1]]];
    for (let k = 1; k < n; k++) {
        const nx: number[] = [];
        const ny: number[] = [];
        const nw: number[] = [];
        for (let i = 0; i < xs.length - 1; i++) {
            nx.push(xs[i] + (xs[i + 1] - xs[i]) * t);
            ny.push(ys[i] + (ys[i + 1] - ys[i]) * t);
            nw.push(ws[i] + (ws[i + 1] - ws[i]) * t);
        }
        xs = nx;
        ys = ny;
        ws = nw;
        L.push([xs[0], ys[0], ws[0]]);
        R.push([xs[xs.length - 1], ys[ys.length - 1], ws[ws.length - 1]]);
    }
    R.reverse();
    const make = (h: Array<[number, number, number]>, t0: number, t1: number): Bezier2D => ({
        kind: 'bezier',
        ctrl: h.map(([x, y, w]) => ({ x: x / w, y: y / w })),
        ...(c.w ? { w: h.map(([, , w]) => w) } : {}),
        ...(c.src ? { src: sourceSlice(c.src, t0, t1) } : {}),
    });
    return [make(L, 0, t), make(R, t, 1)];
}

/**
 * The stretch `[t0, t1]` of `c`, re-parametrized to `[0, 1]`, with its end
 * points pinned to `p0` / `p1` when given (a Bézier's end controls; an arc
 * is left on its circle).
 * @internal
 */
export function subCurve(c: Curve2D, t0: number, t1: number, p0?: Pt, p1?: Pt): Curve2D {
    if (c.kind === 'arc') {
        return {
            kind: 'arc', cx: c.cx, cy: c.cy, r: c.r,
            a0: c.a0 + t0 * c.sweep,
            sweep: (t1 - t0) * c.sweep,
            ...(c.src ? { src: sourceSlice(c.src, t0, t1) } : {}),
        };
    }
    if (c.kind === 'ellipse') {
        return { ...c, a0: c.a0 + t0 * c.sweep, sweep: (t1 - t0) * c.sweep, ...(c.src ? { src: sourceSlice(c.src, t0, t1) } : {}) };
    }
    let cur: Bezier2D = c;
    if (t0 > 0) cur = splitBezier(cur, t0)[1];
    if (t1 < 1) {
        const tt = t0 > 0 ? (t1 - t0) / (1 - t0) : t1;
        cur = splitBezier(cur, tt)[0];
    }
    const ctrl = [...cur.ctrl];
    if (p0) ctrl[0] = { x: p0.x, y: p0.y };
    if (p1) ctrl[ctrl.length - 1] = { x: p1.x, y: p1.y };
    return {
        kind: 'bezier', ctrl,
        ...(cur.w ? { w: cur.w } : {}),
        ...(c.src ? { src: sourceSlice(c.src, t0, t1) } : {}),
    };
}

/**
 * The same curve walked the other way.
 * @internal
 */
export function reverseCurve(c: Curve2D): Curve2D {
    const src = c.src ? { ref: c.src.ref, t0: c.src.t1, t1: c.src.t0 } : undefined;
    if (c.kind === 'arc') {
        return { kind: 'arc', cx: c.cx, cy: c.cy, r: c.r, a0: c.a0 + c.sweep, sweep: -c.sweep, ...(src ? { src } : {}) };
    }
    if (c.kind === 'ellipse') {
        const { src: _old, ...rest } = c;
        return { ...rest, a0: c.a0 + c.sweep, sweep: -c.sweep, ...(src ? { src } : {}) };
    }
    return {
        kind: 'bezier',
        ctrl: [...c.ctrl].reverse(),
        ...(c.w ? { w: [...c.w].reverse() } : {}),
        ...(src ? { src } : {}),
    };
}

/** Wrap an angle into `[0, 2π)`. */
function wrap(a: number): number {
    const r = a % TWO_PI;
    return r < 0 ? r + TWO_PI : r;
}

/**
 * The point of `c` nearest `p`: its parameter (clamped to `[0, 1]`) and the
 * distance. Closed form for an arc; sampling then Newton for a Bézier.
 * @internal
 */
export function projectToCurve(c: Curve2D, p: Pt): { t: number; dist: number } {
    if (c.kind === 'arc') {
        const phi = libm.atan2(p.y - c.cy, p.x - c.cx);
        const s = c.sweep;
        let t: number;
        if (Math.abs(Math.abs(s) - TWO_PI) <= UNIT_ZERO * TWO_PI) {
            t = (s > 0 ? wrap(phi - c.a0) : wrap(c.a0 - phi)) / TWO_PI;
        } else {
            const off = s > 0 ? wrap(phi - c.a0) : wrap(c.a0 - phi);
            const span = Math.abs(s);
            if (off <= span) t = off / span;
            else {
                // Outside the arc: nearest end by angle.
                const pastEnd = off - span;
                const beforeStart = TWO_PI - off;
                t = pastEnd < beforeStart ? 1 : 0;
            }
        }
        const q = curvePoint(c, t);
        return { t, dist: hypot2(q.x - p.x, q.y - p.y) };
    }
    const n = c.kind === 'ellipse' ? ellipseSteps(c) : Math.max(16, 16 * (c.ctrl.length - 1));
    let bestT = 0;
    let bestD = Infinity;
    for (let i = 0; i <= n; i++) {
        const t = i / n;
        const q = curvePoint(c, t);
        const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
        if (d < bestD) {
            bestD = d;
            bestT = t;
        }
    }
    let t = bestT;
    for (let it = 0; it < 30; it++) {
        const q = curvePoint(c, t);
        const { d1, d2 } = derivatives(c, t);
        const fx = q.x - p.x;
        const fy = q.y - p.y;
        const g = fx * d1.x + fy * d1.y;
        const h = d1.x * d1.x + d1.y * d1.y + fx * d2.x + fy * d2.y;
        if (!(Math.abs(h) > 0)) break;
        const nt = Math.max(0, Math.min(1, t - g / h));
        if (Math.abs(nt - t) < CURVE_PROJECT_PARAM_STALL) {
            t = nt;
            break;
        }
        t = nt;
    }
    const q = curvePoint(c, t);
    const d = hypot2(q.x - p.x, q.y - p.y);
    return d * d <= bestD ? { t, dist: d } : { t: bestT, dist: Math.sqrt(bestD) };
}

// ─── Sampling and area ───────────────────────────────────────────

/**
 * Interior samples of `c` (the two ends excluded), from `t = 0` toward
 * `t = 1`. An arc is sampled every ≤ 6° (at least 4 interior samples for a
 * full circle); a Bézier at 16 points per degree.
 * @internal
 */
export function interiorSamples(c: Curve2D): Pt[] {
    let n: number;
    if (c.kind === 'arc') n = Math.min(256, Math.max(4, Math.ceil(Math.abs(c.sweep) / (Math.PI / 30))));
    else if (c.kind === 'ellipse') n = ellipseSteps(c);
    else n = Math.min(128, Math.max(8, 16 * (c.ctrl.length - 1)));
    const out: Pt[] = [];
    for (let i = 1; i < n; i++) out.push(curvePoint(c, i / n));
    return out;
}

/**
 * Steps for sampling `e`: every ≤ 6° of `θ`, more as it flattens (the
 * ratio of its semi-diameters), at least 4 for a whole ellipse.
 */
function ellipseSteps(e: Ellipse2D): number {
    const a = hypot2(e.ux, e.uy), b = hypot2(e.vx, e.vy);
    const flat = Math.min(a, b) > 0 ? Math.sqrt(Math.max(a, b) / Math.min(a, b)) : 1;
    return Math.min(256, Math.max(4, Math.ceil((flat * Math.abs(e.sweep)) / (Math.PI / 30))));
}

/** The angles in `θ`'s span where `k·cos θ + m·sin θ` is extreme: `atan2(m, k) + jπ`. */
function extremeAngles(k: number, m: number, lo: number, hi: number): number[] {
    if (k === 0 && m === 0) return [];
    const base = libm.atan2(m, k);
    const out: number[] = [];
    for (let j = Math.ceil((lo - base) / Math.PI); base + j * Math.PI <= hi; j++) out.push(base + j * Math.PI);
    return out;
}

/**
 * Bounding box of `c` (control hull for a Bézier, axis extrema for an arc
 * or an ellipse).
 * @internal
 */
export function curveBBox(c: Curve2D): { minX: number; minY: number; maxX: number; maxY: number } {
    const pts: Pt[] = [];
    if (c.kind === 'arc') {
        pts.push(curvePoint(c, 0), curvePoint(c, 1));
        const lo = Math.min(c.a0, c.a0 + c.sweep);
        const hi = Math.max(c.a0, c.a0 + c.sweep);
        for (let k = Math.ceil(lo / (Math.PI / 2)); k * (Math.PI / 2) <= hi; k++) {
            const th = k * (Math.PI / 2);
            pts.push({ x: c.cx + c.r * libm.cos(th), y: c.cy + c.r * libm.sin(th) });
        }
    } else if (c.kind === 'ellipse') {
        pts.push(curvePoint(c, 0), curvePoint(c, 1));
        const lo = Math.min(c.a0, c.a0 + c.sweep);
        const hi = Math.max(c.a0, c.a0 + c.sweep);
        for (const th of [...extremeAngles(c.ux, c.vx, lo, hi), ...extremeAngles(c.uy, c.vy, lo, hi)]) pts.push(ellipseAt(c, th));
    } else {
        pts.push(...c.ctrl);
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY };
}

const GL8_X = [
    -0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498,
    0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363,
];
const GL8_W = [
    0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620,
    0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763,
];

/**
 * Twice the signed area between `c` (walked `t: 0 → 1`) and its chord from
 * `c(0)` to `c(1)`: the circular segment for an arc (`r²(Δ − sin Δ)`), and
 * `∮ x dy − y dx` less the chord for a Bézier (Gauss–Legendre, 8 points on
 * 16 sub-intervals).
 * @internal
 */
export function segmentArea2(c: Curve2D): number {
    if (c.kind === 'arc') {
        const d = c.sweep;
        return c.r * c.r * (d - libm.sin(d));
    }
    if (c.kind === 'ellipse') {
        // ∫ x dy − y dx of c + q(θ) is (u × v)·Δ + c × (q₁ − q₀); less the chord p₀ × p₁.
        const p0 = curvePoint(c, 0), p1 = curvePoint(c, 1);
        const qx = p1.x - p0.x, qy = p1.y - p0.y;
        return ellipseTurn(c) * c.sweep + (c.cx * qy - c.cy * qx) - (p0.x * p1.y - p1.x * p0.y);
    }
    let s = 0;
    const N = 16;
    for (let k = 0; k < N; k++) {
        const lo = k / N;
        const hi = (k + 1) / N;
        const half = (hi - lo) / 2;
        const mid = (hi + lo) / 2;
        for (let i = 0; i < 8; i++) {
            const t = mid + half * GL8_X[i];
            const p = bezierPoint(c, t);
            const h = PARAM_FD_STEP;
            const pa = bezierPoint(c, Math.max(0, t - h));
            const pb = bezierPoint(c, Math.min(1, t + h));
            const dt = Math.min(1, t + h) - Math.max(0, t - h);
            const dx = (pb.x - pa.x) / dt;
            const dy = (pb.y - pa.y) / dt;
            s += GL8_W[i] * half * (p.x * dy - p.y * dx);
        }
    }
    const p0 = c.ctrl[0];
    const p1 = c.ctrl[c.ctrl.length - 1];
    return s - (p0.x * p1.y - p1.x * p0.y);
}

// ─── Horizontal-ray crossings (point-in-cell on the curve) ───────

/**
 * Append to `out` the x of every place the oriented piece `from → to`
 * (straight when `curve` is null, else `curve` walked forward or in
 * reverse) crosses the horizontal line `y = py`, by the half-open rule the
 * polygon parity test uses: a crossing counts where `y > py` changes along
 * the piece. The piece's end points are the vertex coordinates (shared with
 * the neighboring pieces), so a crossing at a vertex is counted once.
 * @internal
 */
export function rayCrossingsX(
    from: Pt,
    to: Pt,
    curve: Curve2D | null,
    forward: boolean,
    py: number,
    out: number[],
): void {
    if (!curve) {
        if ((from.y > py) !== (to.y > py)) {
            const t = (py - from.y) / (to.y - from.y);
            out.push(from.x + t * (to.x - from.x));
        }
        return;
    }
    if (curve.kind === 'arc') {
        // Split into y-monotone sub-arcs at the top and bottom of the circle.
        let th0 = forward ? curve.a0 : curve.a0 + curve.sweep;
        const th1 = forward ? curve.a0 + curve.sweep : curve.a0;
        const dir = th1 >= th0 ? 1 : -1;
        const cuts: number[] = [];
        const lo = Math.min(th0, th1);
        const hi = Math.max(th0, th1);
        for (let k = Math.ceil((lo - Math.PI / 2) / Math.PI); Math.PI / 2 + k * Math.PI < hi; k++) {
            const a = Math.PI / 2 + k * Math.PI;
            if (a > lo && a < hi) cuts.push(a);
        }
        if (dir < 0) cuts.reverse();
        let prevPt = from;
        const stops = [...cuts, th1];
        for (let i = 0; i < stops.length; i++) {
            const th = stops[i];
            const pt = i === stops.length - 1 ? to : { x: curve.cx + curve.r * libm.cos(th), y: curve.cy + curve.r * libm.sin(th) };
            if ((prevPt.y > py) !== (pt.y > py)) {
                const mid = (th0 + th) / 2;
                const sgn = libm.cos(mid) >= 0 ? 1 : -1;
                const dy = py - curve.cy;
                out.push(curve.cx + sgn * Math.sqrt(Math.max(0, curve.r * curve.r - dy * dy)));
            }
            prevPt = pt;
            th0 = th;
        }
        return;
    }
    if (curve.kind === 'ellipse') {
        ellipseRayCrossingsX(from, to, curve, forward, py, out);
        return;
    }
    const n = Math.max(32, 32 * (curve.ctrl.length - 1));
    const at = (s: number): Pt => bezierPoint(curve, forward ? s : 1 - s);
    let prev = from;
    let prevS = 0;
    for (let i = 1; i <= n; i++) {
        const s = i / n;
        const pt = i === n ? to : at(s);
        if ((prev.y > py) !== (pt.y > py)) {
            // Bisection for the crossing between prevS and s.
            let lo = prevS;
            let hi = s;
            const above = prev.y > py;
            for (let k = 0; k < 60; k++) {
                const m = (lo + hi) / 2;
                const q = at(m);
                if ((q.y > py) === above) lo = m;
                else hi = m;
            }
            out.push(at((lo + hi) / 2).x);
        }
        prev = pt;
        prevS = s;
    }
}

/**
 * {@link rayCrossingsX} for an ellipse: split into `y`-monotone pieces at
 * the angles where `y` is extreme, then bisect each piece that crosses.
 */
function ellipseRayCrossingsX(from: Pt, to: Pt, e: Ellipse2D, forward: boolean, py: number, out: number[]): void {
    const th0 = forward ? e.a0 : e.a0 + e.sweep;
    const th1 = forward ? e.a0 + e.sweep : e.a0;
    const cuts = extremeAngles(e.uy, e.vy, Math.min(th0, th1), Math.max(th0, th1)).filter((a) => a !== th0 && a !== th1);
    if (th1 < th0) cuts.reverse();
    const stops = [...cuts, th1];
    let prevTh = th0;
    let prevPt = from;
    for (let i = 0; i < stops.length; i++) {
        const th = stops[i];
        const pt = i === stops.length - 1 ? to : ellipseAt(e, th);
        if ((prevPt.y > py) !== (pt.y > py)) {
            const above = prevPt.y > py;
            let lo = prevTh, hi = th;
            for (let k = 0; k < 60; k++) {
                const m = (lo + hi) / 2;
                if ((ellipseAt(e, m).y > py) === above) lo = m;
                else hi = m;
            }
            out.push(ellipseAt(e, (lo + hi) / 2).x);
        }
        prevPt = pt;
        prevTh = th;
    }
}

// ─── The K1 bridge ───────────────────────────────────────────────

/**
 * Has the K1 curve solver loaded? A curved insertion needs it (overlaps and
 * the Bézier pairs); until then the arrangement refuses curves and the sync
 * declines to the legacy route. Calling this starts the load.
 * @internal
 */
export function curvedArrangementReady(): boolean {
    if (curvesDisabledForTest) return false;
    return curveIntersectionSolverOrNull() !== null;
}

let curvesDisabledForTest = false;

/**
 * Test switch: with `false`, the arrangement takes no curves (the state
 * before ADR-108 K6), so a corpus can measure both. Never called by the app.
 * @internal
 */
export function setCurvedArrangementEnabledForTest(enabled: boolean): void {
    curvesDisabledForTest = !enabled;
}

/** Lift a fragment's geometry to a 3D curve at `z = 0` for K1. */
function liftRef(g: Geom): CurveRef {
    const start = new Vector3(g.a.x, g.a.y, 0);
    const end = new Vector3(g.b.x, g.b.y, 0);
    const c = g.curve;
    if (!c) return { curve: LINE_CURVE, start, end };
    let curve: EdgeCurve;
    if (c.kind === 'arc') {
        curve = {
            type: 'arc',
            center: new Vector3(c.cx, c.cy, 0),
            normal: new Vector3(0, 0, 1),
            radius: c.r,
            startAngle: c.a0,
            sweepAngle: c.sweep,
            refAxis: new Vector3(1, 0, 0),
        };
    } else if (c.kind === 'ellipse') {
        curve = {
            type: 'ellipse',
            center: new Vector3(c.cx, c.cy, 0),
            axisU: new Vector3(c.ux, c.uy, 0),
            axisV: new Vector3(c.vx, c.vy, 0),
            startAngle: c.a0,
            sweepAngle: c.sweep,
        };
    } else {
        const controls = c.ctrl.map((p) => new Vector3(p.x, p.y, 0));
        if (c.w) curve = { type: 'rational-bezier-general', controls, weights: [...c.w] };
        else if (controls.length === 4) curve = { type: 'bezier-cubic', controls: controls as [Vector3, Vector3, Vector3, Vector3] };
        else curve = { type: 'bezier-general', controls };
    }
    return { curve, start, end };
}

/**
 * One place two fragments meet: the point (on `a`) and the parameter on each.
 * @internal
 */
export interface GeomHit {
    readonly p: Pt;
    readonly tA: number;
    readonly tB: number;
    /** The fragments touch here without crossing at an angle (K1's `tangent`). */
    readonly tangent: boolean;
}

/**
 * Where two fragments meet (ADR-108 K1): crossings and tangential contacts,
 * plus the two ends of every overlap (each end is a place where the
 * fragments meet, which is all the arrangement needs: the shared stretch
 * then becomes one fragment with two owners). `null` when K1 refuses the
 * pair (its solver not loaded, or no two resolutions agree).
 * @internal
 */
export function intersectGeoms(a: Geom, b: Geom, tol: number): readonly GeomHit[] | null {
    // Each draw adopts its plane into a fresh arrangement, so the pieces of
    // a long connected wire meet the same neighbors draw after draw: keep
    // what K1 found for a pair, by every number it was given.
    const key = `${geomKey(a)}|${geomKey(b)}|${numKey(tol)}`;
    const kept = KEPT_HITS.get(key);
    if (kept !== undefined) {
        if (KERNEL_SELF_CHECKS) {
            const fresh = solveGeoms(a, b, tol);
            if (JSON.stringify(fresh) !== JSON.stringify(kept)) throw new Error('intersectGeoms: a kept answer differs from a fresh one');
        }
        return kept;
    }
    const hits = solveGeoms(a, b, tol);
    if (hits !== null) {
        if (KEPT_HITS.size >= KEPT_HITS_MAX) KEPT_HITS.clear();
        KEPT_HITS.set(key, hits);
    }
    return hits;
}

/** {@link intersectGeoms}' answers by their pair's numbers; a refusal (`null`) is not kept, as the solver may load. */
const KEPT_HITS = new Map<string, readonly GeomHit[]>();
const KEPT_HITS_MAX = 1 << 13;

/** A number as a key: exact (the shortest form that reads back the same double), with -0 apart from 0. */
function numKey(x: number): string {
    return Object.is(x, -0) ? '-0' : String(x);
}

function geomKey(g: Geom): string {
    const parts = [numKey(g.a.x), numKey(g.a.y), numKey(g.b.x), numKey(g.b.y)];
    const c = g.curve;
    if (c === null) parts.push('L');
    else if (c.kind === 'arc') parts.push('A', numKey(c.cx), numKey(c.cy), numKey(c.r), numKey(c.a0), numKey(c.sweep));
    else if (c.kind === 'ellipse') parts.push('E', ...[c.cx, c.cy, c.ux, c.uy, c.vx, c.vy, c.a0, c.sweep].map(numKey));
    else {
        parts.push('B');
        for (const q of c.ctrl) parts.push(numKey(q.x), numKey(q.y));
        if (c.w) parts.push('w', ...c.w.map(numKey));
    }
    return parts.join(',');
}

function solveGeoms(a: Geom, b: Geom, tol: number): readonly GeomHit[] | null {
    const res = intersectCurves(liftRef(a), liftRef(b), { tol });
    if (res.kind !== 'ok') return null;
    const out: GeomHit[] = [];
    for (const c of res.crossings) out.push({ p: { x: c.point.x, y: c.point.y }, tA: c.tA, tB: c.tB, tangent: c.tangent });
    for (const o of res.overlaps) {
        out.push({ p: { x: o.points[0].x, y: o.points[0].y }, tA: o.a[0], tB: o.b[0], tangent: false });
        out.push({ p: { x: o.points[1].x, y: o.points[1].y }, tA: o.a[1], tB: o.b[1], tangent: false });
    }
    return out;
}

/**
 * Canonical counterclockwise form of a closed arc (a full circle) or a
 * whole ellipse.
 * @internal
 */
export function canonicalClosed(c: Curve2D): Curve2D {
    if (c.kind === 'arc' && c.sweep < 0) return reverseCurve(c);
    if (c.kind === 'ellipse' && ellipseTurn(c) * c.sweep < 0) return reverseCurve(c);
    return c;
}
