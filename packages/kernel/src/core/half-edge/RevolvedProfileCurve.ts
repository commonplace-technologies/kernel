/**
 * A Bézier or ellipse in a revolved solid's profile, and its fitted
 * parallel (`RevolvedHollow`).
 *
 * The curve parallel to a cubic Bézier is no polynomial or rational curve
 * (except for the Pythagorean-hodograph cubics), and the curve parallel to
 * an ellipse is an algebraic curve of degree eight, so neither is a curve
 * the kernel carries. The copy of such a profile curve at a distance is a
 * chain of cubic Béziers fitted to the true parallel within
 * `REVOLVED_OFFSET_FIT_REL` of the profile's size: each piece is a
 * geometric Hermite cubic (its ends and end tangents on the parallel,
 * shared by the pieces either side, so the chain is smooth), the lengths of
 * its two handles chosen by linear least squares over points of the
 * parallel, a piece that strays too far split in two. Each piece then
 * revolves as any cubic Bézier profile does, exactly.
 *
 * Everything here works in the profile's `(r, z)` half-plane.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * A point or vector in the profile's `(r, z)` half-plane.
 * @internal
 */
export type V2 = { r: number; z: number };

/**
 * A profile curve on `t ∈ [0, 1]`, with its first two derivatives.
 * @internal
 */
export interface ProfileFn {
    at(t: number): V2;
    d1(t: number): V2;
    d2(t: number): V2;
}

/**
 * A parametric curve in `(r, z)` and its derivative: a carrier a corner is solved on.
 * @internal
 */
export interface Param {
    at(s: number): V2;
    der(s: number): V2;
}

const add = (p: V2, q: V2, s = 1): V2 => ({ r: p.r + s * q.r, z: p.z + s * q.z });
const sub = (p: V2, q: V2): V2 => ({ r: p.r - q.r, z: p.z - q.z });
const dot = (p: V2, q: V2) => p.r * q.r + p.z * q.z;
const len = (p: V2) => hypot2(p.r, p.z);
const scale = (p: V2, s: number): V2 => ({ r: p.r * s, z: p.z * s });

/** Points sampled along a curve to look for a fold. */
const FOLD_SAMPLES = 256;
/** Points of the parallel a piece is fitted to, and checked against. */
const FIT_SAMPLES = 16;
/** Rounds of re-reading the fit points' parameters on the piece. */
const FIT_ROUNDS = 3;
/** Gauss–Newton steps of a nearest-point solve. */
const NEAREST_STEPS = 12;
/** Newton–Raphson steps of a corner solve. */
const MEET_STEPS = 60;
/** The most pieces one curve's parallel is fitted with before it is refused. */
const MAX_PIECES = 512;

/**
 * A Bézier (plain or rational cubic) or ellipse edge curve read in the
 * profile's half-plane, running from `t = 0` at the walk's start when
 * `reversed` is false, or `null` for any other curve.
 * @param point a model point to `(r, z)`; `vector` a model vector to `(r, z)`.
 * @internal
 */
export function profileFnOf(curve: EdgeCurve, point: (p: Vector3) => V2, vector: (v: Vector3) => V2, reversed: boolean): ProfileFn | null {
    let fn: ProfileFn | null = null;
    if (curve.type === 'ellipse') {
        const c = point(curve.center);
        const u = vector(curve.axisU);
        const v = vector(curve.axisV);
        const s0 = curve.startAngle;
        const w = curve.sweepAngle;
        const cs = (t: number) => { const th = s0 + w * t; return [libm.cos(th), libm.sin(th)]; };
        fn = {
            at: (t) => { const [co, si] = cs(t); return add(add(c, u, co), v, si); },
            d1: (t) => { const [co, si] = cs(t); return add(scale(u, -w * si), v, w * co); },
            d2: (t) => { const [co, si] = cs(t); return add(scale(u, -w * w * co), v, -w * w * si); },
        };
    } else if (curve.type === 'bezier-cubic' || curve.type === 'rational-bezier-cubic') {
        const p = curve.controls.map(point);
        const wt = curve.type === 'rational-bezier-cubic' ? curve.weights : [1, 1, 1, 1];
        // Homogeneous control points: (w·P, w).
        const hx = p.map((q, i) => scale(q, wt[i]));
        const b0 = (t: number) => { const m = 1 - t; return [m * m * m, 3 * m * m * t, 3 * m * t * t, t * t * t]; };
        const b1 = (t: number) => { const m = 1 - t; return [-3 * m * m, 3 * m * m - 6 * m * t, 6 * m * t - 3 * t * t, 3 * t * t]; };
        const b2 = (t: number) => { const m = 1 - t; return [6 * m, -12 * m + 6 * t, 6 * m - 12 * t, 6 * t]; };
        const comb = (b: number[]) => {
            let x: V2 = { r: 0, z: 0 };
            let ww = 0;
            for (let i = 0; i < 4; i++) { x = add(x, hx[i], b[i]); ww += wt[i] * b[i]; }
            return { x, w: ww };
        };
        const evalAll = (t: number) => {
            const h0 = comb(b0(t)), h1 = comb(b1(t)), h2 = comb(b2(t));
            const P = scale(h0.x, 1 / h0.w);
            const P1 = scale(sub(h1.x, scale(P, h1.w)), 1 / h0.w);
            const P2 = scale(sub(sub(h2.x, scale(P1, 2 * h1.w)), scale(P, h2.w)), 1 / h0.w);
            return { P, P1, P2 };
        };
        fn = { at: (t) => evalAll(t).P, d1: (t) => evalAll(t).P1, d2: (t) => evalAll(t).P2 };
    }
    if (!fn || !reversed) return fn;
    const f = fn;
    return { at: (t) => f.at(1 - t), d1: (t) => scale(f.d1(1 - t), -1), d2: (t) => f.d2(1 - t) };
}

/**
 * The outward unit normal of `fn` at `t`: `side` is +1 when outward lies to
 * the right of the curve's direction, −1 to its left.
 * @internal
 */
export function normalAt(fn: ProfileFn, side: 1 | -1, t: number): V2 {
    const d = fn.d1(t);
    const l = len(d);
    return { r: (side * d.z) / l, z: (-side * d.r) / l };
}

/**
 * The parallel of `fn` at `d` (outward positive), as a carrier.
 * @internal
 */
export function parallelOf(fn: ProfileFn, side: 1 | -1, d: number): Param {
    return {
        at: (t) => add(fn.at(t), normalAt(fn, side, t), d),
        der: (t) => {
            const p1 = fn.d1(t);
            const p2 = fn.d2(t);
            const l = len(p1);
            // n = side·rot(P′)/|P′|, rot(v) = (v.z, −v.r); n′ = side·rot(P″)/|P′| − side·rot(P′)(P′·P″)/|P′|³.
            const k = dot(p1, p2) / (l * l * l);
            const nr = side * (p2.z / l - p1.z * k);
            const nz = side * (-p2.r / l + p1.r * k);
            return { r: p1.r + d * nr, z: p1.z + d * nz };
        },
    };
}

/**
 * Does the parallel of `fn` at `d` fold back on itself on `[ta, tb]`:
 * somewhere the distance reaches the curve's radius of curvature on that
 * side? (Sampled.)
 * @internal
 */
export function foldsWithin(fn: ProfileFn, side: 1 | -1, d: number, ta: number, tb: number): boolean {
    for (let i = 0; i <= FOLD_SAMPLES; i++) {
        const t = ta + ((tb - ta) * i) / FOLD_SAMPLES;
        const p1 = fn.d1(t);
        const p2 = fn.d2(t);
        const l = len(p1);
        // The parallel's speed over the curve's: 1 + d·side·(P″ × P′)/|P′|³.
        if (!(1 + (d * side * (p2.z * p1.r - p2.r * p1.z)) / (l * l * l) > 0)) return true;
    }
    return false;
}

/**
 * Where carriers `x` and `y` meet near `x(s0) ≈ y(u0)`, by Newton–Raphson
 * on both parameters; `null` when it does not settle.
 * @internal
 */
export function meetNear(x: Param, y: Param, s0: number, u0: number, tol: number): { s: number; u: number; p: V2 } | null {
    let s = s0;
    let u = u0;
    for (let k = 0; k < MEET_STEPS; k++) {
        const f = sub(x.at(s), y.at(u));
        if (len(f) <= tol) return { s, u, p: x.at(s) };
        const a = x.der(s);
        const b = y.der(u);
        // [a  −b] [ds du]ᵀ = −f
        const det = -a.r * b.z + a.z * b.r;
        if (!(Math.abs(det) > 0) || !Number.isFinite(det)) return null;
        const ds = (-f.r * -b.z - -f.z * -b.r) / det;
        const du = (a.r * -f.z - a.z * -f.r) / det;
        s += ds;
        u += du;
        if (!Number.isFinite(s) || !Number.isFinite(u)) return null;
    }
    const f = sub(x.at(s), y.at(u));
    return len(f) <= tol ? { s, u, p: x.at(s) } : null;
}

/**
 * The parameter of the point of `c` nearest `q`, from `t0`, by Gauss–Newton.
 * @internal
 */
export function nearestOn(c: Param, q: V2, t0: number): number {
    let t = t0;
    for (let k = 0; k < NEAREST_STEPS; k++) {
        const d = c.der(t);
        const dd = dot(d, d);
        if (!(dd > 0)) break;
        t -= dot(sub(c.at(t), q), d) / dd;
    }
    return t;
}

const bern = (u: number) => { const m = 1 - u; return [m * m * m, 3 * m * m * u, 3 * m * u * u, u * u * u]; };
const bezAt = (c: readonly V2[], u: number): V2 => {
    const b = bern(u);
    return { r: b[0] * c[0].r + b[1] * c[1].r + b[2] * c[2].r + b[3] * c[3].r, z: b[0] * c[0].z + b[1] * c[1].z + b[2] * c[2].z + b[3] * c[3].z };
};
const bezDer = (c: readonly V2[], u: number): V2 => {
    const m = 1 - u;
    const a = 3 * m * m, b = 6 * m * u, e = 3 * u * u;
    return { r: a * (c[1].r - c[0].r) + b * (c[2].r - c[1].r) + e * (c[3].r - c[2].r), z: a * (c[1].z - c[0].z) + b * (c[2].z - c[1].z) + e * (c[3].z - c[2].z) };
};

/** One geometric Hermite cubic on `o` over `[a, b]`, its handle lengths by linear least squares. */
function fitPiece(o: Param, a: number, b: number): V2[] {
    const q0 = o.at(a);
    const q3 = o.at(b);
    const t0 = o.der(a);
    const t1 = o.der(b);
    const T0 = scale(t0, 1 / len(t0));
    const T1 = scale(t1, 1 / len(t1));
    const chord = len(sub(q3, q0));
    const pts: V2[] = [];
    const us: number[] = [];
    for (let j = 1; j < FIT_SAMPLES; j++) {
        pts.push(o.at(a + ((b - a) * j) / FIT_SAMPLES));
        us.push(j / FIT_SAMPLES);
    }
    let ctrl: V2[] = [q0, add(q0, T0, chord / 3), add(q3, T1, -chord / 3), q3];
    for (let round = 0; round < FIT_ROUNDS; round++) {
        // Residual R = O − (b0 + b1)·Q0 − (b2 + b3)·Q3 = α·b1·T0 − β·b2·T1.
        let s11 = 0, s12 = 0, s22 = 0, r1 = 0, r2 = 0;
        const c01 = dot(T0, T1);
        for (let j = 0; j < pts.length; j++) {
            const bb = bern(us[j]);
            const R = sub(sub(pts[j], scale(q0, bb[0] + bb[1])), scale(q3, bb[2] + bb[3]));
            s11 += bb[1] * bb[1];
            s22 += bb[2] * bb[2];
            s12 += -bb[1] * bb[2] * c01;
            r1 += bb[1] * dot(T0, R);
            r2 += -bb[2] * dot(T1, R);
        }
        const det = s11 * s22 - s12 * s12;
        const alpha = (r1 * s22 - s12 * r2) / det;
        const beta = (s11 * r2 - s12 * r1) / det;
        if (!(alpha > 0) || !(beta > 0) || !Number.isFinite(alpha + beta)) break;
        ctrl = [q0, add(q0, T0, alpha), add(q3, T1, -beta), q3];
        // Re-read each point's parameter on the piece (Gauss–Newton).
        for (let j = 0; j < pts.length; j++) us[j] = Math.min(1, Math.max(0, nearestOn({ at: (u) => bezAt(ctrl, u), der: (u) => bezDer(ctrl, u) }, pts[j], us[j])));
    }
    return ctrl;
}

/** How far the piece `ctrl` strays from the parallel `o` on `[a, b]`. */
function strayOf(o: Param, a: number, b: number, ctrl: readonly V2[]): number {
    let worst = 0;
    for (let j = 1; j < 2 * FIT_SAMPLES; j++) {
        const u = j / (2 * FIT_SAMPLES);
        const q = bezAt(ctrl, u);
        const t = nearestOn(o, q, a + (b - a) * u);
        worst = Math.max(worst, len(sub(o.at(t), q)));
    }
    return worst;
}

/**
 * The parallel of `fn` at `d` over `[ta, tb]`, as cubic Bézier pieces in
 * walk order (each four control points, the pieces sharing their ends),
 * every piece within `tol` of the true parallel; `null` when it needs more
 * than `MAX_PIECES`.
 * @internal
 */
export function fitParallel(fn: ProfileFn, side: 1 | -1, d: number, ta: number, tb: number, tol: number): V2[][] | null {
    const o = parallelOf(fn, side, d);
    const out: V2[][] = [];
    const stack: [number, number][] = [[ta, tb]];
    while (stack.length > 0) {
        const [a, b] = stack.pop()!;
        const ctrl = fitPiece(o, a, b);
        if (strayOf(o, a, b, ctrl) <= tol) { out.push(ctrl); continue; }
        if (out.length + stack.length + 2 > MAX_PIECES) return null;
        const m = 0.5 * (a + b);
        // Last pushed is fitted first: keep walk order.
        stack.push([m, b], [a, m]);
    }
    return out;
}
