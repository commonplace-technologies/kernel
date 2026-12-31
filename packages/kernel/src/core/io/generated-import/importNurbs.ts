/**
 * NURBS surfaces in an ImportIR (`ImportSurfaceFace`): the checks the
 * oracle and a reader make before one is trusted, and the evaluation they
 * measure it by. Plain arrays, no kernel types, so the oracle stays free
 * of the kernel.
 * @internal
 */

import type { ImportNurbsSurface, Vec3 } from './ImportIR';
import { PARAM_RESOLUTION } from '../../math/tolerances/basis';
import { basisInto, findSpan, insertKnot } from '../../math/nurbs/NurbsCore';
import { pushAll } from '../../lists';

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * Why a surface is not a well-formed NURBS surface, or null when it is.
 * Clamped knots are required (the kernel holds no other kind).
 * @internal
 */
export function nurbsSurfaceProblem(s: ImportNurbsSurface): string | null {
    const { degreeU: p, degreeV: q, countU, countV } = s;
    if (!(Number.isInteger(p) && Number.isInteger(q) && p >= 1 && q >= 1)) return 'degrees must be positive integers';
    if (!(Number.isInteger(countU) && Number.isInteger(countV) && countU > p && countV > q)) return 'too few control points for the degree';
    if (!Array.isArray(s.controls) || s.controls.length !== countU * countV) return 'the control net is not countU × countV';
    if (!s.controls.every((c) => Array.isArray(c) && c.length === 3 && c.every(finite))) return 'a control point is not finite';
    if (!Array.isArray(s.weights) || s.weights.length !== countU * countV) return 'the weight net is not countU × countV';
    if (!s.weights.every((w) => finite(w) && w > 0)) return 'a weight is not positive';
    for (const [name, k, n, d] of [['u', s.knotsU, countU, p], ['v', s.knotsV, countV, q]] as const) {
        if (!Array.isArray(k) || k.length !== n + d + 1 || !k.every(finite)) return `knots in ${name} are not count + degree + 1 finite numbers`;
        for (let i = 1; i < k.length; i++) if (k[i] < k[i - 1]) return `knots in ${name} decrease`;
        for (let i = 1; i <= d; i++) {
            if (k[i] !== k[0] || k[k.length - 1 - i] !== k[k.length - 1]) return `knots in ${name} are not clamped`;
        }
        if (!(k[k.length - 1] > k[0])) return `knots in ${name} span no interval`;
    }
    return null;
}

/** Basis scratch for {@link nurbsSurfacePoint}: it is read for every trim sample, so it allocates nothing. */
let NU = new Float64Array(12), NV = new Float64Array(12);

/**
 * The B-spline basis of degree `d` on knots `k` (`n` controls) at `t`: the
 * first control `first` it weighs and the `d + 1` nonzero values `N`.
 * @internal
 */
export function bsplineBasisAt(k: readonly number[], n: number, d: number, t: number): { first: number; N: number[] } {
    const i = findSpan(k, n, d, t);
    return { first: i - d, N: Array.from(basisInto(k, i, d, Math.min(Math.max(t, k[d]), k[n]), new Float64Array(d + 1))) };
}

/**
 * The point of a well-formed surface at `(u, v)` (clamped to its domain).
 * @internal
 */
export function nurbsSurfacePoint(s: ImportNurbsSurface, u: number, v: number): Vec3 {
    const q = nurbsSurfacePointInto(s, u, v, POINT);
    return [q[0], q[1], q[2]];
}
const POINT = new Float64Array(3);

/**
 * {@link nurbsSurfacePoint} written into `out` (and returned): the same
 * value, with nothing allocated, for the readers' inversions, which read
 * the surface thousands of times a face.
 * @internal
 */
export function nurbsSurfacePointInto(s: ImportNurbsSurface, u: number, v: number, out: Float64Array): Float64Array {
    const { degreeU: p, degreeV: q, countU, countV, knotsU, knotsV } = s;
    if (NU.length <= p) NU = new Float64Array(p + 1);
    if (NV.length <= q) NV = new Float64Array(q + 1);
    const iu = findSpan(knotsU, countU, p, u), iv = findSpan(knotsV, countV, q, v);
    const Nu = basisInto(knotsU, iu, p, Math.min(Math.max(u, knotsU[p]), knotsU[countU]), NU);
    const Nv = basisInto(knotsV, iv, q, Math.min(Math.max(v, knotsV[q]), knotsV[countV]), NV);
    let x = 0, y = 0, z = 0, w = 0;
    for (let a = 0; a <= p; a++) for (let b = 0; b <= q; b++) {
        const idx = (iu - p + a) * countV + (iv - q + b);
        const c = s.controls[idx], wt = s.weights[idx] * Nu[a] * Nv[b];
        x += c[0] * wt; y += c[1] * wt; z += c[2] * wt; w += wt;
    }
    out[0] = x / w; out[1] = y / w; out[2] = z / w;
    return out;
}

/**
 * The same surface with u and v exchanged: its normal turned over.
 * @internal
 */
export function transposeNurbsSurface(s: ImportNurbsSurface): ImportNurbsSurface {
    const controls: Vec3[] = [], weights: number[] = [];
    for (let j = 0; j < s.countV; j++) for (let i = 0; i < s.countU; i++) {
        controls.push(s.controls[i * s.countV + j]);
        weights.push(s.weights[i * s.countV + j]);
    }
    return {
        degreeU: s.degreeV, degreeV: s.degreeU, countU: s.countV, countV: s.countU,
        controls, weights, knotsU: s.knotsV, knotsV: s.knotsU,
    };
}

// ── exact conversions: clamping, splitting, degree elevation ────────────
//
// Each is exact (the surface is the same point set, at the same
// parameters): knot insertion (Boehm) and Bézier degree elevation, in
// homogeneous coordinates so a rational surface stays exact.

type H = [number, number, number, number];
/** A B-spline curve in homogeneous coordinates; `knots` is the full vector (`P.length + p + 1`). */
interface HCurve { p: number; knots: number[]; P: H[] }

const lerpH = (a: H, b: H, t: number): H => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];

const multiplicity = (U: readonly number[], t: number) => U.reduce((n, x) => n + (x === t ? 1 : 0), 0);

/** Insert `t` until it has multiplicity `p` (the NURBS core's A5.1, all the insertions at once). */
function insertToFull(c: HCurve, t: number): HCurve {
    const times = c.p - multiplicity(c.knots, t);
    if (times <= 0) return c;
    const hom = new Float64Array(4 * c.P.length);
    c.P.forEach((h, i) => hom.set(h, 4 * i));
    const q = insertKnot({ degree: c.p, knots: c.knots, hom, dim: 4 }, t, times);
    const P: H[] = [];
    for (let i = 0; i < q.hom.length; i += 4) P.push([q.hom[i], q.hom[i + 1], q.hom[i + 2], q.hom[i + 3]]);
    return { p: c.p, knots: [...q.knots], P };
}

/** The curve cut at `t` (inside its knot range) into the part before and the part after, each clamped at `t`. */
function splitCurve(c: HCurve, t: number): [HCurve, HCurve] {
    const d = insertToFull(c, t);
    const l = d.knots.indexOf(t);
    const p = d.p;
    return [
        { p, knots: [...d.knots.slice(0, l + p), t], P: d.P.slice(0, l) },
        { p, knots: [t, ...d.knots.slice(l)], P: d.P.slice(l - 1) },
    ];
}

const isClampedStart = (c: HCurve) => c.knots.slice(1, c.p + 1).every((k) => k === c.knots[0]);
const isClampedEnd = (c: HCurve) => { const U = c.knots, m = U.length - 1; return U.slice(m - c.p, m).every((k) => k === U[m]); };

/** The curve clamped at both ends of its domain `[U[p], U[n]]` (a periodic curve is not). */
function clampCurve(c: HCurve): HCurve {
    let out = c;
    if (!isClampedStart(out)) out = splitCurve(out, out.knots[out.p])[1];
    if (!isClampedEnd(out)) out = splitCurve(out, out.knots[out.P.length])[0];
    return out;
}

/** A clamped curve raised to degree 3 (its degree is at most 3): cut into Bézier pieces, each elevated. */
function elevateTo3(c: HCurve): HCurve {
    if (c.p === 3) return c;
    let d = c;
    const lo = c.knots[c.p], hi = c.knots[c.P.length];
    for (const t of [...new Set(c.knots)].filter((x) => x > lo && x < hi)) d = insertToFull(d, t);
    const breaks = [...new Set(d.knots)];
    const P: H[] = [];
    for (let s = 0; s + 1 < breaks.length; s++) {
        let B = d.P.slice(s * d.p, s * d.p + d.p + 1);
        for (let deg = d.p; deg < 3; deg++) {
            const Q: H[] = [B[0]];
            for (let i = 1; i <= deg; i++) Q.push(lerpH(B[i], B[i - 1], i / (deg + 1)));
            Q.push(B[deg]);
            B = Q;
        }
        for (let i = s === 0 ? 0 : 1; i < 4; i++) P.push(B[i]);
    }
    const knots = [lo, lo, lo, lo];
    for (let s = 1; s + 1 < breaks.length; s++) knots.push(breaks[s], breaks[s], breaks[s]);
    knots.push(hi, hi, hi, hi);
    return { p: 3, knots, P };
}

/** Homogeneous rows of a surface: along u (one curve per `j`) or along v (one per `i`). */
function rows(s: ImportNurbsSurface, dir: 'u' | 'v'): HCurve[] {
    const h = (i: number, j: number): H => {
        const c = s.controls[i * s.countV + j], w = s.weights[i * s.countV + j];
        return [c[0] * w, c[1] * w, c[2] * w, w];
    };
    if (dir === 'u') return Array.from({ length: s.countV }, (_, j) => ({ p: s.degreeU, knots: [...s.knotsU], P: Array.from({ length: s.countU }, (__, i) => h(i, j)) }));
    return Array.from({ length: s.countU }, (_, i) => ({ p: s.degreeV, knots: [...s.knotsV], P: Array.from({ length: s.countV }, (__, j) => h(i, j)) }));
}

/** A surface from its rows (all with one knot vector). */
function fromRows(s: ImportNurbsSurface, dir: 'u' | 'v', r: HCurve[]): ImportNurbsSurface {
    const along = r[0], across = dir === 'u' ? { p: s.degreeV, knots: s.knotsV } : { p: s.degreeU, knots: s.knotsU };
    const countU = dir === 'u' ? along.P.length : s.countU, countV = dir === 'u' ? s.countV : along.P.length;
    const controls: Vec3[] = [], weights: number[] = [];
    for (let i = 0; i < countU; i++) for (let j = 0; j < countV; j++) {
        const q = dir === 'u' ? r[j].P[i] : r[i].P[j];
        controls.push([q[0] / q[3], q[1] / q[3], q[2] / q[3]]);
        weights.push(q[3]);
    }
    return dir === 'u'
        ? { degreeU: along.p, degreeV: across.p, countU, countV, controls, weights, knotsU: along.knots, knotsV: [...across.knots] }
        : { degreeU: across.p, degreeV: along.p, countU, countV, controls, weights, knotsU: [...across.knots], knotsV: along.knots };
}

/**
 * The same surface clamped at both ends of its domain in both directions,
 * and raised to degree 3 × 3: what the kernel's NURBS face holds. `null`
 * when a degree is above 3.
 * @internal
 */
export function toClampedBicubic(s: ImportNurbsSurface): ImportNurbsSurface | null {
    if (s.degreeU > 3 || s.degreeV > 3) return null;
    let out = s;
    for (const dir of ['u', 'v'] as const) out = fromRows(out, dir, rows(out, dir).map((c) => elevateTo3(clampCurve(c))));
    return out;
}

/**
 * ADR-127 — the surface clamped in both directions, raised to 3 × 3 when
 * both degrees are 3 or less ({@link toClampedBicubic}); otherwise kept at
 * its degree in a direction above 3 and raised to 3 in the other. `null` when a degree is above {@link MAX_IMPORT_DEGREE}.
 * @internal
 */
export function toClampedExact(s: ImportNurbsSurface): ImportNurbsSurface | null {
    if (s.degreeU <= 3 && s.degreeV <= 3) return toClampedBicubic(s);
    if (s.degreeU > MAX_IMPORT_DEGREE || s.degreeV > MAX_IMPORT_DEGREE) return null;
    let out = s;
    // A direction of degree below 3 is still raised to 3, so every side curve is at least a cubic.
    for (const dir of ['u', 'v'] as const) out = fromRows(out, dir, rows(out, dir).map((c) => (c.p < 3 ? elevateTo3(clampCurve(c)) : clampCurve(c))));
    return out;
}

/**
 * A clamped surface cut at the parameter `t` of `dir` (inside its
 * domain): the part below `t` and the part above, each clamped there.
 * @internal
 */
export function splitNurbsSurface(s: ImportNurbsSurface, dir: 'u' | 'v', t: number): [ImportNurbsSurface, ImportNurbsSurface] {
    const parts = rows(s, dir).map((c) => splitCurve(c, t));
    return [fromRows(s, dir, parts.map((x) => x[0])), fromRows(s, dir, parts.map((x) => x[1])), ];
}

/**
 * The domain of a surface: `[u0, u1, v0, v1]`.
 * @internal
 */
export function nurbsDomain(s: ImportNurbsSurface): [number, number, number, number] {
    return [s.knotsU[s.degreeU], s.knotsU[s.countU], s.knotsV[s.degreeV], s.knotsV[s.countV]];
}

/**
 * A rational cubic Bézier, Euclidean controls.
 * @internal
 */
export interface ImportBezier { controls: [Vec3, Vec3, Vec3, Vec3]; weights: [number, number, number, number] }

/**
 * A rational Bézier of any degree (`controls.length − 1`), Euclidean
 * controls: an edge's piece on a surface of degree above 3 (ADR-127). A
 * cubic is an {@link ImportBezier}.
 * @internal
 */
export interface ImportBezierN { controls: Vec3[]; weights: number[] }

/** The highest degree a surface or edge curve is read at (Rhino's, and the kernel's `nurbs-surface`).
 * @internal */
export const MAX_IMPORT_DEGREE = 11;

/**
 * The rational Bézier pieces of one side of a clamped surface between
 * parameters `a < b` along it, at the surface's degree along the side
 * (cubic on a bicubic; ADR-127): `side` 0 is `v = v0`
 * (along u), 1 `u = u1` (along v), 2 `v = v1` (along u), 3 `u = u0`
 * (along v). Each piece runs in increasing parameter, as do the pieces;
 * a piece ends at every knot between `a` and `b`.
 * @internal
 */
export function sidePieces(s: ImportNurbsSurface, side: 0 | 1 | 2 | 3, a: number, b: number): ImportBezierN[] {
    const r = rows(s, side % 2 === 0 ? 'u' : 'v');
    let c = r[side === 0 ? 0 : side === 2 ? s.countV - 1 : side === 1 ? s.countU - 1 : 0];
    const lo = c.knots[c.p], hi = c.knots[c.P.length];
    // An end a hair from a knot (a vertex placed by a measured distance along the side) is at the knot: no sliver of a piece.
    const atKnot = (t: number) => c.knots.find((k) => Math.abs(k - t) <= PARAM_RESOLUTION * (hi - lo)) ?? t;
    a = atKnot(a);
    b = atKnot(b);
    for (const t of [a, b, ...new Set(c.knots)]) if (t > lo && t < hi && t >= a && t <= b) c = insertToFull(c, t);
    const out: ImportBezierN[] = [];
    const breaks = [...new Set(c.knots)].filter((t) => t >= a && t <= b);
    for (let k = 0; k + 1 < breaks.length; k++) {
        const r0 = c.knots.lastIndexOf(breaks[k]);
        const P = c.P.slice(r0 - c.p, r0 + 1);
        out.push({ controls: P.map((q) => [q[0] / q[3], q[1] / q[3], q[2] / q[3]] as Vec3), weights: P.map((q) => q[3]) });
    }
    return out;
}

// ── curves: a NURBS curve's exact rational cubic Bézier pieces ──────────

/**
 * A NURBS curve, Euclidean controls (a 2D curve has `z = 0`); `knots` is
 * the full vector (`controls.length + degree + 1`).
 * @internal
 */
export interface ImportNurbsCurve { degree: number; knots: number[]; controls: Vec3[]; weights: number[] }

const toH = (c: ImportNurbsCurve): HCurve => ({
    p: c.degree, knots: [...c.knots],
    P: c.controls.map((q, i) => [q[0] * c.weights[i], q[1] * c.weights[i], q[2] * c.weights[i], c.weights[i]] as H),
});

/**
 * The point of a well-formed curve at `t` (clamped to its domain).
 * @internal
 */
export function nurbsCurvePoint(c: ImportNurbsCurve, t: number): Vec3 {
    const n = c.controls.length, p = c.degree, k = c.knots;
    const tt = Math.min(Math.max(t, k[p]), k[n]);
    if (NU.length <= p) NU = new Float64Array(p + 1);
    const i = findSpan(k, n, p, tt);
    const N = basisInto(k, i, p, tt, NU);
    let x = 0, y = 0, z = 0, w = 0;
    for (let a = 0; a <= p; a++) {
        const q = c.controls[i - p + a], wt = c.weights[i - p + a] * N[a];
        x += q[0] * wt; y += q[1] * wt; z += q[2] * wt; w += wt;
    }
    return [x / w, y / w, z / w];
}

/**
 * The domain `[t0, t1]` of a curve.
 * @internal
 */
export function nurbsCurveDomain(c: ImportNurbsCurve): [number, number] {
    return [c.knots[c.degree], c.knots[c.controls.length]];
}

/**
 * The curve between parameters `a < b` (inside its domain) as rational
 * cubic Bézier pieces, in increasing parameter, one per knot span: exact
 * (knot insertion, then degree elevation). `null` when the degree is
 * above 3, the knots are not a valid vector, or a weight is not positive.
 * @internal
 */
export function nurbsCurveBeziers(c: ImportNurbsCurve, a: number, b: number): ImportBezier[] | null {
    const n = c.controls.length, p = c.degree;
    if (!(Number.isInteger(p) && p >= 1 && p <= 3 && n > p && c.knots.length === n + p + 1 && c.weights.length === n)) return null;
    if (!c.weights.every((w) => w > 0) || !c.knots.every(Number.isFinite)) return null;
    for (let i = 1; i < c.knots.length; i++) if (c.knots[i] < c.knots[i - 1]) return null;
    let h = clampCurve(toH(c));
    const lo = h.knots[h.p], hi = h.knots[h.P.length];
    const aa = Math.max(lo, a), bb = Math.min(hi, b);
    if (!(bb > aa)) return null;
    if (aa > lo) h = splitCurve(h, aa)[1];
    if (bb < h.knots[h.P.length]) h = splitCurve(h, bb)[0];
    h = elevateTo3(h);
    const inner = [...new Set(h.knots)].filter((t) => t > aa && t < bb);
    for (const t of inner) h = insertToFull(h, t);
    const pieces = (h.P.length - 1) / 3;
    if (!Number.isInteger(pieces) || pieces < 1) return null;
    const out: ImportBezier[] = [];
    for (let s = 0; s < pieces; s++) {
        const P = h.P.slice(3 * s, 3 * s + 4);
        if (!P.every((q) => q[3] > 0)) return null;
        out.push({
            controls: P.map((q) => [q[0] / q[3], q[1] / q[3], q[2] / q[3]]) as ImportBezier['controls'],
            weights: P.map((q) => q[3]) as ImportBezier['weights'],
        });
    }
    return out;
}

/**
 * ADR-127 — the curve between `a < b` as rational Bézier pieces, one per
 * knot span: cubic ({@link nurbsCurveBeziers}) when its degree is 3 or
 * less, at its own degree up to {@link MAX_IMPORT_DEGREE} otherwise
 * (knot insertion only). `null` as `nurbsCurveBeziers` refuses.
 * @internal
 */
export function nurbsCurvePieces(c: ImportNurbsCurve, a: number, b: number): ImportBezierN[] | null {
    const n = c.controls.length, p = c.degree;
    if (p <= 3) return nurbsCurveBeziers(c, a, b);
    if (!(Number.isInteger(p) && p <= MAX_IMPORT_DEGREE && n > p && c.knots.length === n + p + 1 && c.weights.length === n)) return null;
    if (!c.weights.every((w) => w > 0) || !c.knots.every(Number.isFinite)) return null;
    for (let i = 1; i < c.knots.length; i++) if (c.knots[i] < c.knots[i - 1]) return null;
    let h = clampCurve(toH(c));
    const lo = h.knots[h.p], hi = h.knots[h.P.length];
    const aa = Math.max(lo, a), bb = Math.min(hi, b);
    if (!(bb > aa)) return null;
    if (aa > lo) h = splitCurve(h, aa)[1];
    if (bb < h.knots[h.P.length]) h = splitCurve(h, bb)[0];
    for (const t of [...new Set(h.knots)].filter((x) => x > aa && x < bb)) h = insertToFull(h, t);
    const pieces = (h.P.length - 1) / p;
    if (!Number.isInteger(pieces) || pieces < 1) return null;
    const out: ImportBezierN[] = [];
    for (let s = 0; s < pieces; s++) {
        const P = h.P.slice(p * s, p * s + p + 1);
        if (!P.every((q) => q[3] > 0)) return null;
        out.push({ controls: P.map((q) => [q[0] / q[3], q[1] / q[3], q[2] / q[3]] as Vec3), weights: P.map((q) => q[3]) });
    }
    return out;
}

/**
 * A rational Bézier of any degree at `t ∈ [0, 1]` (homogeneous de Casteljau).
 * @internal
 */
export function bezierPointN(z: ImportBezierN, t: number): Vec3 {
    if (z.controls.length === 4) return bezierPoint(z as ImportBezier, t);
    let row: H[] = z.controls.map((c, i) => [c[0] * z.weights[i], c[1] * z.weights[i], c[2] * z.weights[i], z.weights[i]] as H);
    while (row.length > 1) row = row.slice(0, -1).map((q, i) => lerpH(q, row[i + 1], t));
    const q = row[0];
    return [q[0] / q[3], q[1] / q[3], q[2] / q[3]];
}

/**
 * A rational cubic Bézier at `t ∈ [0, 1]`.
 * @internal
 */
export function bezierPoint(z: ImportBezier, t: number): Vec3 {
    const s = 1 - t;
    const B = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    let x = 0, y = 0, q = 0, w = 0;
    for (let i = 0; i < 4; i++) {
        const k = B[i] * z.weights[i];
        x += k * z.controls[i][0]; y += k * z.controls[i][1]; q += k * z.controls[i][2]; w += k;
    }
    return [x / w, y / w, q / w];
}

/**
 * A rational cubic Bézier cut at `t ∈ (0, 1)` (homogeneous de Casteljau):
 * the piece before and the piece after.
 * @internal
 */
export function splitBezier(z: ImportBezier, t: number): [ImportBezier, ImportBezier] {
    let row: H[] = z.controls.map((c, i) => [c[0] * z.weights[i], c[1] * z.weights[i], c[2] * z.weights[i], z.weights[i]] as H);
    const left: H[] = [row[0]], right: H[] = [row[3]];
    for (let r = 1; r < 4; r++) {
        row = row.slice(0, -1).map((q, i) => lerpH(q, row[i + 1], t));
        left.push(row[0]);
        right.unshift(row[row.length - 1]);
    }
    const back = (P: H[]): ImportBezier => ({
        controls: P.map((q) => [q[0] / q[3], q[1] / q[3], q[2] / q[3]]) as ImportBezier['controls'],
        weights: P.map((q) => q[3]) as ImportBezier['weights'],
    });
    return [back(left), back(right)];
}

/**
 * Bézier pieces end to end as one clamped NURBS curve, its parameter 0 to
 * the number of pieces.
 * @internal
 */
export function joinPieces(pieces: ImportBezierN[]): ImportNurbsCurve {
    const p = pieces[0].controls.length - 1;
    const controls: Vec3[] = [pieces[0].controls[0]];
    const weights: number[] = [pieces[0].weights[0]];
    const knots: number[] = Array(p + 1).fill(0);
    pieces.forEach((z, k) => {
        // Scaled so the piece's first weight is the last one written: the same curve, a continuous net.
        const f = weights[weights.length - 1] / z.weights[0];
        for (let i = 1; i <= p; i++) { controls.push(z.controls[i]); weights.push(z.weights[i] * f); }
        pushAll(knots, Array(k + 1 < pieces.length ? p : p + 1).fill(k + 1));
    });
    return { degree: p, knots, controls, weights };
}
