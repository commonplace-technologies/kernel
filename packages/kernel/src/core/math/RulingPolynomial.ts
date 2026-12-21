/**
 * ADR-108 K2 — the ruling equation in closed form, for polynomial rails.
 *
 * A straight line `O + t·D` meets the ruling `u` of a ruled surface
 * `S(u, w) = A(u) + w·W(u)` (`W = B − A`) exactly when the two lines are
 * coplanar:
 *
 *     g(u) = (A(u) − O) · (D̂ × W(u)) = 0.
 *
 * When both rails are polynomial
 * — straight segments (a twisted quad) and cubic Béziers (a developable
 * Bézier face), or the two ends of a tangent-developable face's rulings
 * over a cubic Bézier directrix, `A = c + s₀·c′`, `B = c + s₁·c′` — `g` is a
 * polynomial of degree `deg A + deg W`, and its Bernstein coefficients
 * follow from the rails' control points and the line by sums of products.
 * Any other rail pair (arc, ellipse, rational or trim rails) is solved by
 * the general curve × surface solve (`CurveSurfaceSolve.genericCurveSurface`),
 * which matched the sampled form of this equation it replaced on every
 * case the kernel's tests and fuzzers produce (ADR-108 D2).
 * {@link lineRulingRoots} isolates its roots by Bernstein subdivision
 * (`bernsteinRoots`: every root on `[0, 1]`, each bisected to rounding), so
 * nothing is sampled and the count is certified.
 *
 * The rail coefficients do not depend on the line: {@link RulingPolynomial}
 * is built once per face, with the face model (`FaceModelCache.ts` keeps
 * it), and a pick pays only for `g`'s coefficients and its roots.
 *
 * A ruling lying on the line (`alongRuling`: both its ends within the
 * incidence band of the line) is parallel to it, so every coordinate of
 * `D̂ × W(u)` (a polynomial too) has a root there; those roots are found
 * and checked by the ruling's ends.
 * @internal
 */
import { Vector3 } from './linear';
import type { RailCurveValue, RailPairValue } from './RailPairSurface';
import type { TangentDevelopableFaceSurface } from '../half-edge/FaceSurface';
import { bernsteinProduct, bernsteinRoots, evalBernstein, type LineRailPairResult } from './CurveSurfaceSolve';
import { PARAM_RESOLUTION } from './tolerances/basis';
import { hypot3 } from './hypot';

type Coeffs3 = [number[], number[], number[]];

/** Two rulings the line runs along this close in `u` are one. */
const ALONG_RULING_U = PARAM_RESOLUTION;

/**
 * A ruled surface `A(u) + w·W(u)`, `u, w ∈ [0, 1]`, with polynomial `A`
 * and `W` in Bernstein form.
 * @internal
 */
export interface RulingPolynomial {
    /** `A`'s Bernstein coefficients, per coordinate. */
    A: Coeffs3;
    /** `W = B − A`'s Bernstein coefficients, per coordinate. */
    W: Coeffs3;
    /** A bound on `|W(u)|` over `[0, 1]` (the largest coefficient length). */
    wMax: number;
    /** The ruling's ends. */
    a(u: number): Vector3;
    b(u: number): Vector3;
    /** The surface's `v` at the fraction `w` along the ruling. */
    vOf(w: number): number;
}

/** Degree elevation by one. */
function elevate(c: readonly number[]): number[] {
    const n = c.length - 1;
    const out = new Array<number>(n + 2);
    out[0] = c[0];
    out[n + 1] = c[n];
    for (let i = 1; i <= n; i++) out[i] = (i / (n + 1)) * c[i - 1] + (1 - i / (n + 1)) * c[i];
    return out;
}

function elevateTo(c: readonly number[], deg: number): number[] {
    let out = c.slice();
    while (out.length - 1 < deg) out = elevate(out);
    return out;
}

function coeffsOf(points: readonly Vector3[]): Coeffs3 {
    return [points.map((p) => p.x), points.map((p) => p.y), points.map((p) => p.z)];
}

/** A rail's control polygon, or `null` when it is not a polynomial (an arc). */
function railControls(c: RailCurveValue): Vector3[] | null {
    if (c.type === 'segment') return [c.a, c.b];
    // ADR-108 K4 — any polynomial Bézier (the rational ones, arcs and trim
    // rims are not polynomials).
    if (c.type === 'bezier-cubic' || c.type === 'bezier-general') return c.controls.slice();
    return null;
}

function build(A: Coeffs3, B: Coeffs3, vOf: (w: number) => number): RulingPolynomial {
    const deg = Math.max(A[0].length, B[0].length) - 1;
    const Ae = A.map((c) => elevateTo(c, deg)) as Coeffs3;
    const Be = B.map((c) => elevateTo(c, deg)) as Coeffs3;
    const W = Ae.map((c, k) => c.map((x, i) => Be[k][i] - x)) as Coeffs3;
    let wMax = 0;
    for (let i = 0; i < W[0].length; i++) wMax = Math.max(wMax, hypot3(W[0][i], W[1][i], W[2][i]));
    const at = (C: Coeffs3, u: number) => new Vector3(evalBernstein(C[0], u), evalBernstein(C[1], u), evalBernstein(C[2], u));
    return { A: Ae, W, wMax, a: (u) => at(Ae, u), b: (u) => at(Be, u), vOf };
}

/**
 * The ruling polynomial of a rail pair carried by value, when both rails
 * are segments or cubic Béziers; `null` otherwise.
 * @internal
 */
export function rulingPolynomialOfRails(rails: RailPairValue): RulingPolynomial | null {
    const a = railControls(rails.railA), b = railControls(rails.railB);
    if (!a || !b) return null;
    return build(coeffsOf(a), coeffsOf(b), (w) => w);
}

/**
 * The ruling polynomial of a tangent-developable face over a cubic Bézier
 * directrix `c`: rulings from `c + s₀·c′` to `c + s₁·c′`, the surface's `v`
 * being `s`. `null` for a rational or NURBS directrix.
 * @internal
 */
export function rulingPolynomialOfTangentDevelopable(s: TangentDevelopableFaceSurface): RulingPolynomial | null {
    const d = s.directrix;
    if (!('type' in d) || d.type !== 'bezier-cubic') return null;
    const [s0, s1] = s.rulingRange;
    const P = coeffsOf(d.controls);
    // c′ = 3·Σ (P_{i+1} − P_i)·B_{i,2}, elevated to degree 3.
    const dP = P.map((c) => elevate([0, 1, 2].map((i) => 3 * (c[i + 1] - c[i])))) as Coeffs3;
    const A = P.map((c, k) => c.map((x, i) => x + s0 * dP[k][i])) as Coeffs3;
    const B = P.map((c, k) => c.map((x, i) => x + s1 * dP[k][i])) as Coeffs3;
    return build(A, B, (w) => s0 + w * (s1 - s0));
}

/**
 * The line `O + t·D` against the ruled surface `poly`: rulings the line
 * meets, rulings it runs along, or `degenerate` when `g` vanishes
 * everywhere, plus whether the
 * root search ran out of budget.
 * @internal
 */
export function lineRulingRoots(
    O: Vector3, D: Vector3, poly: RulingPolynomial, tol: number,
): LineRailPairResult & { exhausted: boolean } {
    const len = hypot3(D.x, D.y, D.z);
    const dx = D.x / len, dy = D.y / len, dz = D.z / len;
    const [Wx, Wy, Wz] = poly.W;
    // C = D̂ × W, coefficient by coefficient.
    const Cx = Wx.map((_, i) => dy * Wz[i] - dz * Wy[i]);
    const Cy = Wx.map((_, i) => dz * Wx[i] - dx * Wz[i]);
    const Cz = Wx.map((_, i) => dx * Wy[i] - dy * Wx[i]);
    const [Ax, Ay, Az] = poly.A;
    const gx = bernsteinProduct(Ax.map((x) => x - O.x), Cx);
    const gy = bernsteinProduct(Ay.map((y) => y - O.y), Cy);
    const gz = bernsteinProduct(Az.map((z) => z - O.z), Cz);
    const g = gx.map((x, i) => x + gy[i] + gz[i]);
    // `g = f·|W|`; the band on `f` is `tol`.
    const eps = tol * poly.wMax;
    if (g.every((x) => Math.abs(x) <= eps)) return { meets: [], alongRuling: [], degenerate: true, exhausted: false };
    const roots = bernsteinRoots(g, eps);

    // A ruling lying on the line (both its ends within `tol` of it) is
    // parallel to it: each coordinate of C = D̂ × W vanishes there, as a
    // simple root in general. Rulings found so are checked by their ends.
    const offLine = (p: Vector3) => {
        const rx = p.x - O.x, ry = p.y - O.y, rz = p.z - O.z;
        return hypot3(ry * dz - rz * dy, rz * dx - rx * dz, rx * dy - ry * dx);
    };
    const alongRuling: number[] = [];
    let exhausted = roots.exhausted;
    // A coordinate of C whose Bernstein coefficients all stand clear of
    // the band on one side is clear of it over the whole surface (the
    // convex hull property): no ruling is parallel to the line, and the
    // other coordinates need no root search. One that is zero but for
    // rounding (a flat face, its corners a few ulps off the plane) has a
    // root search that need not settle.
    const clear = (Ck: number[]) => Ck.every((x) => x > 2 * tol) || Ck.every((x) => x < -2 * tol);
    if (!clear(Cx) && !clear(Cy) && !clear(Cz)) for (const Ck of [Cx, Cy, Cz]) {
        if (Ck.every((x) => Math.abs(x) <= 2 * tol)) continue;
        const cr = bernsteinRoots(Ck, 2 * tol);
        exhausted ||= cr.exhausted;
        for (const r of cr.roots) {
            if (alongRuling.some((u) => Math.abs(u - r.s) <= ALONG_RULING_U)) continue;
            if (offLine(poly.a(r.s)) <= tol && offLine(poly.b(r.s)) <= tol) alongRuling.push(r.s);
        }
    }
    // `g` vanishes to second order or more at such a ruling: the roots it
    // reports round it are the stretch's, not pierces (the caller drops
    // any point that falls inside the stretch).
    const meets = roots.roots.map((r) => ({ u: r.s, touch: r.touch }));
    return { meets, alongRuling, degenerate: false, exhausted };
}
