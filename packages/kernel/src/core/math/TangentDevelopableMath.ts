/**
 * ADR-031 F5c — tangent-developable surface math substrate.
 *
 * A **tangent-developable surface** is the envelope of the tangent
 * lines of a 3D space curve. Given a smooth directrix `c: [0,1] → R^3`,
 * the surface is parameterized as
 *
 *     S(t, s) = c(t) + s · c'(t),   t ∈ [0, 1], s ∈ [s_min, s_max]
 *
 * Each `t` defines a **ruling** — the tangent line at `c(t)` swept
 * by the parameter `s`. The Gaussian curvature is zero everywhere
 * except along the edge of regression (`s = 0`), where the surface
 * is singular. Hence the surface is **developable by construction**
 * — no Lang–Röschel constraint check needed.
 *
 * This is the third major class of developable surfaces (after planes
 * /cylinders/cones) in Shelden's taxonomy (Fig. VI-17, p. 178). ADR-009
 * Section 5 explicitly classed it as `not exact` in `(1, 3)` non-rational
 * Bezier because `α'(u)/‖α'(u)‖` leaves polynomial space. The
 * tangent-developable form sidesteps that problem by carrying the
 * directrix as a curve and computing the surface as a derived
 * quantity, never trying to fit it into a Bezier patch.
 *
 * ## What this change ships
 *
 * - `TangentDevelopableSurface` type — directrix + ruling range.
 * - `pointOnTangentDevelopable(surface, t, s)` — exact evaluation
 *   `c(t) + s · c'(t)` (note: c' is the un-normalized tangent vector,
 *   to keep the polynomial structure clean).
 * - `firstFormTangentDevelopable(surface, t, s)` — `|dS/dt|`, `|dS/ds|`,
 *   and the off-diagonal first-form coefficient `dS/dt · dS/ds`. The
 *   off-diagonal is `c'(t) · c'(t) + s · c'(t) · c''(t)` — non-zero
 *   in general for tangent-developables (this is unlike Lang–Röschel
 *   ladder-pair patches where the rulings are perpendicular to the
 *   directrix tangents at the construction stage; here the rulings
 *   ARE the directrix tangents). The Gaussian curvature still
 *   vanishes — that's a separate identity (see test suite).
 * - `tessellateTangentDevelopable(surface, densityT, densityS)` —
 *   uniform sampling on a `(densityT + 1) × (densityS + 1)` grid.
 * - `rulingAt(surface, t)` — extract the ruling line at parameter `t`
 *   as `(base point, unit direction)`.
 *
 * ## What this change explicitly does NOT do (deferred F5c-kernel+)
 *
 * - **No `FaceSurface` admission.** The kernel's `FaceSurface`
 *   variants do not yet include a `'tangent-developable'` kind. That's
 *   a follow-up kernel slice (F5c-kernel) — similar in scope to
 *   ADR-009 F2's `developable-bezier` face admission.
 * - **No `EdgeCurve` admission of the directrix.** The directrix is
 *   part of the surface type, not a new edge-curve variant. Existing
 *   Bezier / rational-Bezier / NURBS curves can be reused for it.
 * - **No chain decomposition.** Shelden's observation that any
 *   developable decomposes into a chain of (plane | cylinder | cone |
 *   tangent-developable) pieces — that's a separate slice
 *   (F5c-kernel chain).
 * - **No authoring tool.** UI for sketching a directrix and seeing
 *   the tangent-developable surface is F5d.
 *
 * Reference: Carmo, M.P. do, *Differential Geometry of Curves and
 * Surfaces* (1976) §3.5 (Ruled and developable surfaces); Shelden
 * Ch VI.B (2002).
 */

import { Vector3 } from './linear';
import type { BezierCurve, RationalBezierCubic } from '../half-edge/EdgeCurve';
import { pointOnBezier } from './BezierMath';
import { pointOnRationalBezier } from './RationalBezierMath';
import { decomposeNurbsToRationalBeziers, type NurbsCurveCubic } from './NurbsMath';
import { UNIT_ZERO } from './tolerances/basis';
import { VANISHING_FLOOR } from './tolerances/math';
import { LINEAR_REL } from './ScaleRelativeTolerance';

// ─── Type ───────────────────────────────────────────────────────────

/**
 * A tangent-developable surface: envelope of tangent lines of a 3D
 * directrix curve. Parameterized as `S(t, s) = c(t) + s · c'(t)`.
 *
 * `directrix` can be any curve representation supporting point and
 * tangent evaluation — for v1 we admit `BezierCubic`,
 * `RationalBezierCubic`, and `NurbsCurveCubic`. The math is
 * curve-agnostic at the eval interface.
 *
 * `sRange` is the ruling parameter range. **Constant for v1**: every
 * ruling spans the same `[s_min, s_max]`. A future slice may admit
 * `sRange` as a function of `t` to model trim along the rulings
 * (Shelden's edge-of-regression strip).
 *
 * **Semantics:** for `t ∈ [0, 1]` and `s ∈ [s_min, s_max]`,
 *
 *     S(t, s) = c(t) + s · c'(t)
 *
 * where `c'(t)` is the **un-normalized** parameter-domain tangent
 * (i.e. the curve's derivative w.r.t. its parameter, not the unit
 * tangent). This keeps the polynomial structure for Bezier directrices
 * intact — `S(t, s)` is a polynomial of degree `(n, 1)` in (t, s),
 * cubic-by-linear when the directrix is a cubic Bezier. The unit
 * tangent direction is exposed separately via {@link rulingAt}.
 *
 * The Gaussian curvature is zero everywhere except along the **edge
 * of regression** (`s = 0`), where the surface is singular. Hence the
 * surface is developable by construction — no constraint check needed.
 * @internal
 */
export interface TangentDevelopableSurface {
    type: 'tangent-developable';
    directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic;
    /**
     * Ruling parameter range `[s_min, s_max]`. Constant for v1; can
     * be promoted to a function of `t` in a future slice (trim along
     * the ruling).
     */
    sRange: readonly [number, number];
}

// ─── Directrix dispatch (point + tangent) ───────────────────────────

/**
 * Cached decomposition of a NURBS directrix into per-segment rational
 * Beziers + their parameter break-points. Built lazily on first
 * evaluation to avoid the O(n²) knot-insertion cost on every sample.
 *
 * **Why a cache.** A single NURBS curve evaluation does one full
 * decomposition; tessellating the surface to a 16×16 grid would do
 * 16·17 = 272 decompositions of the same curve. The cache keys by
 * object identity (`WeakMap`-style on the directrix) so callers can
 * mutate their NURBS data freely without our cache going stale —
 * a new directrix triggers a fresh decomposition.
 */
const _nurbsCache = new WeakMap<NurbsCurveCubic, {
    pieces: RationalBezierCubic[];
    /**
     * Parameter break-points in `[0, 1]` of the NURBS' clamped domain.
     * Length `pieces.length + 1`; `breaks[i]` is the left endpoint of
     * piece `i`, `breaks[pieces.length]` is the right endpoint of the
     * last piece.
     */
    breaks: number[];
}>();

/**
 * A NURBS directrix as its rational cubic pieces and their breaks in the
 * surface's normalized `t` (cached per directrix object). Piece `i` runs
 * over `[breaks[i], breaks[i + 1]]`; the surface's `c'(t)` on it is the
 * piece's own derivative over `breaks[i + 1] − breaks[i]`.
 * @internal
 */
export function nurbsDirectrixPieces(nurbs: NurbsCurveCubic): { pieces: RationalBezierCubic[]; breaks: number[] } {
    let cached = _nurbsCache.get(nurbs);
    if (!cached) {
        const pieces = decomposeNurbsToRationalBeziers(nurbs);
        // Build break-points in the normalized `[0, 1]` global parameter
        // domain. The NURBS' knot vector defines its parameter range
        // `[knots[p], knots[n+1]]`; we normalize that to `[0, 1]` so the
        // surface's `t` parameter is conventionally unit-interval.
        const p = 3;
        const n = nurbs.controls.length - 1;
        const u0 = nurbs.knots[p];
        const u1 = nurbs.knots[n + 1];
        const range = u1 - u0;
        if (!(range > 0)) {
            throw new Error(
                `TangentDevelopableMath: NURBS directrix has degenerate ` +
                `parameter range [${u0}, ${u1}].`,
            );
        }
        // Distinct internal knots define the piece boundaries.
        const distinct: number[] = [];
        for (let i = p + 1; i <= n; i++) {
            if (nurbs.knots[i] !== nurbs.knots[i - 1] &&
                (distinct.length === 0 || distinct[distinct.length - 1] !== nurbs.knots[i])) {
                distinct.push(nurbs.knots[i]);
            }
        }
        const breaks: number[] = [0];
        for (const u of distinct) breaks.push((u - u0) / range);
        breaks.push(1);
        cached = { pieces, breaks };
        _nurbsCache.set(nurbs, cached);
    }
    return cached;
}

/**
 * Map a global parameter `t ∈ [0, 1]` to the NURBS piece containing
 * it, the local parameter `t_local ∈ [0, 1]` within that piece, and
 * the piece's `[lo, hi]` break interval in the global parameter (used
 * for chain-rule rescaling of derivatives).
 *
 * Edge handling: `t = 0` always maps to piece 0 at `t_local = 0`;
 * `t = 1` always maps to the last piece at `t_local = 1`. Interior
 * `t` lands on the piece whose half-open break interval `[lo, hi)`
 * contains it.
 */
function dispatchNurbsT(
    nurbs: NurbsCurveCubic,
    t: number,
): {
    piece: RationalBezierCubic;
    tLocal: number;
    /** Lower break of the selected piece in normalized global `t`. */
    lo: number;
    /** Upper break of the selected piece in normalized global `t`. */
    hi: number;
} {
    const { pieces, breaks } = nurbsDirectrixPieces(nurbs);
    // Locate the piece. For `t = 1` we want the last piece at `tLocal = 1`.
    if (t >= 1) {
        const last = pieces.length - 1;
        return {
            piece: pieces[last],
            tLocal: 1,
            lo: breaks[last],
            hi: breaks[last + 1],
        };
    }
    if (t <= 0) {
        return { piece: pieces[0], tLocal: 0, lo: breaks[0], hi: breaks[1] };
    }
    for (let i = 0; i < pieces.length; i++) {
        const lo = breaks[i];
        const hi = breaks[i + 1];
        if (t >= lo && t < hi) {
            const tLocal = (t - lo) / (hi - lo);
            return { piece: pieces[i], tLocal, lo, hi };
        }
    }
    // Defensive fallthrough — shouldn't reach for `t ∈ [0, 1]`.
    const last = pieces.length - 1;
    return {
        piece: pieces[last],
        tLocal: 1,
        lo: breaks[last],
        hi: breaks[last + 1],
    };
}

/**
 * Evaluate the directrix at parameter `t`. Curve-agnostic dispatch.
 */
function directrixPoint(
    directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic,
    t: number,
): Vector3 {
    if ('type' in directrix && directrix.type === 'bezier-cubic') {
        return pointOnBezier(directrix, t);
    }
    if ('type' in directrix && directrix.type === 'rational-bezier-cubic') {
        return pointOnRationalBezier(directrix, t);
    }
    // NurbsCurveCubic — distinguished by absence of a 'type' tag and
    // presence of `knots` + `degree === 3`.
    if ('degree' in directrix && directrix.degree === 3 && 'knots' in directrix) {
        const { piece, tLocal } = dispatchNurbsT(directrix, t);
        return pointOnRationalBezier(piece, tLocal);
    }
    throw new Error(
        'TangentDevelopableMath: unsupported directrix type. Accepted: ' +
        "'bezier-cubic', 'rational-bezier-cubic', NurbsCurveCubic (degree 3).",
    );
}

/**
 * Evaluate the **un-normalized** directrix tangent at parameter `t` —
 * i.e. `c'(t)` in the curve's natural parameter, NOT the unit tangent.
 *
 * Keeping the un-normalized form is essential for the surface
 * parameterization `S(t, s) = c(t) + s · c'(t)` — that's the form
 * that has zero Gaussian curvature by construction. Normalizing
 * `c'(t)` would introduce a denominator that breaks the developability.
 *
 * For Bezier directrices the derivative is polynomial of degree
 * `n − 1`. For rational Beziers it's the quotient-rule expression
 * `(N'·D − N·D') / D²`. NURBS curves dispatch to their decomposed
 * rational-Bezier pieces and apply the chain-rule scaling for the
 * global → local parameter rescaling.
 *
 * **Why a private helper.** `RationalBezierMath.rationalBezierTangentAt`
 * normalizes its return value, which is wrong for our surface
 * parameterization. We carry private un-normalized derivative helpers
 * to preserve the polynomial / rational structure of `S(t, s)`. These
 * are exported nowhere — the public surface is the four functions
 * declared below.
 */
function directrixTangentUnnormalized(
    directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic,
    t: number,
): Vector3 {
    if ('type' in directrix && directrix.type === 'bezier-cubic') {
        return bezierDerivative(directrix, t);
    }
    if ('type' in directrix && directrix.type === 'rational-bezier-cubic') {
        return rationalBezierDerivative(directrix, t);
    }
    if ('degree' in directrix && directrix.degree === 3 && 'knots' in directrix) {
        // Chain rule: `c'_global(t) = c'_local(t_local) / (hi - lo)`.
        // The NURBS' global parameter `t ∈ [0, 1]` is rescaled per
        // piece to `t_local ∈ [0, 1]`, so a unit change in `t_local`
        // corresponds to `(hi - lo)` change in `t`. The local derivative
        // is therefore scaled by `1 / (hi - lo)` to recover the global
        // derivative w.r.t. `t`.
        const { piece, tLocal, lo, hi } = dispatchNurbsT(directrix, t);
        const extent = hi - lo;
        const localDeriv = rationalBezierDerivative(piece, tLocal);
        return localDeriv.divideScalar(extent > 0 ? extent : 1);
    }
    throw new Error(
        'TangentDevelopableMath: unsupported directrix type. Accepted: ' +
        "'bezier-cubic', 'rational-bezier-cubic', NurbsCurveCubic (degree 3).",
    );
}

/**
 * Closed-form un-normalized derivative of a non-rational cubic Bezier
 * at parameter `t`. The derivative of `B(t) = Σ B_i(t)·P_i` is the
 * degree-2 Bezier with controls `D_i = 3·(P_{i+1} − P_i)`.
 */
function bezierDerivative(curve: BezierCurve, t: number): Vector3 {
    const [P0, P1, P2, P3] = curve.controls;
    const D0 = new Vector3().subVectors(P1, P0).multiplyScalar(3);
    const D1 = new Vector3().subVectors(P2, P1).multiplyScalar(3);
    const D2 = new Vector3().subVectors(P3, P2).multiplyScalar(3);
    // Quadratic de Casteljau at t.
    const a = D0.lerp(D1, t);
    const b = D1.lerp(D2, t);
    return a.lerp(b, t);
}

/**
 * Closed-form un-normalized derivative of a rational cubic Bezier at
 * parameter `t` via the quotient rule `R'(t) = (N'·D − N·D') / D²`.
 *
 * Returns the genuine `c'(t)` vector — un-normalized. The unit-tangent
 * variant in `RationalBezierMath` normalizes this; we strip that step
 * to preserve the polynomial / rational structure of `S(t, s)`.
 */
function rationalBezierDerivative(curve: RationalBezierCubic, t: number): Vector3 {
    const [P0, P1, P2, P3] = curve.controls;
    const [w0, w1, w2, w3] = curve.weights;
    const s = 1 - t;
    const B0 = s * s * s,     dB0 = -3 * s * s;
    const B1 = 3 * s * s * t, dB1 = 3 * (s * s - 2 * t * s);
    const B2 = 3 * s * t * t, dB2 = 3 * (2 * s * t - t * t);
    const B3 = t * t * t,     dB3 = 3 * t * t;
    const Nx  = B0  * w0 * P0.x + B1  * w1 * P1.x + B2  * w2 * P2.x + B3  * w3 * P3.x;
    const Ny  = B0  * w0 * P0.y + B1  * w1 * P1.y + B2  * w2 * P2.y + B3  * w3 * P3.y;
    const Nz  = B0  * w0 * P0.z + B1  * w1 * P1.z + B2  * w2 * P2.z + B3  * w3 * P3.z;
    const dNx = dB0 * w0 * P0.x + dB1 * w1 * P1.x + dB2 * w2 * P2.x + dB3 * w3 * P3.x;
    const dNy = dB0 * w0 * P0.y + dB1 * w1 * P1.y + dB2 * w2 * P2.y + dB3 * w3 * P3.y;
    const dNz = dB0 * w0 * P0.z + dB1 * w1 * P1.z + dB2 * w2 * P2.z + dB3 * w3 * P3.z;
    const D  = B0  * w0 + B1  * w1 + B2  * w2 + B3  * w3;
    const dD = dB0 * w0 + dB1 * w1 + dB2 * w2 + dB3 * w3;
    if (Math.abs(D) < VANISHING_FLOOR) return new Vector3(0, 0, 0);
    const D2 = D * D;
    return new Vector3(
        (dNx * D - Nx * dD) / D2,
        (dNy * D - Ny * dD) / D2,
        (dNz * D - Nz * dD) / D2,
    );
}

/**
 * Closed-form **second** derivative of a non-rational cubic Bezier at
 * parameter `t`. The second derivative is the degree-1 Bezier (i.e.
 * linear interp) with controls
 * `D'_i = 6·(P_{i+2} − 2·P_{i+1} + P_i)` for `i = 0, 1`.
 *
 * Used by {@link firstFormTangentDevelopable} to compute the
 * off-diagonal first-form coefficient.
 */
function bezierSecondDerivative(curve: BezierCurve, t: number): Vector3 {
    const [P0, P1, P2, P3] = curve.controls;
    const Dp0 = new Vector3()
        .copy(P2).sub(P1).sub(P1).add(P0).multiplyScalar(6);
    const Dp1 = new Vector3()
        .copy(P3).sub(P2).sub(P2).add(P1).multiplyScalar(6);
    return Dp0.lerp(Dp1, t);
}

/**
 * Closed-form **second** derivative of a rational cubic Bezier at
 * parameter `t`. Built from the higher-order quotient rule.
 *
 *   R(t) = N(t) / D(t)
 *   R'(t)  = (N'D − N D') / D²
 *   R''(t) = (N''D − N D'') / D² − 2·R'(t)·D' / D
 *          = (N''D² − N D'' D − 2 (N' D − N D') D') / D³
 *
 * Used by {@link firstFormTangentDevelopable}.
 */
function rationalBezierSecondDerivative(curve: RationalBezierCubic, t: number): Vector3 {
    const [P0, P1, P2, P3] = curve.controls;
    const [w0, w1, w2, w3] = curve.weights;
    const s = 1 - t;
    // Bernstein basis values + first + second derivatives at t.
    const B0  = s * s * s;
    const B1  = 3 * s * s * t;
    const B2  = 3 * s * t * t;
    const B3  = t * t * t;
    const dB0 = -3 * s * s;
    const dB1 = 3 * (s * s - 2 * t * s);
    const dB2 = 3 * (2 * s * t - t * t);
    const dB3 = 3 * t * t;
    // Second derivative of B_i(t):
    //   B0(t) = (1-t)^3        → B0'' = 6·(1-t)
    //   B1(t) = 3(1-t)^2·t     → B1'' = 6·(3t - 2)  (computed below)
    //   B2(t) = 3(1-t)·t^2     → B2'' = 6·(1 - 3t)
    //   B3(t) = t^3            → B3'' = 6·t
    // Standard verification:
    //   d²/dt² of 3(1-t)²t = d/dt[3(1-3t)·... ]; expand:
    //   B1 = 3t - 6t² + 3t³ → B1' = 3 - 12t + 9t² → B1'' = -12 + 18t = 6·(3t - 2).
    //   B2 = 3t² - 3t³     → B2' = 6t - 9t²     → B2'' = 6 - 18t = 6·(1 - 3t).
    const ddB0 = 6 * s;
    const ddB1 = 6 * (3 * t - 2);
    const ddB2 = 6 * (1 - 3 * t);
    const ddB3 = 6 * t;
    // N(t) and its first + second derivatives.
    const Nx   = B0   * w0 * P0.x + B1   * w1 * P1.x + B2   * w2 * P2.x + B3   * w3 * P3.x;
    const Ny   = B0   * w0 * P0.y + B1   * w1 * P1.y + B2   * w2 * P2.y + B3   * w3 * P3.y;
    const Nz   = B0   * w0 * P0.z + B1   * w1 * P1.z + B2   * w2 * P2.z + B3   * w3 * P3.z;
    const dNx  = dB0  * w0 * P0.x + dB1  * w1 * P1.x + dB2  * w2 * P2.x + dB3  * w3 * P3.x;
    const dNy  = dB0  * w0 * P0.y + dB1  * w1 * P1.y + dB2  * w2 * P2.y + dB3  * w3 * P3.y;
    const dNz  = dB0  * w0 * P0.z + dB1  * w1 * P1.z + dB2  * w2 * P2.z + dB3  * w3 * P3.z;
    const ddNx = ddB0 * w0 * P0.x + ddB1 * w1 * P1.x + ddB2 * w2 * P2.x + ddB3 * w3 * P3.x;
    const ddNy = ddB0 * w0 * P0.y + ddB1 * w1 * P1.y + ddB2 * w2 * P2.y + ddB3 * w3 * P3.y;
    const ddNz = ddB0 * w0 * P0.z + ddB1 * w1 * P1.z + ddB2 * w2 * P2.z + ddB3 * w3 * P3.z;
    // D(t) and its first + second derivatives.
    const D   = B0   * w0 + B1   * w1 + B2   * w2 + B3   * w3;
    const dD  = dB0  * w0 + dB1  * w1 + dB2  * w2 + dB3  * w3;
    const ddD = ddB0 * w0 + ddB1 * w1 + ddB2 * w2 + ddB3 * w3;
    if (Math.abs(D) < VANISHING_FLOOR) return new Vector3(0, 0, 0);
    // Build R''(t) component-wise:
    //   R'' = (N''·D − N·D'') / D² − 2·D'/D · (N'·D − N·D') / D²
    //       = (N''·D² − N·D''·D − 2·D'·(N'·D − N·D')) / D³
    const D2 = D * D;
    const D3 = D2 * D;
    const computeComponent = (N: number, dN: number, ddN: number): number => {
        return (ddN * D2 - N * ddD * D - 2 * dD * (dN * D - N * dD)) / D3;
    };
    return new Vector3(
        computeComponent(Nx, dNx, ddNx),
        computeComponent(Ny, dNy, ddNy),
        computeComponent(Nz, dNz, ddNz),
    );
}

/**
 * Second derivative of the directrix at parameter `t`. Curve-agnostic.
 */
function directrixSecondDerivative(
    directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic,
    t: number,
): Vector3 {
    if ('type' in directrix && directrix.type === 'bezier-cubic') {
        return bezierSecondDerivative(directrix, t);
    }
    if ('type' in directrix && directrix.type === 'rational-bezier-cubic') {
        return rationalBezierSecondDerivative(directrix, t);
    }
    if ('degree' in directrix && directrix.degree === 3 && 'knots' in directrix) {
        // Chain rule: `c''_global(t) = c''_local(t_local) / (hi - lo)^2`.
        const { piece, tLocal, lo, hi } = dispatchNurbsT(directrix, t);
        const extent = hi - lo;
        const localSecond = rationalBezierSecondDerivative(piece, tLocal);
        const factor = extent > 0 ? 1 / (extent * extent) : 1;
        return localSecond.multiplyScalar(factor);
    }
    throw new Error(
        'TangentDevelopableMath: unsupported directrix type for second derivative.',
    );
}

/**
 * The directrix's turning vector `(c' × c'')/|c'|²` at `t`: its length is
 * how fast the unit tangent turns in `t` (`κ·|c'|`), its direction the
 * binormal. The zero vector where `c'` vanishes.
 * @internal
 */
export function directrixTurning(surface: TangentDevelopableSurface, t: number): Vector3 {
    const c1 = directrixTangentUnnormalized(surface.directrix, t);
    const g = c1.lengthSq();
    if (!(g > 0)) return new Vector3();
    return c1.cross(directrixSecondDerivative(surface.directrix, t)).divideScalar(g);
}

// ─── Public API ─────────────────────────────────────────────────────

/**
 * Validate that `sRange` is well-formed: finite values with
 * `s_min ≤ s_max`. (Equality is admitted as a zero-area degenerate
 * strip for boundary-case robustness; callers wanting strict non-empty
 * surfaces should enforce `s_min < s_max` themselves.)
 *
 * Throws on violation.
 */
function validateSRange(surface: TangentDevelopableSurface): void {
    const [sMin, sMax] = surface.sRange;
    if (!Number.isFinite(sMin) || !Number.isFinite(sMax)) {
        throw new Error(
            `TangentDevelopableSurface: sRange components must be finite ` +
            `(got [${sMin}, ${sMax}]).`,
        );
    }
    if (sMin > sMax) {
        throw new Error(
            `TangentDevelopableSurface: sRange has s_min > s_max ` +
            `([${sMin}, ${sMax}]).`,
        );
    }
}

/**
 * Evaluate the surface at `(t, s) ∈ [0, 1] × sRange`.
 *
 *     S(t, s) = c(t) + s · c'(t)
 *
 * The `t` parameter is clamped at `[0, 1]` for the directrix
 * evaluation; `s` is NOT clamped — callers may probe outside the
 * declared `sRange` (e.g. to extend a ruling beyond the surface's
 * declared extent) and the math returns the corresponding point on
 * the (extended) ruling line.
 *
 * @param surface - The tangent-developable surface.
 * @param t - Directrix parameter, `[0, 1]`.
 * @param s - Ruling parameter (typically within `sRange`).
 * @returns Surface point in 3D.
 * @internal
 */
export function pointOnTangentDevelopable(
    surface: TangentDevelopableSurface,
    t: number,
    s: number,
): Vector3 {
    if (!Number.isFinite(t) || !Number.isFinite(s)) {
        throw new Error(
            `pointOnTangentDevelopable: t and s must be finite (got t=${t}, s=${s}).`,
        );
    }
    const c = directrixPoint(surface.directrix, t);
    const cPrime = directrixTangentUnnormalized(surface.directrix, t);
    return c.add(cPrime.multiplyScalar(s));
}

/**
 * Compute the first-form metric coefficients at `(t, s)`. The first
 * fundamental form of a parameterized surface `S(t, s)` is the 2×2
 * symmetric matrix
 *
 *     [ E   F ]   [ S_t · S_t    S_t · S_s ]
 *     [ F   G ] = [ S_s · S_t    S_s · S_s ]
 *
 * For the tangent-developable surface `S(t, s) = c(t) + s · c'(t)`:
 *
 *   S_s = c'(t)                            (independent of `s`)
 *   S_t = c'(t) + s · c''(t)
 *
 *   G = S_s · S_s = |c'|²
 *   E = S_t · S_t = |c'|² + 2 s (c'·c'') + s² |c''|²
 *   F = S_t · S_s = c' · c' + s (c' · c'') = |c'|² + s (c' · c'')
 *
 * **Why the off-diagonal is non-zero in general.** Unlike Lang–Röschel
 * ladder-pair patches where the construction can sometimes make
 * rulings perpendicular to the directrix, here the rulings ARE the
 * directrix tangents — so `S_s · S_t = c' · (c' + s c'') ≠ 0` in
 * general. Critically, this does **not** imply non-developability:
 * the Gaussian curvature `K` vanishes regardless. The off-diagonal
 * value is reported for first-form analysis (e.g. arc-length /
 * geodesic computations); developability is established by the
 * surface's construction, not by `F = 0`.
 *
 * @returns Object with the three first-form metric quantities:
 *   - `ds_dt_norm` — `|S_t|` (the `√E` value)
 *   - `ds_ds_norm` — `|S_s|` (the `√G` value)
 *   - `gMixed` — the off-diagonal `F = S_t · S_s`
 * @internal
 */
export function firstFormTangentDevelopable(
    surface: TangentDevelopableSurface,
    t: number,
    s: number,
): { ds_dt_norm: number; ds_ds_norm: number; gMixed: number } {
    if (!Number.isFinite(t) || !Number.isFinite(s)) {
        throw new Error(
            `firstFormTangentDevelopable: t and s must be finite (got t=${t}, s=${s}).`,
        );
    }
    const cPrime = directrixTangentUnnormalized(surface.directrix, t);
    const cPrimePrime = directrixSecondDerivative(surface.directrix, t);
    // S_s = c'(t)
    const S_s = cPrime;
    // S_t = c'(t) + s · c''(t)
    const S_t = new Vector3().copy(cPrime).add(
        new Vector3().copy(cPrimePrime).multiplyScalar(s),
    );
    const E = S_t.dot(S_t);
    const G = S_s.dot(S_s);
    const F = S_t.dot(S_s);
    return {
        ds_dt_norm: Math.sqrt(Math.max(0, E)),
        ds_ds_norm: Math.sqrt(Math.max(0, G)),
        gMixed: F,
    };
}

/**
 * Tessellate the surface to a `(densityT + 1) × (densityS + 1)` grid.
 *
 * The returned array is row-major in `(t, s)`:
 * `out[i * (densityS + 1) + j]` is the sample at `t = i / densityT`,
 * `s = sMin + (sMax − sMin) · j / densityS`.
 *
 * @param surface - The tangent-developable surface.
 * @param densityT - Subdivision count in the directrix (`t`) direction.
 *                   Must be a positive integer.
 * @param densityS - Subdivision count in the ruling (`s`) direction.
 *                   Must be a positive integer.
 * @returns Flat row-major array of `(densityT + 1) · (densityS + 1)`
 *          points.
 * @internal
 */
export function tessellateTangentDevelopable(
    surface: TangentDevelopableSurface,
    densityT: number,
    densityS: number,
): Vector3[] {
    if (!Number.isFinite(densityT) || !Number.isInteger(densityT) || densityT < 1) {
        throw new Error(
            `tessellateTangentDevelopable: densityT must be a positive integer ` +
            `(got ${densityT}).`,
        );
    }
    if (!Number.isFinite(densityS) || !Number.isInteger(densityS) || densityS < 1) {
        throw new Error(
            `tessellateTangentDevelopable: densityS must be a positive integer ` +
            `(got ${densityS}).`,
        );
    }
    validateSRange(surface);

    const [sMin, sMax] = surface.sRange;
    const out: Vector3[] = [];
    for (let i = 0; i <= densityT; i++) {
        const t = i / densityT;
        // Cache the directrix point + tangent for this `t` so the
        // inner `j` loop reuses them (each ruling shares one base
        // and direction).
        const c = directrixPoint(surface.directrix, t);
        const cPrime = directrixTangentUnnormalized(surface.directrix, t);
        for (let j = 0; j <= densityS; j++) {
            const s = sMin + (sMax - sMin) * (j / densityS);
            out.push(new Vector3().copy(c).add(
                new Vector3().copy(cPrime).multiplyScalar(s),
            ));
        }
    }
    return out;
}

/**
 * Extract the ruling line at parameter `t` — the tangent line of the
 * directrix at `c(t)`. Returns `{base, direction}` where `direction`
 * is the **unit** tangent (normalized — this is the canonical "ruling
 * direction" the user would see).
 *
 * The (un-normalized) parameter-domain tangent used internally by
 * {@link pointOnTangentDevelopable} is the polynomial-clean form; the
 * unit tangent here is the geometric form (no parameter information
 * preserved).
 *
 * **Degenerate case.** If `|c'(t)| < 1e-12` (the curve has zero speed
 * at this parameter — e.g. a cusp or stationary point), returns
 * `direction = (0, 0, 0)`. Callers should check and decide how to
 * handle that case (typical: skip that `t` value when tessellating).
 *
 * @param surface - The tangent-developable surface.
 * @param t - Directrix parameter, `[0, 1]`.
 * @returns `{base: c(t), direction: unit tangent}`.
 * @internal
 */
export function rulingAt(
    surface: TangentDevelopableSurface,
    t: number,
): { base: Vector3; direction: Vector3 } {
    if (!Number.isFinite(t)) {
        throw new Error(`rulingAt: t must be finite (got ${t}).`);
    }
    const base = directrixPoint(surface.directrix, t);
    const cPrime = directrixTangentUnnormalized(surface.directrix, t);
    const len = cPrime.length();
    // ADR-083: zero sentinel — guards the normalize, not a size test.
    if (len < UNIT_ZERO) {
        return { base, direction: new Vector3(0, 0, 0) };
    }
    return {
        base,
        direction: cPrime.divideScalar(len),
    };
}

/**
 * Compute the **unit surface normal** at `(t, s)`.
 *
 * For the tangent-developable surface `S(t, s) = c(t) + s · c'(t)`:
 *
 *   S_t = c'(t) + s · c''(t)
 *   S_s = c'(t)
 *   S_t × S_s = (c'(t) + s · c''(t)) × c'(t) = s · (c''(t) × c'(t))
 *
 * The normal is therefore `n̂ ∝ c''(t) × c'(t)` (independent of `s` up
 * to scaling — except at the edge of regression `s = 0` where the cross
 * product becomes zero and the normal is undefined).
 *
 * Sign convention: returns `S_t × S_s / |...|`, which matches the
 * outward-pointing normal when the surface's `(t, s)` parameterization
 * is right-handed at the queried point.
 *
 * **Degenerate cases:**
 * - At `s = 0` (the edge of regression): `S_t × S_s = 0` and the normal
 *   is geometrically undefined. Returns the **limiting** normal
 *   `c''(t) × c'(t) / |c''(t) × c'(t)|` — the normal direction of the
 *   surface as `s → 0⁺`. If `c''(t) × c'(t) = 0` too (e.g. inflection
 *   point where `c''(t) = 0` or cusp where `c'(t) = 0`), returns the
 *   zero vector.
 * - If `c'(t)` and `c''(t)` are collinear (the directrix is locally
 *   straight): returns the zero vector (the surface is locally planar
 *   in a degenerate way).
 *
 * Callers using this for an "extrude direction" should fall back to a
 * polygon-normal or another heuristic if the returned vector has length
 * `< 1e-12`.
 *
 * @param surface - The tangent-developable surface.
 * @param t - Directrix parameter (`[0, 1]`).
 * @param s - Ruling parameter (typically within `sRange`).
 * @returns Unit normal vector at `(t, s)`, or `(0, 0, 0)` when degenerate.
 * @internal
 */
export function surfaceNormalTangentDevelopable(
    surface: TangentDevelopableSurface,
    t: number,
    s: number,
): Vector3 {
    if (!Number.isFinite(t) || !Number.isFinite(s)) {
        throw new Error(
            `surfaceNormalTangentDevelopable: t and s must be finite ` +
            `(got t=${t}, s=${s}).`,
        );
    }
    const cPrime = directrixTangentUnnormalized(surface.directrix, t);
    const cPrimePrime = directrixSecondDerivative(surface.directrix, t);
    // S_t = c' + s · c'', S_s = c'. S_t × S_s = s · (c'' × c').
    // For s ≠ 0 the sign of the cross product matches the parameterization;
    // at s = 0 the cross product vanishes, so we instead use the limiting
    // direction (c'' × c') itself (sign-agnostic to s) and let the caller
    // pick a sign via the boundary orientation.
    const S_t = new Vector3().copy(cPrime).addScaledVector(cPrimePrime, s);
    const n = new Vector3().crossVectors(S_t, cPrime);
    const len = n.length();
    // ADR-083: zero sentinels (here and below) — both branches give one
    // direction up to sign; they guard the normalize, not a size test.
    if (len < UNIT_ZERO) {
        // Fall back to the s-independent limiting direction
        // (c'' × c'), which encodes the surface normal up to sign at the
        // edge of regression.
        n.crossVectors(cPrimePrime, cPrime);
        const len2 = n.length();
        if (len2 < UNIT_ZERO) return new Vector3(0, 0, 0);
        return n.divideScalar(len2);
    }
    return n.divideScalar(len);
}

/** Rulings read along the directrix to find two that cross. */
const CROSS_RULINGS = 64;

/**
 * Whether two rulings of `surface`, over its `sRange`, cross: the face
 * folds over itself there (a flat directrix that turns past a half turn,
 * its end rulings crossing, (#861)). Rulings next to each other are not
 * read against each other: they meet at the edge of regression, which a
 * range clear of zero leaves out. A directrix that cannot be read counts
 * as crossing none (the builder refuses it on its own).
 * @internal
 */
export function rulingsCross(surface: TangentDevelopableSurface): boolean {
    const [s0, s1] = surface.sRange;
    const ends: Array<[Vector3, Vector3]> = [];
    try {
        for (let i = 0; i <= CROSS_RULINGS; i++) {
            const c = directrixPoint(surface.directrix, i / CROSS_RULINGS);
            const d = directrixTangentUnnormalized(surface.directrix, i / CROSS_RULINGS);
            ends.push([c.clone().addScaledVector(d, s0), c.addScaledVector(d, s1)]);
        }
    } catch {
        return false;
    }
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const [p, q] of ends) for (const x of [p, q]) { lo.min(x); hi.max(x); }
    const near = LINEAR_REL * hi.distanceTo(lo);
    for (let i = 0; i < ends.length; i++) {
        for (let j = i + 2; j < ends.length; j++) {
            if (segmentGap(ends[i][0], ends[i][1], ends[j][0], ends[j][1]) <= near) return true;
        }
    }
    return false;
}

/** The distance between segments `pq` and `uv`. */
function segmentGap(p: Vector3, q: Vector3, u: Vector3, v: Vector3): number {
    const d1 = q.clone().sub(p), d2 = v.clone().sub(u), r = p.clone().sub(u);
    const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r), c = d1.dot(r), b = d1.dot(d2);
    const clamp = (x: number) => Math.min(1, Math.max(0, x));
    const det = a * e - b * b;
    let s = det > 0 ? clamp((b * f - c * e) / det) : 0;
    let t = e > 0 ? (b * s + f) / e : 0;
    if (t < 0 || t > 1) {
        t = clamp(t);
        s = a > 0 ? clamp((b * t - c) / a) : 0;
    }
    return p.clone().addScaledVector(d1, s).distanceTo(u.clone().addScaledVector(d2, t));
}
