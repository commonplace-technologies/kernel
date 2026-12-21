/**
 * ADR-009 F5a Phase 1 — rational cubic Bezier math substrate.
 *
 * Companion to `BezierMath.ts` (which handles non-rational cubic
 * Beziers). This module adds the math primitives for **rational**
 * cubic Bezier curves — the substrate needed for:
 *
 *   - **Exact conics** (circles, ellipses, hyperbolas, parabolas).
 *     A rational quadratic Bezier with weights `(1, w, 1)` exactly
 *     represents any conic section: `w < 1` is an ellipse, `w = 1`
 *     is a parabola, `w > 1` is a hyperbola, and `w = cos(θ/2)`
 *     for a circular arc of half-angle θ. Cubic admits a richer
 *     family.
 *   - **NURBS import** (IFC / STEP exchange formats). NURBS curves
 *     are piecewise rational Beziers in disguise; importing them
 *     converts each Bezier segment into a `RationalBezierCubic` we
 *     can carry in the kernel without loss.
 *
 * ## What this change ships
 *
 * - `RationalBezierCubic` interface (4 control points + 4 weights).
 * - `pointOnRationalBezier(curve, t)` — exact evaluation via
 *   homogeneous de Casteljau (numerically stable).
 * - `rationalBezierTangentAt(curve, t)` — unit tangent via the
 *   quotient-rule derivative of `R(t) = N(t) / D(t)`.
 * - `tessellateRationalBezier(curve, segments)` — uniform sampling.
 * - `tessellateRationalBezierAdaptive(curve, chordDeviation)` —
 *   recursive subdivision until each chord is within `chordDeviation`
 *   of the true curve.
 *
 * ## What this change explicitly does NOT do (deferred F5a Phase 2+)
 *
 * - **No `EdgeCurve` union extension.** The kernel's `EdgeCurve`
 *   variants (`line` / `arc` / `bezier-cubic`) are not yet extended
 *   to include `'rational-bezier-cubic'`. That's a Phase 2 kernel-
 *   wide admission (similar in scope to ADR-008's arc-edge or
 *   ADR-009 F2's developable-bezier face).
 * - **No `RuledFaceSurface` rail support.** A face whose railA is
 *   a rational Bezier curve is not yet a valid kernel input — the
 *   surface-kind taxonomy (planar / ruled / developable-bezier)
 *   doesn't have a slot for "rational-Bezier rail" yet. Phase 2.
 * - **No tessellator integration.** `tessellateHalfEdge` in
 *   `EdgeTessellation.ts` dispatches on the existing 3 variants.
 *   Phase 2 will add the 4th case.
 * - **No NURBS import.** Parsing IFC/STEP NURBS into rational
 *   Beziers requires (a) a parser for each exchange format and
 *   (b) the F5a Phase 2 kernel admission. Phase 3.
 *
 * The Phase 1 deliverable is a self-contained math library that
 * Phase 2 can wire in incrementally without further math work.
 */

import { Vector3 } from './linear';
import type { RationalBezierCubic } from '../half-edge/EdgeCurve';
import { PARAM_RESOLUTION, UNIT_ZERO } from './tolerances/basis';
import { VANISHING_FLOOR } from './tolerances/math';
import { SingularRationalEvaluation } from '../half-edge/DegeneracyErrors';
import * as libm from './fdlibm';

// ─── Type ───────────────────────────────────────────────────────────

/**
 * Re-export of `RationalBezierCubic` from the canonical `EdgeCurve.ts`
 * location (F5a Phase 2a migration). The interface body now lives next
 * to the other `EdgeCurve` variants (`BezierCurve`, `ArcCurve`, …) so a
 * half-edge can carry one as its `curve` field; the math functions in
 * this module operate on it.
 *
 * **Semantics** (unchanged from F5a Phase 1):
 *
 * `R(t) = (Σ B_i(t)·w_i·P_i) / (Σ B_i(t)·w_i)` for `t ∈ [0, 1]`,
 * where `B_i(t)` is the Bernstein basis of degree 3.
 *
 * **Weights must be positive** (`w_i > 0`). Zero or negative weights
 * produce degenerate / singular curves; the math functions assume
 * positive weights.
 *
 * **Identity case.** With all weights equal, the rational form
 * collapses to the non-rational `BezierCurve`. Use that simpler type
 * when weights aren't varied; this module is for genuinely-rational
 * cases (conic sections, NURBS pieces).
 */
export type { RationalBezierCubic };

// ─── Evaluation ─────────────────────────────────────────────────────

/**
 * Evaluate a rational cubic Bezier at parameter `t ∈ [0, 1]` via
 * homogeneous de Casteljau.
 *
 * Lifts each control point + weight to 4D as `(w_i·P_i, w_i)`,
 * applies standard cubic de Casteljau in 4D, then projects back
 * to 3D by dividing by the final w component. Numerically stable
 * for all `t`.
 *
 * Matches the corner cases exactly:
 *   `pointOnRationalBezier(c, 0)` === `c.controls[0]`
 *   `pointOnRationalBezier(c, 1)` === `c.controls[3]`
 * @internal
 */
export function pointOnRationalBezier(curve: RationalBezierCubic, t: number): Vector3 {
    return pointOnRationalBezierInto(curve, t, new Vector3());
}

/**
 * {@link pointOnRationalBezier} written into `out` (and returned): the
 * same arithmetic, no new vector.
 * @internal
 */
export function pointOnRationalBezierInto(curve: RationalBezierCubic, t: number, out: Vector3): Vector3 {
    // Indexed, not destructured: array destructuring walks an iterator
    // and allocates its result objects on every call.
    const c = curve.controls, w = curve.weights;
    const P0 = c[0], P1 = c[1], P2 = c[2], P3 = c[3];
    const w0 = w[0], w1 = w[1], w2 = w[2], w3 = w[3];
    // Lift to homogeneous coordinates.
    let x0 = P0.x * w0, y0 = P0.y * w0, z0 = P0.z * w0, ww0 = w0;
    let x1 = P1.x * w1, y1 = P1.y * w1, z1 = P1.z * w1, ww1 = w1;
    let x2 = P2.x * w2, y2 = P2.y * w2, z2 = P2.z * w2, ww2 = w2;
    const x3 = P3.x * w3, y3 = P3.y * w3, z3 = P3.z * w3, ww3 = w3;
    const s = 1 - t;
    // Level 1.
    x0 = s * x0 + t * x1; y0 = s * y0 + t * y1; z0 = s * z0 + t * z1; ww0 = s * ww0 + t * ww1;
    x1 = s * x1 + t * x2; y1 = s * y1 + t * y2; z1 = s * z1 + t * z2; ww1 = s * ww1 + t * ww2;
    x2 = s * x2 + t * x3; y2 = s * y2 + t * y3; z2 = s * z2 + t * z3; ww2 = s * ww2 + t * ww3;
    // Level 2.
    x0 = s * x0 + t * x1; y0 = s * y0 + t * y1; z0 = s * z0 + t * z1; ww0 = s * ww0 + t * ww1;
    x1 = s * x1 + t * x2; y1 = s * y1 + t * y2; z1 = s * z1 + t * z2; ww1 = s * ww1 + t * ww2;
    // Level 3.
    x0 = s * x0 + t * x1; y0 = s * y0 + t * y1; z0 = s * z0 + t * z1; ww0 = s * ww0 + t * ww1;
    // Project back to 3D.
    if (Math.abs(ww0) < VANISHING_FLOOR) {
        // Positive weights cannot get here; the origin this returned was a
        // legal point.
        throw new SingularRationalEvaluation('pointOnRationalBezier', `t = ${t}`);
    }
    return out.set(x0 / ww0, y0 / ww0, z0 / ww0);
}

/**
 * Unit tangent vector at parameter `t`. Uses the quotient-rule
 * derivative `R'(t) = [N'(t)·D(t) - N(t)·D'(t)] / D(t)²` where
 * `N(t) = Σ B_i(t)·w_i·P_i` and `D(t) = Σ B_i(t)·w_i`.
 *
 * Returns a zero vector if the derivative magnitude falls below
 * `1e-12` (e.g., singular control configuration).
 * @internal
 */
export function rationalBezierTangentAt(curve: RationalBezierCubic, t: number): Vector3 {
    const c = curve.controls, w = curve.weights;
    const P0 = c[0], P1 = c[1], P2 = c[2], P3 = c[3];
    const w0 = w[0], w1 = w[1], w2 = w[2], w3 = w[3];
    // Bernstein basis values + derivatives at t.
    const s = 1 - t;
    const B0 = s * s * s,         dB0 = -3 * s * s;
    const B1 = 3 * s * s * t,     dB1 = 3 * (s * s - 2 * t * s);
    const B2 = 3 * s * t * t,     dB2 = 3 * (2 * s * t - t * t);
    const B3 = t * t * t,         dB3 = 3 * t * t;
    // Numerator vector N(t) and its derivative N'(t).
    const Nx  = B0  * w0 * P0.x + B1  * w1 * P1.x + B2  * w2 * P2.x + B3  * w3 * P3.x;
    const Ny  = B0  * w0 * P0.y + B1  * w1 * P1.y + B2  * w2 * P2.y + B3  * w3 * P3.y;
    const Nz  = B0  * w0 * P0.z + B1  * w1 * P1.z + B2  * w2 * P2.z + B3  * w3 * P3.z;
    const dNx = dB0 * w0 * P0.x + dB1 * w1 * P1.x + dB2 * w2 * P2.x + dB3 * w3 * P3.x;
    const dNy = dB0 * w0 * P0.y + dB1 * w1 * P1.y + dB2 * w2 * P2.y + dB3 * w3 * P3.y;
    const dNz = dB0 * w0 * P0.z + dB1 * w1 * P1.z + dB2 * w2 * P2.z + dB3 * w3 * P3.z;
    // Denominator D(t) and its derivative D'(t).
    const D  = B0  * w0 + B1  * w1 + B2  * w2 + B3  * w3;
    const dD = dB0 * w0 + dB1 * w1 + dB2 * w2 + dB3 * w3;
    if (Math.abs(D) < VANISHING_FLOOR) return new Vector3(0, 0, 0);
    // Quotient rule: R' = (N'·D - N·D') / D².
    const D2 = D * D;
    const Rx = (dNx * D - Nx * dD) / D2;
    const Ry = (dNy * D - Ny * dD) / D2;
    const Rz = (dNz * D - Nz * dD) / D2;
    const len = Math.sqrt(Rx * Rx + Ry * Ry + Rz * Rz);
    // ADR-083: zero sentinel — guards the normalize, not a size test.
    if (len < UNIT_ZERO) return new Vector3(0, 0, 0);
    return new Vector3(Rx / len, Ry / len, Rz / len);
}

// ─── Tessellation ───────────────────────────────────────────────────

/**
 * Uniform tessellation: `segments + 1` points evenly spaced in `t`
 * from 0 to 1 inclusive. For most rendering / Boolean composition
 * use cases prefer the adaptive variant.
 * @internal
 */
export function tessellateRationalBezier(
    curve: RationalBezierCubic,
    segments: number,
): Vector3[] {
    // Reject NaN / Infinity / non-integer / non-positive segments
    // upfront — otherwise `segments < 1` lets `NaN` and `1.5` slip
    // past (NaN fails comparisons silently, non-integers omit `t=1`).
    // (Per review.)
    if (!Number.isFinite(segments) || !Number.isInteger(segments) || segments < 1) {
        throw new Error(
            `tessellateRationalBezier: segments must be a positive integer (got ${segments})`,
        );
    }
    const out: Vector3[] = [];
    for (let i = 0; i <= segments; i++) {
        out.push(pointOnRationalBezier(curve, i / segments));
    }
    return out;
}

/**
 * Adaptive tessellation: recursively subdivide intervals until each
 * sub-chord's mid-point is within `chordDeviation` of the true curve.
 *
 * Returns sample points in increasing-`t` order, inclusive of both
 * endpoints. Matches `tessellateBezierAdaptive`'s pattern; uses the
 * same convergence criterion (mid-point chord error).
 *
 * Cost is `O(N log N)` worst case (N = output point count); for
 * typical conic-section weights the result is 8–32 points for a
 * 1-mm chord deviation on a 1-m scale curve.
 * @internal
 */
export function tessellateRationalBezierAdaptive(
    curve: RationalBezierCubic,
    chordDeviation: number,
): Vector3[] {
    // Reject NaN / Infinity / non-positive chordDeviation upfront. With
    // NaN, `dev <= chordDeviation` is always false → recursion runs to
    // the depth cap producing exponential output. (Per review.)
    if (!Number.isFinite(chordDeviation) || chordDeviation <= 0) {
        throw new Error(
            `tessellateRationalBezierAdaptive: chordDeviation must be a ` +
            `positive finite number (got ${chordDeviation})`,
        );
    }
    const samples: Vector3[] = [];
    const recur = (t0: number, t1: number, p0: Vector3, p1: Vector3, depth: number) => {
        const tm = 0.5 * (t0 + t1);
        const pmTrue = pointOnRationalBezier(curve, tm);
        const pmMid = new Vector3().lerpVectors(p0, p1, 0.5);
        const dev = pmTrue.distanceTo(pmMid);
        // Stop recursion when mid-chord deviation is within tolerance
        // OR depth limit reached. The cap (16) matches
        // `BezierMath.tessellateBezierAdaptive`'s precedent —
        // 2^16 = 65536 sub-segments is well past any sensible curve.
        // Previously 32 (~4 billion), which was a generous-bordering-
        // on-pathological choice. (Per review.)
        if (dev <= chordDeviation || depth > 16) {
            samples.push(p1);
            return;
        }
        recur(t0, tm, p0, pmTrue, depth + 1);
        recur(tm, t1, pmTrue, p1, depth + 1);
    };
    const p0 = pointOnRationalBezier(curve, 0);
    const p1 = pointOnRationalBezier(curve, 1);
    samples.push(p0);
    recur(0, 1, p0, p1, 0);
    return samples;
}

// ─── Degree elevation + conic helpers (F5a Phase 2c) ────────────────

/**
 * A quadratic rational Bezier — three control points + three weights.
 *
 * Used only as the input to `degreeElevateQuadraticToCubic`. The
 * shipped kernel-side `EdgeCurve` variant is cubic
 * ({@link RationalBezierCubic}); this is an intermediate value type
 * for the conic-arc helper below.
 * @internal
 */
export interface RationalBezierQuadratic {
    type: 'rational-bezier-quadratic';
    controls: readonly [Vector3, Vector3, Vector3];
    weights: readonly [number, number, number];
}

/**
 * Degree-elevate a quadratic rational Bezier to a cubic one.
 *
 * The resulting cubic traces the IDENTICAL curve (same image in 3D
 * space, same parameterization) — degree elevation is exact, not
 * approximate. Standard derivation (Piegl & Tiller §1.5):
 *
 *   Lift each control point `P_i` and weight `w_i` to homogeneous
 *   4D coordinates `Q'_i = (w_i · P_i, w_i)`. For degree elevation
 *   from degree `n` to `n+1`:
 *
 *     R'_0 = Q'_0
 *     R'_i = (i / (n+1)) · Q'_{i-1} + (1 - i / (n+1)) · Q'_i  for i = 1..n
 *     R'_{n+1} = Q'_n
 *
 *   Then project back: the cubic's weights are the homogeneous w-
 *   coordinates, and the cubic's control points are `R'_i / w_i`.
 *
 * For `n = 2 → 3`:
 *   R'_1 = (1/3) Q'_0 + (2/3) Q'_1
 *   R'_2 = (2/3) Q'_1 + (1/3) Q'_2
 *
 * @param q - The quadratic rational Bezier.
 * @returns A cubic rational Bezier that traces the same curve.
 * @internal
 */
export function degreeElevateQuadraticToCubic(
    q: RationalBezierQuadratic,
): RationalBezierCubic {
    const [P0, P1, P2] = q.controls;
    const [w0, w1, w2] = q.weights;
    // Homogeneous coordinates: (w·P, w).
    const homog = (P: Vector3, w: number): [number, number, number, number] => [
        P.x * w, P.y * w, P.z * w, w,
    ];
    const H0 = homog(P0, w0);
    const H1 = homog(P1, w1);
    const H2 = homog(P2, w2);

    // R'_0 = H0; R'_1 = (1/3)·H0 + (2/3)·H1; R'_2 = (2/3)·H1 + (1/3)·H2; R'_3 = H2.
    const lerp4 = (
        A: [number, number, number, number],
        B: [number, number, number, number],
        t: number,
    ): [number, number, number, number] => [
        (1 - t) * A[0] + t * B[0],
        (1 - t) * A[1] + t * B[1],
        (1 - t) * A[2] + t * B[2],
        (1 - t) * A[3] + t * B[3],
    ];
    const R0 = H0;
    const R1 = lerp4(H0, H1, 2 / 3);
    const R2 = lerp4(H1, H2, 1 / 3);
    const R3 = H2;

    // Project back: P = (x/w, y/w, z/w); weight is the w component.
    const project = (R: [number, number, number, number]): { P: Vector3; w: number } => {
        const w = R[3];
        return { P: new Vector3(R[0] / w, R[1] / w, R[2] / w), w };
    };
    const c0 = project(R0);
    const c1 = project(R1);
    const c2 = project(R2);
    const c3 = project(R3);
    return {
        type: 'rational-bezier-cubic',
        controls: [c0.P, c1.P, c2.P, c3.P],
        weights: [c0.w, c1.w, c2.w, c3.w],
    };
}

/**
 * Build a cubic rational Bezier that EXACTLY represents a circular
 * arc of given radius and sweep angle.
 *
 * The arc lies in the XY plane, centered at origin, starting at
 * `(radius, 0, 0)` and sweeping CCW by `sweepAngle` radians to
 * `(radius · cos(sweep), radius · sin(sweep), 0)`.
 *
 * Implementation: the quadratic rational form with weights
 * `(1, cos(sweep/2), 1)` is the textbook exact representation
 * (Piegl & Tiller §1.4). Degree-elevate that to cubic via
 * {@link degreeElevateQuadraticToCubic}. The resulting cubic traces
 * the same circular arc — verified analytically (the midpoint of the
 * cubic at `t=0.5` lies on the circle to floating-point precision)
 * and by external precedent (the `(P0, P1, P2)` quadratic-control
 * geometry is the tangent-line-intersection construction; degree
 * elevation preserves all evaluation properties).
 *
 * @param radius - Positive scalar radius.
 * @param sweepAngle - Sweep in radians. Range `(0, π]`. Wider sweeps
 *        (> π) require splitting into multiple Bezier pieces; this
 *        helper rejects them (a multi-piece composer is a follow-up).
 * @returns A cubic rational Bezier whose curve image is the circular
 *          arc.
 * @internal
 */
export function makeCircularArcAsRationalBezier(
    radius: number,
    sweepAngle: number,
): RationalBezierCubic {
    if (!Number.isFinite(radius) || radius <= 0) {
        throw new Error(
            `makeCircularArcAsRationalBezier: radius must be a positive ` +
            `finite number (got ${radius})`,
        );
    }
    if (!Number.isFinite(sweepAngle) || !(sweepAngle > 0) || sweepAngle > Math.PI + PARAM_RESOLUTION) {
        throw new Error(
            `makeCircularArcAsRationalBezier: sweepAngle must be in (0, π] ` +
            `radians (got ${sweepAngle}). Wider sweeps require multi-piece ` +
            'composition (deferred to a follow-up helper).',
        );
    }
    const halfSweep = sweepAngle * 0.5;
    const cosHalf = libm.cos(halfSweep);
    // Quadratic rational Bezier in XY plane:
    //   P0 = (r, 0, 0)
    //   P1 = intersection of the tangent lines at P0 and P2.
    //        Tangent at P0 (which sits on the +X axis) goes +Y, so
    //        P1.x = r exactly. Tangent at P2 intersects that vertical
    //        line at y = r · tan(halfSweep).
    //   P2 = (r·cos(sweep), r·sin(sweep), 0)
    //   weights = (1, cosHalf, 1)
    const P0 = new Vector3(radius, 0, 0);
    const P1 = new Vector3(radius, radius * libm.tan(halfSweep), 0);
    const P2 = new Vector3(radius * libm.cos(sweepAngle), radius * libm.sin(sweepAngle), 0);
    const quad: RationalBezierQuadratic = {
        type: 'rational-bezier-quadratic',
        controls: [P0, P1, P2],
        weights: [1, cosHalf, 1],
    };
    return degreeElevateQuadraticToCubic(quad);
}
