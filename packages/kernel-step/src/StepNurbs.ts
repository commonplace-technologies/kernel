/**
 * ADR-114 — the kernel's curves as NURBS, for STEP's B-spline entities:
 * conics as rational quadratics, Béziers as single-span B-splines, rails
 * made compatible for a degree-(p, 1) ruled surface, and an error-bounded
 * cubic fit for curves with no closed NURBS form (D4).
 *
 * Everything here is in [0, 1].
 *
 * @module
 */
import { Matrix4, Vector3 } from '@commonplace-technologies/kernel/step-support';
import type { BezierCurve, EdgeCurve, RationalBezierCubic } from '@commonplace-technologies/kernel/step-support';
import type { RailCurveValue } from '@commonplace-technologies/kernel/step-support';
import { decomposeNurbsToRationalBeziers, type NurbsCurveCubic } from '@commonplace-technologies/kernel/step-support';
import { basisInto, findSpan } from '@commonplace-technologies/kernel/step-support';
import { PARAM_RESOLUTION, RESOLUTION_REL, UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { NURBS_COEFFICIENT_MATCH, NURBS_DIFFERENCE_STEP, NURBS_EQUAL_WEIGHT_REL } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';

/**
 * A NURBS curve on [0, 1]: degree, full clamped knot vector, controls,
 * weights (`null` when every weight is 1).
 * @internal
 */
export interface Nurbs {
    degree: number;
    knots: number[];
    controls: Vector3[];
    weights: number[] | null;
    /**
     * A conic's rational parameter, which is not the angle fraction the
     * kernel reads it at: it pairs exactly only with a conic of the same
     * sweep (see {@link compatibleRails}).
     */
    conic?: true;
}

/**
 * `C + cos θ·U + sin θ·V` for θ from `start` to `start + sweep`, as a
 * rational quadratic in equal spans of at most 90°. Its parameter is not
 * the angle fraction, but every conic of the same sweep shares it, which
 * is what pairs two rails exactly (see {@link compatibleRails}).
 * @internal
 */
export function conicNurbs(center: Vector3, U: Vector3, V: Vector3, start: number, sweep: number): Nurbs {
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - PARAM_RESOLUTION));
    const d = sweep / n;
    const w = libm.cos(d / 2);
    const at = (th: number, r: number): Vector3 =>
        center.clone().addScaledVector(U, r * libm.cos(th)).addScaledVector(V, r * libm.sin(th));
    const controls: Vector3[] = [at(start, 1)];
    const weights: number[] = [1];
    const knots = [0, 0, 0];
    for (let i = 0; i < n; i++) {
        const t0 = start + i * d;
        controls.push(at(t0 + d / 2, 1 / w), at(t0 + d, 1));
        weights.push(w, 1);
        if (i < n - 1) knots.push((i + 1) / n, (i + 1) / n);
    }
    knots.push(1, 1, 1);
    return { degree: 2, knots, controls, weights, conic: true };
}

function bezierNurbs(controls: readonly Vector3[], weights: readonly number[] | null): Nurbs {
    const p = controls.length - 1;
    return {
        degree: p,
        knots: [...Array(p + 1).fill(0), ...Array(p + 1).fill(1)],
        controls: controls.map((c) => c.clone()),
        weights: weights ? [...weights] : null,
    };
}

/**
 * A curve (an edge's, or a rail's) as NURBS in its own parameter `t`;
 * `null` when it has no closed form here (trims, intersection curves).
 * A `line` needs its two ends.
 * @internal
 */
export function curveNurbs(c: EdgeCurve | RailCurveValue, ends?: [Vector3, Vector3]): Nurbs | null {
    switch (c.type) {
        case 'line':
            return ends ? bezierNurbs(ends, null) : null;
        case 'segment':
            return bezierNurbs([c.a, c.b], null);
        case 'arc': {
            const x = c.refAxis.clone().normalize();
            const y = c.normal.clone().cross(x).normalize();
            return conicNurbs(c.center, x.multiplyScalar(c.radius), y.multiplyScalar(c.radius), c.startAngle, c.sweepAngle);
        }
        case 'ellipse':
            return conicNurbs(c.center, c.axisU, c.axisV, c.startAngle, c.sweepAngle);
        case 'bezier-cubic':
        case 'bezier-general':
            return bezierNurbs(c.controls, null);
        case 'rational-bezier-cubic':
        case 'rational-bezier-general':
            return bezierNurbs(c.controls, c.weights);
        default:
            return null;
    }
}

/**
 * The same curve run from `t = 1` to `t = 0`.
 * @internal
 */
export function reverseNurbs(n: Nurbs): Nurbs {
    return {
        degree: n.degree,
        knots: n.knots.map((k) => 1 - k).reverse(),
        controls: [...n.controls].reverse(),
        weights: n.weights ? [...n.weights].reverse() : null,
        ...(n.conic ? { conic: true as const } : {}),
    };
}

/**
 * The curve's controls taken through `m` (exact: NURBS are affine-invariant).
 * @internal
 */
export function transformNurbs(n: Nurbs, m: Matrix4): Nurbs {
    return { ...n, knots: [...n.knots], controls: n.controls.map((c) => c.clone().applyMatrix4(m)), weights: n.weights ? [...n.weights] : null };
}

function hasInteriorKnots(n: Nurbs): boolean {
    return n.knots.length > 2 * (n.degree + 1);
}

/** A single-span (Bézier) NURBS raised one degree, exactly. */
function elevateBezier(n: Nurbs): Nurbs {
    const p = n.degree;
    const w = n.weights ?? n.controls.map(() => 1);
    const h = n.controls.map((c, i) => [c.x * w[i], c.y * w[i], c.z * w[i], w[i]]);
    const out: number[][] = [h[0]];
    for (let i = 1; i <= p; i++) {
        const a = i / (p + 1);
        out.push(h[i - 1].map((v, k) => a * v + (1 - a) * h[i][k]));
    }
    out.push(h[p]);
    return {
        degree: p + 1,
        knots: [...Array(p + 2).fill(0), ...Array(p + 2).fill(1)],
        controls: out.map((q) => new Vector3(q[0] / q[3], q[1] / q[3], q[2] / q[3])),
        weights: n.weights ? out.map((q) => q[3]) : null,
    };
}

const sameNumbers = (a: readonly number[], b: readonly number[], eps: number): boolean =>
    a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= eps);

// ── Polynomials in Bernstein form ───────────────────────────────────

const binomial = (n: number, k: number): number => {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
};

/**
 * The Bernstein coefficients of `f·g`, `f` of degree `m` with vector
 * coefficients `a` (any length, the same for each), `g` of degree `n` with
 * scalar coefficients `b`: `c_k = Σ_{i+j=k} C(m,i)·C(n,j) / C(m+n,k) · a_i·b_j`.
 */
function bernsteinProduct(a: readonly (readonly number[])[], b: readonly number[]): number[][] {
    const m = a.length - 1;
    const n = b.length - 1;
    const dim = a[0].length;
    const out: number[][] = [];
    for (let k = 0; k <= m + n; k++) {
        const c = new Array<number>(dim).fill(0);
        for (let i = Math.max(0, k - n); i <= Math.min(m, k); i++) {
            const f = (binomial(m, i) * binomial(n, k - i)) / binomial(m + n, k) * b[k - i];
            for (let d = 0; d < dim; d++) c[d] += f * a[i][d];
        }
        out.push(c);
    }
    return out;
}

/** The derivative's Bernstein coefficients: degree `n − 1`, `n·(c_{i+1} − c_i)`. */
function bernsteinDerivative(a: readonly (readonly number[])[]): number[][] {
    const n = a.length - 1;
    return a.slice(0, n).map((c, i) => c.map((x, d) => n * (a[i + 1][d] - x)));
}

/** The same polynomial one degree up. */
function bernsteinElevate(a: readonly (readonly number[])[]): number[][] {
    const n = a.length - 1;
    return Array.from({ length: n + 2 }, (_, k) => a[0].map((_, d) => {
        const lo = k > 0 ? (k / (n + 1)) * a[k - 1][d] : 0;
        const hi = k <= n ? (1 - k / (n + 1)) * a[k][d] : 0;
        return lo + hi;
    }));
}

/** A single-span curve's homogeneous controls `(w·P, w)`. */
function homogeneous(n: Nurbs): number[][] {
    return n.controls.map((c, i) => {
        const w = n.weights ? n.weights[i] : 1;
        return [c.x * w, c.y * w, c.z * w, w];
    });
}

/** A single-span NURBS from homogeneous Bernstein coefficients. */
function fromHomogeneous(h: readonly (readonly number[])[]): Nurbs {
    const p = h.length - 1;
    return {
        degree: p,
        knots: [...Array(p + 1).fill(0), ...Array(p + 1).fill(1)],
        controls: h.map((q) => new Vector3(q[0] / q[3], q[1] / q[3], q[2] / q[3])),
        weights: h.map((q) => q[3]),
    };
}

/**
 * Two single-span rails whose weights differ, over one denominator:
 * `A = N_A / w_A` becomes `(N_A·w_B) / (w_A·w_B)` and `B` likewise, both of
 * degree `p_A + p_B`, so the blend `(1 − v)·A + v·B` is the degree-(p, 1)
 * surface through their rows, exactly, in the rails' own parameter.
 */
function commonDenominator(a: Nurbs, b: Nurbs): [Nurbs, Nurbs] {
    const ha = homogeneous(a);
    const hb = homogeneous(b);
    const wa = ha.map((q) => q[3]);
    const wb = hb.map((q) => q[3]);
    return [fromHomogeneous(bernsteinProduct(ha, wb)), fromHomogeneous(bernsteinProduct(hb, wa))];
}

/**
 * The curve `c(t) + s·k·c′(t)` of a rational Bézier directrix `c`
 * (degree `n`): over `w²` it is a rational Bézier of degree `2n`,
 * `(X·w + s·k·(X′·w − X·w′)) / w²` with `X = Σ B_i·w_i·P_i`. `k` scales the
 * derivative (a NURBS piece's `1 / (hi − lo)`).
 */
function tangentLineCurve(controls: readonly Vector3[], weights: readonly number[], s: number, k: number): Nurbs {
    const h = controls.map((c, i) => [c.x * weights[i], c.y * weights[i], c.z * weights[i], weights[i]]);
    const w = weights.map((x) => [x]);
    const X = h.map((q) => q.slice(0, 3));
    const Xw = bernsteinProduct(X, weights);
    const ww = bernsteinProduct(w, weights).map((q) => q[0]);
    const dw = bernsteinDerivative(w).map((q) => q[0]);
    const lead = bernsteinProduct(bernsteinDerivative(X), weights);
    const trail = bernsteinProduct(X, dw);
    const dc = bernsteinElevate(lead.map((q, i) => q.map((x, d) => x - trail[i][d])));
    return fromHomogeneous(Xw.map((q, i) => [...q.map((x, d) => x + s * k * dc[i][d]), ww[i]]));
}

/**
 * ADR-031 §8 — the two `s`-curves `c(t) + s·c′(t)` at `s0` and `s1` of a
 * tangent developable over a rational cubic or cubic NURBS directrix, as
 * NURBS in the surface's own `t` (degree 6, over the denominator `w²`; a
 * NURBS directrix one span per piece, joined with knots of multiplicity 6).
 * The two share degree, knots and weights, so the degree-(6, 1) surface
 * through them is the kernel's exactly. `null` for a Bézier directrix
 * (its rails are cubic Béziers already) or when the pieces do not join
 * (a directrix whose tangent jumps).
 * @internal
 */
export function tangentDevelopableRailNurbs(
    directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic,
    s0: number,
    s1: number,
): [Nurbs, Nurbs] | null {
    if ('type' in directrix) {
        if (directrix.type !== 'rational-bezier-cubic') return null;
        return [tangentLineCurve(directrix.controls, directrix.weights, s0, 1), tangentLineCurve(directrix.controls, directrix.weights, s1, 1)];
    }
    // The pieces and their breaks in the normalized t, as the kernel's
    // evaluator reads them (`TangentDevelopableMath.dispatchNurbsT`).
    const pieces = decomposeNurbsToRationalBeziers(directrix);
    const p = 3;
    const n = directrix.controls.length - 1;
    const u0 = directrix.knots[p];
    const range = directrix.knots[n + 1] - u0;
    const breaks = [0];
    for (let i = p + 1; i <= n; i++) {
        const u = directrix.knots[i];
        if (u !== directrix.knots[i - 1] && breaks[breaks.length - 1] !== (u - u0) / range) breaks.push((u - u0) / range);
    }
    breaks.push(1);
    if (breaks.length !== pieces.length + 1) return null;
    const join = (s: number): Nurbs | null => {
        const spans = pieces.map((piece, j) => tangentLineCurve(piece.controls, piece.weights, s, 1 / (breaks[j + 1] - breaks[j])));
        const out: Nurbs = { degree: 6, knots: Array(7).fill(0), controls: [...spans[0].controls], weights: [...spans[0].weights!] };
        for (let j = 1; j < spans.length; j++) {
            const prev = out.controls[out.controls.length - 1];
            const first = spans[j].controls[0];
            const size = Math.max(1, prev.length());
            if (prev.distanceTo(first) > RESOLUTION_REL * size) return null;
            // A rational Bézier is unchanged by scaling its weights: match
            // the shared control's weight.
            const r = out.weights![out.weights!.length - 1] / spans[j].weights![0];
            out.knots.push(...Array(6).fill(breaks[j]));
            out.controls.push(...spans[j].controls.slice(1));
            out.weights!.push(...spans[j].weights!.slice(1).map((x) => x * r));
        }
        out.knots.push(...Array(7).fill(1));
        return out;
    };
    const a = join(s0);
    const b = join(s1);
    return a && b ? [a, b] : null;
}

/** Every control the same point: the curve is that point. */
function isPointNurbs(n: Nurbs): boolean {
    return n.controls.every((p) => p.equals(n.controls[0]));
}

/** The point `p` as a NURBS of `n`'s degree, knots and weights. */
function pointLike(n: Nurbs, p: Vector3): Nurbs {
    return { ...n, knots: [...n.knots], controls: n.controls.map(() => p.clone()), weights: n.weights ? [...n.weights] : null };
}

/**
 * Two rails brought to one degree, one knot vector and one parameter map,
 * so that the degree-(p, 1) surface through them is the kernel's
 * `(1 − v)·A(u) + v·B(u)` exactly. `null` when that needs a
 * reparameterization (a conic paired with a line, conics of unequal sweep):
 * those surfaces are fitted instead.
 *
 * Exact cases: two single-span curves read at their own parameter (lines,
 * Béziers: the lower is degree-elevated when both are polynomial, and
 * rational ones are put over one denominator, {@link commonDenominator}),
 * two NURBS with equal degree, knots and weights (conics of one sweep,
 * whose parameter maps to the same angle fraction), and any rail paired
 * with a point (a cone tip's apex): the point is written in the other
 * rail's degree, knots and weights, every control at the apex, which is
 * the apex at every parameter, so no parameter map has to agree.
 * @internal
 */
export function compatibleRails(a: Nurbs, b: Nurbs): [Nurbs, Nurbs] | null {
    if (isPointNurbs(b)) return [a, pointLike(a, b.controls[0])];
    if (isPointNurbs(a)) return [pointLike(b, a.controls[0]), b];
    // A conic's NURBS parameter is not the kernel's angle fraction: only
    // another conic of the same sweep shares its map.
    if (!!a.conic !== !!b.conic) return null;
    if (!hasInteriorKnots(a) && !hasInteriorKnots(b)) {
        // The rational blend of two rows equals the blend of the two curves
        // only when the rows' weights agree; equal weights within one curve
        // make it polynomial (its weights drop out).
        const flat = (n: Nurbs): Nurbs | null =>
            !n.weights || n.weights.every((w) => Math.abs(w - n.weights![0]) <= NURBS_EQUAL_WEIGHT_REL * Math.abs(w)) ? { ...n, weights: null } : null;
        const fa = flat(a);
        const fb = flat(b);
        if (fa && fb) {
            a = fa;
            b = fb;
            while (a.degree < b.degree) a = elevateBezier(a);
            while (b.degree < a.degree) b = elevateBezier(b);
            return [a, b];
        }
        if (a.weights && b.weights && a.degree === b.degree && sameNumbers(a.weights, b.weights, NURBS_COEFFICIENT_MATCH)) return [a, b];
        // Two conics of unequal sweep do not share a parameter map.
        return a.conic ? null : commonDenominator(a, b);
    }
    if (a.degree !== b.degree || !sameNumbers(a.knots, b.knots, UNIT_ZERO)) return null;
    const wa = a.weights ?? a.controls.map(() => 1);
    const wb = b.weights ?? b.controls.map(() => 1);
    if (!sameNumbers(wa, wb, UNIT_ZERO)) return null;
    return [a, b];
}

/**
 * `C(t)` by Cox–de Boor.
 * @internal
 */
export function evalNurbs(n: Nurbs, t: number): Vector3 {
    const p = n.degree;
    const span = findSpan(n.knots, n.controls.length, p, t);
    if (EVAL_N.length <= p) EVAL_N = new Float64Array(2 * (p + 1));
    const N = basisInto(n.knots, span, p, t, EVAL_N);
    const out = new Vector3();
    let ws = 0;
    for (let j = 0; j <= p; j++) {
        const i = span - p + j;
        const w = n.weights ? n.weights[i] : 1;
        out.addScaledVector(n.controls[i], N[j] * w);
        ws += N[j] * w;
    }
    return out.divideScalar(ws);
}

/** {@link evalNurbs}'s basis, grown on demand. */
let EVAL_N = new Float64Array(8);

/**
 * The result of {@link fitCurve}: the cubic B-spline and the largest
 * distance from the curve found at the check points.
 * @internal
 */
export interface FittedCurve {
    nurbs: Nurbs;
    error: number;
}

/**
 * ADR-114 D4 — `at` (a curve on [0, 1] with no NURBS form) as a cubic
 * B-spline within `tol` ({@link fitCurves} with one curve).
 * @internal
 */
export function fitCurve(at: (t: number) => Vector3, tol: number, breaks: readonly number[] = []): FittedCurve {
    const fit = fitCurves([at], tol, breaks);
    return { nurbs: fit.nurbs[0], error: fit.error };
}

/**
 * ADR-114 D4 — curves on [0, 1] with no NURBS form as cubic B-splines on
 * ONE knot vector, each within `tol`: cubic Hermite spans, each split
 * until three check points inside it are within `tol` of every curve.
 * Sharing the knots is what makes two fitted rails a degree-(3, 1)
 * surface whose rulings join `at[0](t)` to `at[1](t)`, the pairing the
 * kernel's surface has.
 *
 * Tangents are one-sided second-order differences inside each span, so a
 * curve whose parameter speed jumps at a chart node (an ADR-106
 * intersection curve) is followed piece by piece. Spans meet with triple
 * knots: the result passes through every span end. `breaks` are
 * parameters that must be span ends.
 * @internal
 */
export function fitCurves(at: readonly ((t: number) => Vector3)[], tol: number, breaks: readonly number[] = []): { nurbs: Nurbs[]; error: number } {
    const MAX_DEPTH = 18;
    const MAX_SPANS = 4096;
    type Span = { a: number; b: number; p: Vector3[][] };
    // One-sided second-order differences, inside the span.
    const hermite = (f: (t: number) => Vector3, a: number, b: number): Vector3[] => {
        const pa = f(a);
        const pb = f(b);
        const len = b - a;
        const e = Math.min(NURBS_DIFFERENCE_STEP, len / 8);
        const da = f(a + e).multiplyScalar(4).sub(pa.clone().multiplyScalar(3)).sub(f(a + 2 * e)).divideScalar(2 * e);
        const db = pb.clone().multiplyScalar(3).sub(f(b - e).multiplyScalar(4)).add(f(b - 2 * e)).divideScalar(2 * e);
        return [pa, pa.clone().addScaledVector(da, len / 3), pb.clone().addScaledVector(db, -len / 3), pb];
    };
    const span = (a: number, b: number): Span => ({ a, b, p: at.map((f) => hermite(f, a, b)) });
    const bez = (c: Vector3[], s: number): Vector3 => {
        const r = 1 - s;
        return c[0].clone().multiplyScalar(r * r * r)
            .addScaledVector(c[1], 3 * r * r * s)
            .addScaledVector(c[2], 3 * r * s * s)
            .addScaledVector(c[3], s * s * s);
    };
    const spanError = (s: Span): number => {
        let err = 0;
        for (let k = 0; k < at.length; k++) {
            for (const f of [0.25, 0.5, 0.75]) err = Math.max(err, bez(s.p[k], f).distanceTo(at[k](s.a + f * (s.b - s.a))));
        }
        return err;
    };
    const cuts = [...new Set([0, ...breaks.filter((t) => t > 0 && t < 1), 1])].sort((x, y) => x - y);
    let spans: Span[] = [];
    for (let i = 0; i + 1 < cuts.length; i++) {
        // Start with four spans per piece: one Hermite span cannot see a
        // curve that returns to its own chord.
        for (let k = 0; k < 4; k++) {
            spans.push(span(cuts[i] + (cuts[i + 1] - cuts[i]) * k / 4, cuts[i] + (cuts[i + 1] - cuts[i]) * (k + 1) / 4));
        }
    }
    let worst = 0;
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
        const next: Span[] = [];
        let split = false;
        worst = 0;
        for (const s of spans) {
            const err = spanError(s);
            if (err > tol && spans.length + next.length < MAX_SPANS) {
                const m = (s.a + s.b) / 2;
                next.push(span(s.a, m), span(m, s.b));
                split = true;
            } else {
                next.push(s);
                worst = Math.max(worst, err);
            }
        }
        spans = next;
        if (!split) break;
    }
    const knots = [0, 0, 0, 0];
    spans.forEach((s, i) => { if (i < spans.length - 1) knots.push(s.b, s.b, s.b); });
    knots.push(1, 1, 1, 1);
    const nurbs = at.map((_, k) => {
        const controls: Vector3[] = [spans[0].p[k][0]];
        for (const s of spans) controls.push(s.p[k][1], s.p[k][2], s.p[k][3]);
        return { degree: 3, knots: [...knots], controls, weights: null };
    });
    return { nurbs, error: worst };
}

/**
 * A fitted tensor-product surface: `rows[i][j]`, `i` along `u`, `j` along `v`.
 * @internal
 */
export interface FittedSurface {
    rows: Vector3[][];
    knotsU: number[];
    knotsV: number[];
    error: number;
}

/**
 * ADR-114 D4 — a surface on [0, 1]² with no NURBS form (an offset of a
 * wall that is not a cylinder or cone) as a bicubic B-spline within `tol`:
 * bicubic Hermite cells meeting with triple knots, every row and column of
 * cells split where a check point inside a cell is off. Derivatives are
 * one-sided second-order differences inside each cell, as in
 * {@link fitCurves}, so the cells share their boundary curves exactly.
 * @internal
 */
export function fitSurface(at: (u: number, v: number) => Vector3, tol: number): FittedSurface {
    const MAX_DEPTH = 8;
    const MAX_CELLS = 64;
    // `f'` at `t` from inside [t, t + len] (dir 1) or [t − len, t] (dir −1).
    const diff = (f: (t: number) => Vector3, t: number, len: number, dir: 1 | -1): Vector3 => {
        const e = Math.min(NURBS_DIFFERENCE_STEP, len / 8) * dir;
        return f(t + e).multiplyScalar(4).sub(f(t).multiplyScalar(3)).sub(f(t + 2 * e)).divideScalar(2 * e);
    };
    /** The control index's node, its side (0 at a node), and the cell it leans into. */
    const lean = (I: number, breaks: readonly number[]) => {
        const r = I % 3;
        if (r === 0) return { t: breaks[I / 3], scale: 0, len: 0, dir: 1 as const };
        const cell = (I - r) / 3;
        const len = breaks[cell + 1] - breaks[cell];
        return r === 1
            ? { t: breaks[cell], scale: len / 3, len, dir: 1 as const }
            : { t: breaks[cell + 1], scale: -len / 3, len, dir: -1 as const };
    };
    const build = (us: readonly number[], vs: readonly number[]): Vector3[][] => {
        const rows: Vector3[][] = [];
        for (let I = 0; I <= 3 * (us.length - 1); I++) {
            const a = lean(I, us);
            const row: Vector3[] = [];
            for (let J = 0; J <= 3 * (vs.length - 1); J++) {
                const b = lean(J, vs);
                const p = at(a.t, b.t);
                const Su = a.scale !== 0 ? diff((u) => at(u, b.t), a.t, a.len, a.dir) : null;
                const Sv = b.scale !== 0 ? diff((v) => at(a.t, v), b.t, b.len, b.dir) : null;
                if (Su) p.addScaledVector(Su, a.scale);
                if (Sv) p.addScaledVector(Sv, b.scale);
                if (Su && Sv) p.addScaledVector(diff((u) => diff((v) => at(u, v), b.t, b.len, b.dir), a.t, a.len, a.dir), a.scale * b.scale);
                row.push(p);
            }
            rows.push(row);
        }
        return rows;
    };
    const bern = (s: number) => { const r = 1 - s; return [r * r * r, 3 * r * r * s, 3 * r * s * s, s * s * s]; };
    let us = [0, 0.25, 0.5, 0.75, 1];
    let vs = [0, 0.25, 0.5, 0.75, 1];
    let rows = build(us, vs);
    let worst = 0;
    for (let depth = 0; ; depth++) {
        const badU = new Set<number>();
        const badV = new Set<number>();
        worst = 0;
        for (let i = 0; i + 1 < us.length; i++) {
            for (let j = 0; j + 1 < vs.length; j++) {
                for (const fu of [0.25, 0.5, 0.75]) {
                    for (const fv of [0.25, 0.5, 0.75]) {
                        const bu = bern(fu), bv = bern(fv);
                        const p = new Vector3();
                        for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) p.addScaledVector(rows[3 * i + x][3 * j + y], bu[x] * bv[y]);
                        const err = p.distanceTo(at(us[i] + fu * (us[i + 1] - us[i]), vs[j] + fv * (vs[j + 1] - vs[j])));
                        worst = Math.max(worst, err);
                        if (err > tol) { badU.add(i); badV.add(j); }
                    }
                }
            }
        }
        if (badU.size === 0 || depth === MAX_DEPTH) break;
        const split = (breaks: number[], bad: Set<number>) => (breaks.length - 1 + bad.size > MAX_CELLS
            ? breaks
            : breaks.flatMap((t, i) => (bad.has(i) ? [t, (t + breaks[i + 1]) / 2] : [t])));
        const nu = split(us, badU), nv = split(vs, badV);
        if (nu.length === us.length && nv.length === vs.length) break;
        us = nu; vs = nv;
        rows = build(us, vs);
    }
    const knots = (breaks: readonly number[]) => [0, 0, 0, 0, ...breaks.slice(1, -1).flatMap((t) => [t, t, t]), 1, 1, 1, 1];
    return { rows, knotsU: knots(us), knotsV: knots(vs), error: worst };
}

/**
 * A polyline (a curve the exporter cannot evaluate, only sample) as a
 * Catmull–Rom cubic through its points: chord-length knots, approximate.
 * @internal
 */
export function fitPolyline(pts: readonly Vector3[]): Nurbs {
    const m = pts.length - 1;
    const len: number[] = [0];
    for (let i = 1; i <= m; i++) len.push(len[i - 1] + pts[i].distanceTo(pts[i - 1]));
    const total = len[m] || 1;
    const t = len.map((l) => l / total);
    const tan = pts.map((_, i) => {
        const a = Math.max(0, i - 1);
        const b = Math.min(m, i + 1);
        const dt = t[b] - t[a] || 1;
        return pts[b].clone().sub(pts[a]).divideScalar(dt);
    });
    const controls: Vector3[] = [pts[0].clone()];
    const knots = [0, 0, 0, 0];
    for (let i = 0; i < m; i++) {
        const dt = t[i + 1] - t[i];
        controls.push(pts[i].clone().addScaledVector(tan[i], dt / 3), pts[i + 1].clone().addScaledVector(tan[i + 1], -dt / 3), pts[i + 1].clone());
        if (i < m - 1) knots.push(t[i + 1], t[i + 1], t[i + 1]);
    }
    knots.push(1, 1, 1, 1);
    return { degree: 3, knots, controls, weights: null };
}
