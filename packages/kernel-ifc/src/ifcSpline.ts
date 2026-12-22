/**
 * Curved profile pieces that are not circles, held exactly as rational
 * Bézier spans in the profile's plane: B-spline curves (de Boor's
 * algorithm run as a blossom, one span at a time, so an unclamped knot
 * vector or a trim inside a span needs no knot insertion first), Bézier
 * curves, and conics (an ellipse's or a circle's arc as rational
 * quadratic spans of at most a quarter turn each, the standard
 * construction). Every map the profile meets is affine, and an affine
 * map of a rational Bézier is the Bézier of its mapped controls with the
 * same weights, so the pieces stay exact under an uneven scale too.
 * @internal
 */
import type { P2 } from './ifcProfile';
import { CENTRAL_DIFFERENCE_STEP, PARAM_RESOLUTION, UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';

/**
 * One rational Bézier span: its controls (the first and the last are its
 * ends) and their weights, all positive.
 * @internal
 */
export interface Bez2 {
    controls: P2[];
    weights: number[];
}

/** The homogeneous controls `(w·x, w·y, w)` of `b`. */
function hom(b: Bez2): number[][] {
    return b.controls.map((c, i) => [c[0] * b.weights[i], c[1] * b.weights[i], b.weights[i]]);
}

/** Homogeneous controls back to points and weights. */
function fromHom(h: number[][]): Bez2 {
    return { controls: h.map((q) => [q[0] / q[2], q[1] / q[2]] as P2), weights: h.map((q) => q[2]) };
}

/**
 * The point of `b` at `t` in [0, 1] (de Casteljau's algorithm on the homogeneous controls).
 * @internal
 */
function bezPoint(b: Bez2, t: number): P2 {
    const q = hom(b);
    for (let r = 1; r < q.length; r++) {
        for (let i = 0; i < q.length - r; i++) q[i] = [0, 1, 2].map((e) => (1 - t) * q[i][e] + t * q[i + 1][e]);
    }
    return [q[0][0] / q[0][2], q[0][1] / q[0][2]];
}

/** The point and the derivative of `b` at `t`. */
function bezPointAndTangent(b: Bez2, t: number): { p: P2; d: P2 } {
    const q = hom(b);
    const n = q.length - 1;
    // The hodograph of the homogeneous curve, and the curve, both by de Casteljau.
    const at = (pts: number[][], s: number): number[] => {
        const w = pts.map((x) => [...x]);
        for (let r = 1; r < w.length; r++) for (let i = 0; i < w.length - r; i++) w[i] = [0, 1, 2].map((e) => (1 - s) * w[i][e] + s * w[i + 1][e]);
        return w[0];
    };
    const h = at(q, t);
    const dq = n > 0 ? at(q.slice(1).map((x, i) => [0, 1, 2].map((e) => n * (x[e] - q[i][e]))), t) : [0, 0, 0];
    const p: P2 = [h[0] / h[2], h[1] / h[2]];
    return { p, d: [(dq[0] - dq[2] * p[0]) / h[2], (dq[1] - dq[2] * p[1]) / h[2]] };
}

// Gauss–Legendre nodes and weights on [−1, 1], 8 points.
const GL_X = [-0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498, 0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363];
const GL_W = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620, 0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];

/**
 * The signed area swept from the origin as `b` runs, ½∫(x·y′ − y·x′) dt
 * (Gauss–Legendre quadrature on 16 sub-intervals): a loop's area is the
 * sum of its pieces'.
 * @internal
 */
export function bezSweptArea(b: Bez2): number {
    const parts = 16;
    let a = 0;
    for (let k = 0; k < parts; k++) {
        for (let g = 0; g < GL_X.length; g++) {
            const t = (k + (GL_X[g] + 1) / 2) / parts;
            const { p, d } = bezPointAndTangent(b, t);
            a += (GL_W[g] / 2 / parts) * (p[0] * d[1] - p[1] * d[0]);
        }
    }
    return a / 2;
}

/**
 * Points along `b`, its start included and its end left out, `n` of them.
 * @internal
 */
export function bezSamples(b: Bez2, n: number): P2[] {
    const out: P2[] = [];
    for (let j = 0; j < n; j++) out.push(bezPoint(b, j / n));
    return out;
}

/**
 * `b` run the other way.
 * @internal
 */
export function bezReversed(b: Bez2): Bez2 {
    return { controls: [...b.controls].reverse(), weights: [...b.weights].reverse() };
}

/**
 * `b` mapped by the affine map `f`.
 * @internal
 */
export function bezMapped(b: Bez2, f: (p: P2) => P2): Bez2 {
    return { controls: b.controls.map(f), weights: [...b.weights] };
}

/**
 * `b` raised to degree `d` (no change as a curve): each step
 * `Q_i = i/(n+1)·P_{i−1} + (1 − i/(n+1))·P_i` on the homogeneous controls.
 * @internal
 */
export function bezElevated(b: Bez2, d: number): Bez2 {
    let q = hom(b);
    while (q.length - 1 < d) {
        const n = q.length - 1;
        const next: number[][] = [q[0]];
        for (let i = 1; i <= n; i++) {
            const a = i / (n + 1);
            next.push([0, 1, 2].map((e) => a * q[i - 1][e] + (1 - a) * q[i][e]));
        }
        next.push(q[n]);
        q = next;
    }
    return fromHom(q);
}

/**
 * The rational quadratic spans of an arc of the ellipse of semi-axes `a`
 * (along the angle `rot` from x) and `b` about `c`, from parameter `t0`
 * turning by `sweep` (signed), each at most a quarter turn: a circle's
 * arc of half-angle `h` is the quadratic with middle control at
 * `1 / cos h` from the center and weight `cos h`, and the ellipse is the
 * circle scaled.
 * @internal
 */
export function conicSpans(c: P2, a: number, b: number, rot: number, t0: number, sweep: number): Bez2[] {
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - PARAM_RESOLUTION));
    const cr = libm.cos(rot), sr = libm.sin(rot);
    const at = (x: number, y: number): P2 => [c[0] + cr * a * x - sr * b * y, c[1] + sr * a * x + cr * b * y];
    const out: Bez2[] = [];
    const step = sweep / n, h = step / 2;
    for (let k = 0; k < n; k++) {
        const s = t0 + k * step, m = s + h, e = s + step;
        out.push({
            controls: [at(libm.cos(s), libm.sin(s)), at(libm.cos(m) / libm.cos(h), libm.sin(m) / libm.cos(h)), at(libm.cos(e), libm.sin(e))],
            weights: [1, libm.cos(h), 1],
        });
    }
    return out;
}

/**
 * A B-spline curve's rational Bézier spans between the parameters `from`
 * and `to` (its whole domain `[U_p, U_count]` when absent; `from > to`
 * runs it backward). `weights` absent: a polynomial curve. Each span's
 * controls are the blossom of the curve's span polynomial at `a`, …, `a`,
 * `b`, …, `b` (de Boor's algorithm with a different argument at each
 * level), so an unclamped or uniform knot vector reads as it is.
 * @internal
 */
export function bsplineSpans(degree: number, controls: readonly P2[], weights: readonly number[] | null, knots: readonly number[], from?: number, to?: number): Bez2[] {
    const p = degree, n = controls.length;
    const lo = knots[p], hi = knots[n];
    const backward = from !== undefined && to !== undefined && from > to;
    let a0 = from ?? lo, a1 = to ?? hi;
    if (backward) [a0, a1] = [a1, a0];
    a0 = Math.max(lo, a0);
    a1 = Math.min(hi, a1);
    const h = controls.map((c, i) => { const w = weights ? weights[i] : 1; return [c[0] * w, c[1] * w, w]; });
    const out: Bez2[] = [];
    for (let i = p; i < n; i++) {
        const s = Math.max(knots[i], a0), e = Math.min(knots[i + 1], a1);
        if (!(e > s)) continue;
        const blossom = (args: number[]): number[] => {
            const d = h.slice(i - p, i + 1).map((x) => [...x]);
            for (let r = 1; r <= p; r++) {
                const t = args[r - 1];
                for (let j = p; j >= r; j--) {
                    const lo2 = knots[j + i - p], den = knots[j + 1 + i - r] - lo2;
                    const al = den === 0 ? 0 : (t - lo2) / den;
                    d[j] = [0, 1, 2].map((x) => (1 - al) * d[j - 1][x] + al * d[j][x]);
                }
            }
            return d[p];
        };
        const hq: number[][] = [];
        for (let j = 0; j <= p; j++) hq.push(blossom([...Array(p - j).fill(s), ...Array(j).fill(e)]));
        out.push(fromHom(hq));
    }
    return backward ? out.reverse().map(bezReversed) : out;
}

/**
 * The parameter of a B-spline curve nearest `q`: the nearest of a dense
 * sampling, then Newton–Raphson iteration on the squared distance.
 * @internal
 */
export function bsplineNearest(degree: number, controls: readonly P2[], weights: readonly number[] | null, knots: readonly number[], q: P2): number {
    const spans = bsplineSpans(degree, controls, weights, knots);
    const breaks: [number, number][] = [];
    for (let i = degree; i < controls.length; i++) if (knots[i + 1] > knots[i]) breaks.push([knots[i], knots[i + 1]]);
    let best = { k: 0, t: 0, d: Infinity };
    spans.forEach((b, k) => {
        for (let j = 0; j <= 32; j++) {
            const p = bezPoint(b, j / 32);
            const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
            if (d < best.d) best = { k, t: j / 32, d };
        }
    });
    const b = spans[best.k];
    let t = best.t;
    for (let it = 0; it < 20; it++) {
        const dt = CENTRAL_DIFFERENCE_STEP;
        const f = (s: number) => { const { p, d } = bezPointAndTangent(b, s); return (p[0] - q[0]) * d[0] + (p[1] - q[1]) * d[1]; };
        const g = f(t), gp = (f(Math.min(1, t + dt)) - f(Math.max(0, t - dt))) / (Math.min(1, t + dt) - Math.max(0, t - dt));
        if (!(Math.abs(gp) > 0)) break;
        const next = Math.max(0, Math.min(1, t - g / gp));
        if (Math.abs(next - t) < UNIT_ZERO) { t = next; break; }
        t = next;
    }
    const [u0, u1] = breaks[best.k];
    return u0 + t * (u1 - u0);
}
