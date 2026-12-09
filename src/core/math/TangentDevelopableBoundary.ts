/**
 * Plan 202 K6:
 * the exact constant-`s` boundary of a tangent developable whose
 * directrix is a rational cubic or a NURBS cubic.
 *
 * With the directrix `c = X / W` (homogeneous numerator `X`, weight `W`,
 * both cubic in Bernstein form), `c′ = (X′W − XW′) / W²`, so
 *
 *     B(t) = c(t) + s·c′(t) = (X·W + s·(X′W − XW′)) / W²
 *
 * is a rational Bézier of degree 6 with weights the Bernstein
 * coefficients of `W²` (all positive when `W`'s are). A NURBS directrix
 * is one such piece per span; on a span of width `h` in the surface's
 * normalized `t`, `c′` is the piece's own derivative over `h`, so the
 * piece's boundary is taken at `s / h`. Nothing is sampled: the edge is
 * the surface's own curve (R1), where it used to be a polyline (ADR-031
 * §8 v1).
 * @internal
 */
import { Vector3 } from './linear';
import type { RationalBezierCubic, RationalBezierGeneralEdgeCurve } from '../half-edge/EdgeCurve';
import type { NurbsCurveCubic } from './NurbsMath';
import { nurbsDirectrixPieces } from './TangentDevelopableMath';

function binom(n: number, k: number): number {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
}

/** Bernstein coefficients of `f·g`, degrees `a` and `b` → `a + b`. */
function product(f: readonly number[], g: readonly number[]): number[] {
    const a = f.length - 1, b = g.length - 1;
    const out = new Array<number>(a + b + 1).fill(0);
    for (let i = 0; i <= a; i++) {
        for (let j = 0; j <= b; j++) out[i + j] += binom(a, i) * binom(b, j) * f[i] * g[j];
    }
    for (let k = 0; k <= a + b; k++) out[k] /= binom(a + b, k);
    return out;
}

/** Bernstein coefficients of `f′`, degree `d` → `d − 1`. */
function derivative(f: readonly number[]): number[] {
    const d = f.length - 1;
    const out: number[] = [];
    for (let i = 0; i < d; i++) out.push(d * (f[i + 1] - f[i]));
    return out;
}

/** `f` raised one degree, `d` → `d + 1`. */
function elevate(f: readonly number[]): number[] {
    const d = f.length - 1;
    const out: number[] = [f[0]];
    for (let k = 1; k <= d; k++) out.push((k / (d + 1)) * f[k - 1] + (1 - k / (d + 1)) * f[k]);
    out.push(f[d]);
    return out;
}

/**
 * The curve `t ↦ c(t) + s·c′(t)` of a rational cubic `c` (its own `t`),
 * exactly, as a degree-6 rational Bézier.
 * @internal
 */
export function rationalCubicRulingOffset(c: RationalBezierCubic, s: number): RationalBezierGeneralEdgeCurve {
    const W = [...c.weights];
    const dW = derivative(W);
    const WW = product(W, W);
    const coord = (k: 'x' | 'y' | 'z'): number[] => {
        const X = c.controls.map((p, i) => p[k] * W[i]);
        const XW = product(X, W);
        const cross = elevate(product(derivative(X), W).map((v, i) => v - product(X, dW)[i]));
        return XW.map((v, i) => (v + s * cross[i]) / WW[i]);
    };
    const xs = coord('x'), ys = coord('y'), zs = coord('z');
    return {
        type: 'rational-bezier-general',
        controls: WW.map((_, i) => new Vector3(xs[i], ys[i], zs[i])),
        weights: WW,
    };
}

/**
 * The constant-`s` boundary of a tangent developable over a rational or
 * NURBS cubic directrix: one degree-6 rational Bézier per directrix
 * piece, each with its interval `[lo, hi]` in the surface's `t`.
 * Throws as the directrix decomposition does.
 * @internal
 */
export function tangentDevelopableBoundaryPieces(
    directrix: RationalBezierCubic | NurbsCurveCubic,
    s: number,
): { curve: RationalBezierGeneralEdgeCurve; lo: number; hi: number }[] {
    if ('type' in directrix) return [{ curve: rationalCubicRulingOffset(directrix, s), lo: 0, hi: 1 }];
    const { pieces, breaks } = nurbsDirectrixPieces(directrix);
    return pieces.map((p, i) => {
        const lo = breaks[i], hi = breaks[i + 1];
        return { curve: rationalCubicRulingOffset(p, hi > lo ? s / (hi - lo) : s), lo, hi };
    });
}
