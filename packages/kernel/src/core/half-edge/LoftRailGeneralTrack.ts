/**
 * ADR-027 L4 — the wall edge of a rail loft whose rails do not share one
 * denominator (an arc beside a cubic Bézier rail, two conics turning by
 * different angles), carried exactly as a rational Bézier of the degree
 * the blend has. See `LoftRailMath.ts` for the derivation this completes.
 *
 * ## The track
 *
 * Every rail piece is a homogeneous Bézier in one parameter `t`: a line
 * `(a, 1), (b, 1)`, a conic its rational quadratic (weights `1, cos(Δ/2),
 * 1`, so walked in its rational parameter, not its angle), a cubic its
 * controls at weight 1. Write piece `k` as `N_k(t) / W_k(t)`. The corner's
 * track is
 *
 *     track(t) = L(t) + Σ w_k · N_k(t) / W_k(t),   L linear,
 *
 * so over the product `D` of the distinct denominators
 *
 *     track(t) = (L·D + Σ w_k · N_k · D / W_k) / D,
 *
 * a rational Bézier of degree at most `1 + deg D` (or the largest
 * `deg N_k + deg D − deg W_k`): degree 5 for an arc beside a cubic, or for
 * two conics of different turn. Every coefficient of `D` is positive (a
 * product of Bernstein polynomials with positive coefficients), so the
 * weights are. Where the pieces share a denominator this is the rational
 * cubic `LoftRailMath.rationalTrack` already makes; it is used only where
 * that one is not.
 *
 * ## The walls
 *
 * A wall is ruled between two corners' tracks at equal `t`. A face of the
 * `ruled` kind reads its rails in their own parameters, an arc by its
 * angle, so a wall that has a conic for a long edge is carried by value
 * instead: a `trimmed-rail` whose rails are the two long edges as rational
 * Béziers in `t` (the conic as its rational quadratic), the same surface
 * point for point. A wall of two Bézier edges is `ruled` on its own edges,
 * which a ruled face reads at their own `t`, the parameter they share.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { BezierGeneralEdgeCurve, BezierKindCurve, EdgeCurve, RationalBezierCubic, RationalBezierGeneralEdgeCurve } from './EdgeCurve';
import { bezierOfKind, bezierWeights, isBezierKind, narrowestBezierKind } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import { railPairNormal, type RailPairValue } from '../math/RailPairEval';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * A homogeneous control: `w·P` and `w`.
 * @internal
 */
export type H4 = [number, number, number, number];

/**
 * A track of general degree.
 * @internal
 */
export type GeneralTrackCurve = RationalBezierCubic | RationalBezierGeneralEdgeCurve | BezierGeneralEdgeCurve;

/** `C(n, k)`. */
function binom(n: number, k: number): number {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
}

/** The Bernstein coefficients of the product of two scalar Bernstein polynomials. */
function productScalar(a: readonly number[], b: readonly number[]): number[] {
    const m = a.length - 1, n = b.length - 1;
    const out = new Array<number>(m + n + 1).fill(0);
    for (let i = 0; i <= m; i++) {
        for (let j = 0; j <= n; j++) out[i + j] += (binom(m, i) * binom(n, j) / binom(m + n, i + j)) * a[i] * b[j];
    }
    return out;
}

/** A scalar Bernstein polynomial times a point-valued one (`[x, y, z]` coefficients). */
function productPoint(a: readonly number[], p: readonly (readonly number[])[]): number[][] {
    const m = a.length - 1, n = p.length - 1;
    const out = Array.from({ length: m + n + 1 }, () => [0, 0, 0]);
    for (let i = 0; i <= m; i++) {
        for (let j = 0; j <= n; j++) {
            const f = (binom(m, i) * binom(n, j) / binom(m + n, i + j)) * a[i];
            for (let x = 0; x < 3; x++) out[i + j][x] += f * p[j][x];
        }
    }
    return out;
}

/** Bernstein coefficients (any width) raised to degree `to`. */
function elevate<T extends readonly number[]>(c: readonly T[], to: number): number[][] {
    let cur = c.map((v) => [...v]);
    while (cur.length - 1 < to) {
        const n = cur.length - 1;
        const next: number[][] = [cur[0].slice()];
        for (let i = 1; i <= n; i++) next.push(cur[i].map((v, x) => (i / (n + 1)) * cur[i - 1][x] + (1 - i / (n + 1)) * v));
        next.push(cur[n].slice());
        cur = next;
    }
    return cur;
}

/** Are two scalar Bernstein polynomials equal (raised to one degree)? */
function samePoly(a: readonly number[], b: readonly number[], tol: number): boolean {
    const n = Math.max(a.length, b.length) - 1;
    const x = elevate(a.map((v) => [v]), n), y = elevate(b.map((v) => [v]), n);
    return x.every((v, i) => Math.abs(v[0] - y[i][0]) <= tol);
}

const isOne = (w: readonly number[], tol: number) => w.every((v) => Math.abs(v - 1) <= tol);

/**
 * The track `L + Σ w_k · N_k / W_k` over one interval as a rational Bézier
 * in the pieces' shared parameter: `nets[k]` piece `k` homogeneous, `lin0`
 * and `lin1` the linear part at the interval's ends, `a` and `b` the edge's
 * ends. `undefined` when the result misses its ends by more than `tol`.
 * @internal
 */
export function generalTrack(
    contrib: readonly { w: number; net: readonly H4[] }[],
    lin0: Vector3,
    lin1: Vector3,
    a: Vector3,
    b: Vector3,
    tol: number,
): GeneralTrackCurve | undefined {
    if (contrib.length === 0) return undefined;
    const wTol = TOLERANCES.derivedFollowRel;
    // The distinct denominators that are not 1.
    const dens: number[][] = [];
    const denOf = contrib.map(({ net }) => {
        const w = net.map((h) => h[3]);
        if (isOne(w, wTol)) return -1;
        const k = dens.findIndex((d) => samePoly(d, w, wTol));
        if (k >= 0) return k;
        dens.push(w);
        return dens.length - 1;
    });
    const productExcept = (skip: number): number[] => dens.reduce<number[]>((acc, d, k) => (k === skip ? acc : productScalar(acc, d)), [1]);
    const D = productExcept(-1);
    const terms: number[][][] = [productPoint(D, [lin0.toArray(), lin1.toArray()])];
    contrib.forEach(({ w, net }, k) => {
        const pts = net.map((h) => [w * h[0], w * h[1], w * h[2]]);
        terms.push(productPoint(productExcept(denOf[k]), pts));
    });
    const n = Math.max(D.length - 1, ...terms.map((t) => t.length - 1));
    const num = Array.from({ length: n + 1 }, () => [0, 0, 0]);
    for (const t of terms) elevate(t, n).forEach((v, i) => { for (let x = 0; x < 3; x++) num[i][x] += v[x]; });
    const weights = elevate(D.map((v) => [v]), n).map((v) => v[0]);
    if (!weights.every((w) => w > 0 && Number.isFinite(w))) return undefined;
    const controls = num.map((v, i) => new Vector3(v[0], v[1], v[2]).divideScalar(weights[i]));
    if (controls[0].distanceTo(a) > tol || controls[n].distanceTo(b) > tol) return undefined;
    controls[0] = a.clone();
    controls[n] = b.clone();
    const rational = !isOne(weights, wTol);
    const c = narrowestBezierKind(controls, rational ? weights : null);
    // A polynomial cubic is `trackCurve`'s own case; never reached here.
    return c.type === 'bezier-cubic' ? undefined : c;
}

/**
 * A Bézier edge's homogeneous controls, walked from `from`.
 * @internal
 */
export function bezierNet(c: EdgeCurve, from: Vector3): H4[] | null {
    if (!isBezierKind(c)) return null;
    const w = bezierWeights(c);
    const net = c.controls.map((q, m) => {
        const k = w ? w[m] : 1;
        return [q.x * k, q.y * k, q.z * k, k] as H4;
    });
    const first = c.controls[0], last = c.controls[c.controls.length - 1];
    return first.distanceToSquared(from) <= last.distanceToSquared(from) ? net : net.reverse();
}

/** A homogeneous net as the rational Bézier rail it is (a polynomial one where every weight is 1). */
function netCurve(net: readonly H4[]): RationalBezierGeneralEdgeCurve | BezierGeneralEdgeCurve | RationalBezierCubic | ReturnType<typeof narrowestBezierKind> {
    const weights = net.map((h) => h[3]);
    const controls = net.map((h) => new Vector3(h[0], h[1], h[2]).divideScalar(h[3]));
    return narrowestBezierKind(controls, isOne(weights, TOLERANCES.derivedFollowRel) ? null : weights);
}

/**
 * The wall ruled at equal `t` between two long edges given as homogeneous
 * nets (`A` from the first ring to the next, `B` likewise), by value:
 * a `trimmed-rail` facing the way `corners` (the wall's loop) runs.
 * `null` when it has no side to face.
 * @internal
 */
export function generalWall(A: readonly H4[], B: readonly H4[], corners: readonly Vector3[]): FaceSurface | null {
    let rails: RailPairValue = { railA: netCurve(A), railB: netCurve(B) };
    const n = new Vector3();
    for (let i = 0; i < corners.length; i++) {
        const p = corners[i], q = corners[(i + 1) % corners.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    const s = railPairNormal(rails, 0.5, 0.5).dot(n);
    if (!(Math.abs(s) > 0)) return null;
    if (s < 0) rails = { railA: rails.railB, railB: rails.railA };
    return { kind: 'trimmed-rail', rails, sourceKind: 'ruled' };
}

/** A Bézier kind's homogeneous controls, from its `t = 0` end. */
function netOf(c: BezierKindCurve): H4[] {
    const w = bezierWeights(c);
    return c.controls.map((q, m) => {
        const k = w ? w[m] : 1;
        return [q.x * k, q.y * k, q.z * k, k] as H4;
    });
}

/** A homogeneous net back to a curve of `c`'s kind. */
function ofKind(c: BezierKindCurve, net: readonly H4[]): BezierKindCurve {
    const controls = net.map((h) => new Vector3(h[0], h[1], h[2]).divideScalar(h[3]));
    return bezierOfKind(c.type, controls, bezierWeights(c) ? net.map((h) => h[3]) : null);
}

/** De Casteljau at `t`: the nets of `[0, t]` and `[t, 1]`. */
function splitNet(net: readonly H4[], t: number): [H4[], H4[]] {
    let row = net.map((h) => [...h] as H4);
    const left: H4[] = [row[0]], right: H4[] = [row[row.length - 1]];
    while (row.length > 1) {
        row = row.slice(1).map((h, i) => row[i].map((v, x) => (1 - t) * v + t * h[x]) as H4);
        left.push(row[0]);
        right.unshift(row[row.length - 1]);
    }
    return [left, right];
}

/**
 * A Bézier kind over its own `[t0, t1]` (the same curve, cut), of the same
 * kind; the weights scaled so the first is 1 where it is rational.
 * @internal
 */
export function subBezier(c: BezierKindCurve, t0: number, t1: number): BezierKindCurve {
    let net = netOf(c);
    if (t1 < 1) net = splitNet(net, t1)[0];
    if (t0 > 0) net = splitNet(net, t1 > 0 ? t0 / t1 : 0)[1];
    const w0 = net[0][3];
    return ofKind(c, net.map((h) => h.map((v) => v / w0) as H4));
}

/**
 * A Bézier kind walked the other way.
 * @internal
 */
export function reversedBezier(c: BezierKindCurve): BezierKindCurve {
    return ofKind(c, [...netOf(c)].reverse());
}

/**
 * A Bézier kind moved by `d`.
 * @internal
 */
export function translatedBezier(c: BezierKindCurve, d: Vector3): BezierKindCurve {
    return bezierOfKind(c.type, c.controls.map((p) => p.clone().add(d)), bezierWeights(c) ? [...bezierWeights(c)!] : null);
}
