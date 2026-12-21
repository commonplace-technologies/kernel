/**
 * Conservative boxes of a tangent developable `S(t, s) = c(t) + s·c′(t)`
 * over a parameter rectangle, from its exact rational Bézier form.
 *
 * On each rational cubic piece of the directrix, `c = A / w` with `A` the
 * weighted controls' polynomial (degree 3) and `w` the weights' (degree 3),
 * so `c′ = (A′·w − A·w′) / w²` and
 *
 *     S = (A·w + σ·(A′·w − A·w′)) / w²,    σ = s / (hi − lo)
 *
 * (`σ` carries the chain rule of the NURBS piece's share `[lo, hi]` of the
 * global `t`). The numerator is degree 6 in the piece's own parameter and
 * affine in `σ`, the denominator `w²` degree 6: a rational Bézier patch of
 * degree (6, 1) whose weights, the Bernstein coefficients of `w²`, are
 * positive when the directrix's are. A rational Bézier patch with positive
 * weights lies in the convex hull of its controls (the convex-hull
 * property), and de Casteljau subdivision of the homogeneous controls
 * gives the controls of any sub-rectangle exactly: so the box of those
 * controls holds the surface over it. This replaces a box read off a
 * sample grid, which can miss a bulge between samples (https://github.com/commonplace-technologies/kernel/issues/665).
 * @module
 */
import type { Vector3 } from './linear';
import type { TangentDevelopableSurface } from './TangentDevelopableMath';
import { nurbsDirectrixPieces } from './TangentDevelopableMath';

/** An axis-aligned box, as `CurveSurfaceSolve`'s `Box3`. */
interface Box3 { lo: [number, number, number]; hi: [number, number, number] }

/** A homogeneous control: `x, y, z` and the weight. */
type Hom = [number, number, number, number];

/** One piece: the homogeneous rows of `S` at `σ = 0` (`base`) and its `σ` direction (`step`), degree 6. */
interface Piece { lo: number; hi: number; base: Hom[]; step: Hom[] }

/** Binomial coefficient. */
function choose(n: number, k: number): number {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
}

/** The Bernstein coefficients of the product of two polynomials given by theirs. */
function product(f: readonly number[], g: readonly number[]): number[] {
    const m = f.length - 1, n = g.length - 1;
    const h = new Array<number>(m + n + 1).fill(0);
    for (let i = 0; i <= m; i++) for (let j = 0; j <= n; j++) h[i + j] += choose(m, i) * choose(n, j) * f[i] * g[j];
    for (let k = 0; k <= m + n; k++) h[k] /= choose(m + n, k);
    return h;
}

/** The Bernstein coefficients of `f` raised one degree. */
function elevate(f: readonly number[]): number[] {
    const n = f.length - 1;
    const e = [f[0]];
    for (let k = 1; k <= n; k++) e.push((k / (n + 1)) * f[k - 1] + (1 - k / (n + 1)) * f[k]);
    e.push(f[n]);
    return e;
}

/** The hodograph's coefficients: `n·(f[i+1] − f[i])`. */
function derivative(f: readonly number[]): number[] {
    const n = f.length - 1;
    return f.slice(1).map((x, i) => n * (x - f[i]));
}

function pieceOf(controls: readonly Vector3[], weights: readonly number[], lo: number, hi: number): Piece | null {
    if (!weights.every((w) => w > 0 && Number.isFinite(w))) return null;
    const w = [...weights];
    const dw = derivative(w);
    const W = product(w, w);
    const base: Hom[] = W.map((x) => [0, 0, 0, x]);
    const step: Hom[] = W.map(() => [0, 0, 0, 0]);
    for (let d = 0; d < 3; d++) {
        const a = controls.map((p, i) => (d === 0 ? p.x : d === 1 ? p.y : p.z) * w[i]);
        const aw = product(a, w);
        // A′·w − A·w′, degree 5, raised to 6.
        const da = derivative(a);
        const p1 = product(da, w), p2 = product(a, dw);
        const D = elevate(p1.map((x, i) => x - p2[i]));
        for (let i = 0; i < aw.length; i++) { base[i][d] = aw[i]; step[i][d] = D[i]; }
    }
    return { lo, hi, base, step };
}

/** The homogeneous controls of `ctrl` over `[t0, t1] ⊆ [0, 1]`, by de Casteljau subdivision. */
function sub(ctrl: readonly Hom[], t0: number, t1: number): Hom[] {
    const split = (c: readonly Hom[], s: number, keepLeft: boolean): Hom[] => {
        const b = c.map((h) => h.slice() as Hom);
        const n = b.length;
        const left: Hom[] = [b[0].slice() as Hom];
        const right: Hom[] = new Array<Hom>(n);
        right[n - 1] = b[n - 1].slice() as Hom;
        for (let k = n - 1; k > 0; k--) {
            for (let i = 0; i < k; i++) for (let d = 0; d < 4; d++) b[i][d] = (1 - s) * b[i][d] + s * b[i + 1][d];
            left.push(b[0].slice() as Hom);
            right[k - 1] = b[k - 1].slice() as Hom;
        }
        return keepLeft ? left : right;
    };
    let c: readonly Hom[] = ctrl;
    if (t1 < 1) c = split(c, t1, true);
    if (t0 > 0) c = split(c, t0 / t1, false);
    return c as Hom[];
}

/**
 * A function giving a box that holds `S(t, s)` for `t ∈ [t0, t1]`,
 * `s ∈ [s0, s1]` (`t` the surface's global directrix parameter in
 * `[0, 1]`), or `null` when the directrix has a weight that is not
 * positive (no hull bound). The box is the hull of exact controls, before
 * rounding: the caller pads it by its rounding floor.
 * @internal
 */
export function tangentDevelopableBoxes(m: TangentDevelopableSurface): ((t0: number, t1: number, s0: number, s1: number) => Box3) | null {
    const d = m.directrix;
    const pieces: Piece[] = [];
    if ('type' in d && d.type === 'bezier-cubic') {
        pieces.push(pieceOf(d.controls, [1, 1, 1, 1], 0, 1)!);
    } else if ('type' in d && d.type === 'rational-bezier-cubic') {
        const p = pieceOf(d.controls, d.weights, 0, 1);
        if (!p) return null;
        pieces.push(p);
    } else {
        const { pieces: ps, breaks } = nurbsDirectrixPieces(d);
        for (let i = 0; i < ps.length; i++) {
            const p = pieceOf(ps[i].controls, ps[i].weights, breaks[i], breaks[i + 1]);
            if (!p) return null;
            pieces.push(p);
        }
    }
    return (t0, t1, s0, s1) => {
        const box: Box3 = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
        for (const p of pieces) {
            const a = Math.max(t0, p.lo), b = Math.min(t1, p.hi);
            const extent = p.hi - p.lo;
            if (a > b || !(extent > 0)) continue;
            const ta = (a - p.lo) / extent, tb = (b - p.lo) / extent;
            for (const s of [s0, s1]) {
                const sigma = s / extent;
                const row = p.base.map((h, i) => [0, 1, 2, 3].map((k) => h[k] + sigma * p.step[i][k]) as Hom);
                for (const h of sub(row, ta, tb)) {
                    for (let k = 0; k < 3; k++) {
                        const x = h[k] / h[3];
                        if (x < box.lo[k]) box.lo[k] = x;
                        if (x > box.hi[k]) box.hi[k] = x;
                    }
                }
            }
        }
        return box;
    };
}
