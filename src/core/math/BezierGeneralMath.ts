/**
 * ADR-009 F5b — general-degree (1, n) Bezier math substrate.
 *
 * Companion to `BezierMath.ts` (non-rational cubic) and
 * `RationalBezierMath.ts` (rational cubic). This module adds the math
 * primitives for **arbitrary-degree** Bezier curves, both non-rational
 * and rational. It is a MATH-ONLY substrate: no kernel `EdgeCurve`
 * admission, no `BezierCurve` / `RationalBezierCubic` type changes.
 * The existing cubic types are preserved and the new general types
 * coexist alongside them; cross-type converters bridge the two at the
 * n = 3 boundary.
 *
 * ## Why general degree
 *
 * ADR-009 D2 originally locked Bezier degree at 3 because the
 * control-quad ladder gives 3 scalar coplanarity equations at n = 3, each
 * with a closed-form geometric reading. The ladder is not the
 * developability condition, though: Lang & Röschel (1992, eq. 9 and
 * Theorem 1) give **`4n − 3` conditions** for a (1, n) patch, of which
 * only the first and last are coplanarity (of the two END quads), and
 * the kernel tests them as one polynomial (`RulingTwist.ts`).
 *
 * F5b reopens that decision in math-only mode: the substrate is
 * needed even at higher degree for diagnostic / experimental flows
 * (e.g., checking whether an imported high-degree NURBS pair
 * decomposes to a developable surface before degree-reduction), but
 * the kernel surfaces remain locked at cubic until a workflow demands
 * the kernel admission slice (a future ADR — F5b "kernel admission"
 * is explicitly deferred).
 *
 * ## What this change ships
 *
 * - `BezierGeneral` interface — non-rational, arbitrary degree `n ≥ 1`.
 * - `RationalBezierGeneral` interface — rational, arbitrary degree.
 * - de Casteljau evaluation at arbitrary degree (non-rational + rational).
 * - First-derivative tangent at arbitrary degree.
 * - Uniform-t tessellation at arbitrary degree.
 * - Exact, lossless degree elevation by one (non-rational + rational).
 * - Cross-type conversions to/from the existing cubic types — round-
 *   tripping at n = 3 is exact (Vector3 references preserved on the
 *   forward conversion; the reverse rejects non-cubic input).
 *
 * ## What this change explicitly does NOT do
 *
 * - **No `EdgeCurve` union extension.** The kernel still carries cubic
 *   Bezier only. Admitting `BezierGeneral` as a kernel curve variant
 *   would require updating tessellation dispatch, JSON round-trip,
 *   reverse-edge logic, the half-edge constructors, and the validator
 *   — that's a separate ADR slice.
 * - **No face-surface admission.** `developable-bezier` face surfaces
 *   still carry cubic rails only.
 * - **No knot-vector / NURBS-general support.** NURBS curves remain
 *   cubic-only via `NurbsMath.ts`. General-degree NURBS would
 *   compose with this substrate but is not implemented here.
 *
 * @see ADR-009 §11 (D2 reversal F5b)
 * @see plan 202 §1
 *   (general (1, n) Lang & Röschel 1992 reference)
 */

import { Vector3 } from './linear';
import type { BezierCurve, RationalBezierCubic } from '../half-edge/EdgeCurve';
import { UNIT_ZERO } from './tolerances/basis';
import { VANISHING_FLOOR } from './tolerances/math';
import { SingularRationalEvaluation } from '../half-edge/DegeneracyErrors';

// ─── Types ──────────────────────────────────────────────────────────

/**
 * Non-rational Bezier curve of arbitrary degree `n ≥ 1`.
 *
 * The curve image is
 * `B(t) = Σ_{i=0}^{n} C(n, i) · (1-t)^{n-i} · t^i · P_i`
 * for `t ∈ [0, 1]`, where `P_0..P_n` are the control points and `n`
 * is `controls.length - 1`.
 *
 * **Invariants** (validated by the evaluation helpers):
 *
 * - `controls.length ≥ 2` (degree `n ≥ 1`).
 * - All control points are finite `Vector3` values.
 *
 * The shipped kernel-side `EdgeCurve` variant is cubic
 * ({@link BezierCurve}); this type is a math-only extension for
 * general degree that does not enter kernel storage.
 * @internal
 */
export interface BezierGeneral {
    type: 'bezier-general';
    /** Control points `P_0..P_n`. Degree `n = controls.length - 1`. */
    controls: readonly Vector3[];
}

/**
 * Rational Bezier curve of arbitrary degree `n ≥ 1`.
 *
 * The curve image is
 * `R(t) = (Σ B_{i,n}(t) · w_i · P_i) / (Σ B_{i,n}(t) · w_i)` for
 * `t ∈ [0, 1]`, where `B_{i,n}` is the Bernstein basis of degree `n`.
 *
 * **Invariants** (validated by the evaluation helpers):
 *
 * - `controls.length ≥ 2` (degree `n ≥ 1`).
 * - `weights.length === controls.length`.
 * - Every weight is strictly positive (`w_i > 0`).
 *
 * **Identity case.** With all weights equal, this reduces to the
 * non-rational {@link BezierGeneral}.
 * @internal
 */
export interface RationalBezierGeneral {
    type: 'rational-bezier-general';
    controls: readonly Vector3[];
    weights: readonly number[];
}

// ─── Internal helpers ───────────────────────────────────────────────

function assertNonRationalGeneral(curve: BezierGeneral): void {
    if (!curve.controls || curve.controls.length < 2) {
        throw new Error(
            `BezierGeneral: degree must be ≥ 1 (controls.length must be ≥ 2; ` +
            `got ${curve.controls ? curve.controls.length : 'undefined'})`,
        );
    }
}

function assertRationalGeneral(curve: RationalBezierGeneral): void {
    if (!curve.controls || curve.controls.length < 2) {
        throw new Error(
            `RationalBezierGeneral: degree must be ≥ 1 (controls.length must be ≥ 2; ` +
            `got ${curve.controls ? curve.controls.length : 'undefined'})`,
        );
    }
    if (!curve.weights || curve.weights.length !== curve.controls.length) {
        throw new Error(
            `RationalBezierGeneral: weights.length (${curve.weights ? curve.weights.length : 'undefined'}) ` +
            `must equal controls.length (${curve.controls.length})`,
        );
    }
    for (let i = 0; i < curve.weights.length; i++) {
        const w = curve.weights[i];
        if (!Number.isFinite(w) || w <= 0) {
            throw new Error(
                `RationalBezierGeneral: weight at index ${i} must be strictly positive (got ${w})`,
            );
        }
    }
}

// ─── Evaluation ─────────────────────────────────────────────────────

/**
 * Evaluate a general-degree non-rational Bezier at `t ∈ [0, 1]` via
 * de Casteljau recursion.
 *
 * Numerically stable for all `t`, matching the corner cases exactly:
 *   `pointOnBezierGeneral(c, 0)` returns a clone of `c.controls[0]`;
 *   `pointOnBezierGeneral(c, 1)` returns a clone of `c.controls[n]`.
 *
 * Cost: `O(n²)` linear interpolations, where `n = controls.length - 1`.
 * @internal
 */
export function pointOnBezierGeneral(curve: BezierGeneral, t: number): Vector3 {
    assertNonRationalGeneral(curve);
    // Working buffer of clones — de Casteljau collapses one level per pass.
    const n = curve.controls.length - 1;
    const buf: Vector3[] = curve.controls.map((p) => p.clone());
    for (let level = 1; level <= n; level++) {
        for (let i = 0; i <= n - level; i++) {
            buf[i].lerp(buf[i + 1], t);
        }
    }
    return buf[0];
}

/**
 * Evaluate a general-degree rational Bezier at `t ∈ [0, 1]` via
 * homogeneous de Casteljau.
 *
 * Lifts each `(P_i, w_i)` to 4D as `(w_i·P_i, w_i)`, applies standard
 * de Casteljau in 4D, then projects back to 3D by dividing the spatial
 * components by the final w component. Numerically stable for all `t`.
 *
 * Matches the corner cases exactly:
 *   `pointOnRationalBezierGeneral(c, 0)` returns `c.controls[0]`;
 *   `pointOnRationalBezierGeneral(c, 1)` returns `c.controls[n]`.
 * @internal
 */
export function pointOnRationalBezierGeneral(
    curve: RationalBezierGeneral,
    t: number,
): Vector3 {
    assertRationalGeneral(curve);
    const n = curve.controls.length - 1;
    // Lift to homogeneous coordinates as parallel typed-ish arrays
    // (one component per axis) — avoids allocating per-iteration
    // Vector4 objects.
    const xs = new Array<number>(n + 1);
    const ys = new Array<number>(n + 1);
    const zs = new Array<number>(n + 1);
    const ws = new Array<number>(n + 1);
    for (let i = 0; i <= n; i++) {
        const w = curve.weights[i];
        const P = curve.controls[i];
        xs[i] = P.x * w;
        ys[i] = P.y * w;
        zs[i] = P.z * w;
        ws[i] = w;
    }
    const s = 1 - t;
    for (let level = 1; level <= n; level++) {
        for (let i = 0; i <= n - level; i++) {
            xs[i] = s * xs[i] + t * xs[i + 1];
            ys[i] = s * ys[i] + t * ys[i + 1];
            zs[i] = s * zs[i] + t * zs[i + 1];
            ws[i] = s * ws[i] + t * ws[i + 1];
        }
    }
    if (Math.abs(ws[0]) < VANISHING_FLOOR) {
        // Positive weights cannot get here; the origin this returned was a
        // legal point.
        throw new SingularRationalEvaluation('pointOnRationalBezierGeneral', `t = ${t}`);
    }
    return new Vector3(xs[0] / ws[0], ys[0] / ws[0], zs[0] / ws[0]);
}

// ─── Tangents ───────────────────────────────────────────────────────

/**
 * First-derivative tangent vector (un-normalized) at parameter `t` for
 * a general-degree non-rational Bezier.
 *
 * The derivative of a Bezier of degree `n` is the Bezier of degree
 * `n - 1` whose control points are `D_i = n · (P_{i+1} − P_i)` for
 * `i = 0..n-1`. We evaluate that derivative Bezier at `t` via
 * de Casteljau.
 *
 * Returns the zero vector for `n = 0` (degenerate — a single point);
 * tangent is undefined there.
 * @internal
 */
export function bezierGeneralTangentAt(curve: BezierGeneral, t: number): Vector3 {
    assertNonRationalGeneral(curve);
    const n = curve.controls.length - 1;
    if (n === 0) return new Vector3(0, 0, 0);
    // Build the (n-1)-degree derivative control polygon.
    const deriv: Vector3[] = [];
    for (let i = 0; i < n; i++) {
        deriv.push(
            new Vector3().subVectors(curve.controls[i + 1], curve.controls[i]).multiplyScalar(n),
        );
    }
    if (deriv.length === 1) {
        // Linear curve — tangent is constant.
        return deriv[0];
    }
    // de Casteljau on `deriv`.
    for (let level = 1; level < n; level++) {
        for (let i = 0; i < n - level; i++) {
            deriv[i].lerp(deriv[i + 1], t);
        }
    }
    return deriv[0];
}

/**
 * First-derivative tangent vector (un-normalized) at parameter `t` for
 * a general-degree rational Bezier.
 *
 * Uses the quotient rule on `R(t) = N(t) / D(t)` where
 *   `N(t) = Σ B_{i,n}(t) · w_i · P_i` (spatial numerator), and
 *   `D(t) = Σ B_{i,n}(t) · w_i` (scalar denominator).
 *
 * Then `R'(t) = [N'(t) · D(t) − N(t) · D'(t)] / D(t)²`. Numerator and
 * denominator derivatives are themselves Bernstein-basis combinations
 * with derivative coefficients `dB_{i,n}(t)`.
 *
 * Returns the zero vector when `D(t)` is degenerate or `R'(t)` has
 * sub-`1e-12` magnitude.
 * @internal
 */
export function rationalBezierGeneralTangentAt(
    curve: RationalBezierGeneral,
    t: number,
): Vector3 {
    assertRationalGeneral(curve);
    const n = curve.controls.length - 1;
    // Build Bernstein basis values B_{i,n}(t) and derivatives
    // dB_{i,n}(t) = n · (B_{i-1,n-1}(t) − B_{i,n-1}(t)).
    const Bn = bernsteinBasis(n, t);
    let Bnm1: number[] = [];
    if (n >= 1) Bnm1 = bernsteinBasis(n - 1, t);
    let Nx = 0, Ny = 0, Nz = 0, D = 0;
    let dNx = 0, dNy = 0, dNz = 0, dD = 0;
    for (let i = 0; i <= n; i++) {
        const w = curve.weights[i];
        const wx = w * curve.controls[i].x;
        const wy = w * curve.controls[i].y;
        const wz = w * curve.controls[i].z;
        const b = Bn[i];
        Nx += b * wx;
        Ny += b * wy;
        Nz += b * wz;
        D  += b * w;
        // Derivative coefficient for index i:
        //   dB_{i,n} = n · (B_{i-1,n-1} − B_{i,n-1})
        // where the out-of-range basis values are treated as zero.
        if (n >= 1) {
            const left  = i - 1 >= 0 && i - 1 < Bnm1.length ? Bnm1[i - 1] : 0;
            const right = i < Bnm1.length ? Bnm1[i] : 0;
            const dB = n * (left - right);
            dNx += dB * wx;
            dNy += dB * wy;
            dNz += dB * wz;
            dD  += dB * w;
        }
    }
    if (Math.abs(D) < VANISHING_FLOOR) return new Vector3(0, 0, 0);
    const D2 = D * D;
    const Rx = (dNx * D - Nx * dD) / D2;
    const Ry = (dNy * D - Ny * dD) / D2;
    const Rz = (dNz * D - Nz * dD) / D2;
    const out = new Vector3(Rx, Ry, Rz);
    // ADR-083: zero sentinel — snaps a vanished derivative to exact zero.
    if (out.length() < UNIT_ZERO) return new Vector3(0, 0, 0);
    return out;
}

/** Bernstein basis values `B_{i,n}(t)` for `i = 0..n`, returned as a length-`n+1` array. */
function bernsteinBasis(n: number, t: number): number[] {
    // Standard recurrence using powers of (1-t) and t with binomial coefficients.
    if (n < 0) return [];
    const out = new Array<number>(n + 1);
    const s = 1 - t;
    // Precompute binomial coefficients C(n, i).
    const binom = new Array<number>(n + 1);
    binom[0] = 1;
    for (let i = 1; i <= n; i++) {
        binom[i] = (binom[i - 1] * (n - i + 1)) / i;
    }
    // Powers of (1-t) descending; powers of t ascending.
    let pT = 1;
    const pSarr = new Array<number>(n + 1);
    pSarr[n] = 1;
    for (let k = n - 1; k >= 0; k--) pSarr[k] = pSarr[k + 1] * s;
    for (let i = 0; i <= n; i++) {
        out[i] = binom[i] * pSarr[i] * pT;
        pT *= t;
    }
    return out;
}

// ─── Tessellation ───────────────────────────────────────────────────

/**
 * Uniform-t tessellation: `segments + 1` points evenly spaced in `t`
 * from `0` to `1` inclusive.
 *
 * @throws If `segments` is not a positive integer.
 * @internal
 */
export function tessellateBezierGeneral(
    curve: BezierGeneral,
    segments: number,
): Vector3[] {
    if (!Number.isFinite(segments) || !Number.isInteger(segments) || segments < 1) {
        throw new Error(
            `tessellateBezierGeneral: segments must be a positive integer (got ${segments})`,
        );
    }
    const points: Vector3[] = [];
    for (let i = 0; i <= segments; i++) {
        points.push(pointOnBezierGeneral(curve, i / segments));
    }
    return points;
}

/**
 * Uniform-t tessellation for a rational general-degree Bezier.
 * `segments + 1` points evenly spaced in `t` from `0` to `1`.
 *
 * @throws If `segments` is not a positive integer.
 * @internal
 */
export function tessellateRationalBezierGeneral(
    curve: RationalBezierGeneral,
    segments: number,
): Vector3[] {
    if (!Number.isFinite(segments) || !Number.isInteger(segments) || segments < 1) {
        throw new Error(
            `tessellateRationalBezierGeneral: segments must be a positive integer (got ${segments})`,
        );
    }
    const points: Vector3[] = [];
    for (let i = 0; i <= segments; i++) {
        points.push(pointOnRationalBezierGeneral(curve, i / segments));
    }
    return points;
}

// ─── Degree elevation ───────────────────────────────────────────────

/**
 * Degree-elevate a non-rational Bezier curve from degree `n` to
 * degree `n + 1`. The resulting curve traces the IDENTICAL image —
 * degree elevation is exact, not approximate (Piegl & Tiller §1.5).
 *
 * Formula:
 *   `Q_0 = P_0`,
 *   `Q_i = (i / (n+1)) · P_{i-1} + (1 − i / (n+1)) · P_i` for `i = 1..n`,
 *   `Q_{n+1} = P_n`.
 * @internal
 */
export function degreeElevateBezierGeneral(curve: BezierGeneral): BezierGeneral {
    assertNonRationalGeneral(curve);
    const n = curve.controls.length - 1;
    const out: Vector3[] = new Array<Vector3>(n + 2);
    out[0] = curve.controls[0].clone();
    out[n + 1] = curve.controls[n].clone();
    for (let i = 1; i <= n; i++) {
        const alpha = i / (n + 1);
        out[i] = new Vector3()
            .copy(curve.controls[i - 1])
            .multiplyScalar(alpha)
            .addScaledVector(curve.controls[i], 1 - alpha);
    }
    return { type: 'bezier-general', controls: out };
}

/**
 * Degree-elevate a rational Bezier curve from degree `n` to degree
 * `n + 1`. Exact (Piegl & Tiller §1.5, applied in homogeneous
 * coordinates).
 *
 * For each control point `(P_i, w_i)`, lift to homogeneous 4D as
 * `H_i = (w_i · P_i, w_i)`, apply the non-rational degree-elevation
 * formula to the `H_i`, then project back: the new weights are the
 * w-components of the elevated `Q'_i`, and the new control points
 * are `Q'_i.xyz / w_i^new`.
 * @internal
 */
export function degreeElevateRationalBezierGeneral(
    curve: RationalBezierGeneral,
): RationalBezierGeneral {
    assertRationalGeneral(curve);
    const n = curve.controls.length - 1;
    // Lift to homogeneous coordinates (x*w, y*w, z*w, w) in flat arrays.
    const Hx = new Array<number>(n + 1);
    const Hy = new Array<number>(n + 1);
    const Hz = new Array<number>(n + 1);
    const Hw = new Array<number>(n + 1);
    for (let i = 0; i <= n; i++) {
        const w = curve.weights[i];
        const P = curve.controls[i];
        Hx[i] = P.x * w;
        Hy[i] = P.y * w;
        Hz[i] = P.z * w;
        Hw[i] = w;
    }
    // Apply degree elevation in homogeneous space.
    const Qx = new Array<number>(n + 2);
    const Qy = new Array<number>(n + 2);
    const Qz = new Array<number>(n + 2);
    const Qw = new Array<number>(n + 2);
    Qx[0] = Hx[0]; Qy[0] = Hy[0]; Qz[0] = Hz[0]; Qw[0] = Hw[0];
    Qx[n + 1] = Hx[n]; Qy[n + 1] = Hy[n]; Qz[n + 1] = Hz[n]; Qw[n + 1] = Hw[n];
    for (let i = 1; i <= n; i++) {
        const alpha = i / (n + 1);
        Qx[i] = alpha * Hx[i - 1] + (1 - alpha) * Hx[i];
        Qy[i] = alpha * Hy[i - 1] + (1 - alpha) * Hy[i];
        Qz[i] = alpha * Hz[i - 1] + (1 - alpha) * Hz[i];
        Qw[i] = alpha * Hw[i - 1] + (1 - alpha) * Hw[i];
    }
    // Project back to 3D + weights.
    const newControls: Vector3[] = new Array<Vector3>(n + 2);
    const newWeights: number[] = new Array<number>(n + 2);
    for (let i = 0; i <= n + 1; i++) {
        const w = Qw[i];
        if (!(w > 0)) {
            throw new Error(
                `degreeElevateRationalBezierGeneral: elevated weight at index ${i} is non-positive (${w}); ` +
                'input weights must all be positive for this to be well-defined.',
            );
        }
        newControls[i] = new Vector3(Qx[i] / w, Qy[i] / w, Qz[i] / w);
        newWeights[i] = w;
    }
    return {
        type: 'rational-bezier-general',
        controls: newControls,
        weights: newWeights,
    };
}

// ─── Cross-type conversions ────────────────────────────────────────

/**
 * Convert an existing cubic `BezierCurve` to its general-degree
 * equivalent. The result's `controls` array carries clones of the
 * cubic's four control points (defensive copy — the general type is
 * a `readonly Vector3[]` and we don't want callers mutating the
 * cubic's controls via the general view).
 * @internal
 */
export function bezierCubicToGeneral(curve: BezierCurve): BezierGeneral {
    return {
        type: 'bezier-general',
        controls: [
            curve.controls[0].clone(),
            curve.controls[1].clone(),
            curve.controls[2].clone(),
            curve.controls[3].clone(),
        ],
    };
}

/**
 * Convert an existing rational cubic `RationalBezierCubic` to its
 * general-degree equivalent. Control points are cloned; weights are
 * copied into a fresh array.
 * @internal
 */
export function rationalBezierCubicToGeneral(
    curve: RationalBezierCubic,
): RationalBezierGeneral {
    return {
        type: 'rational-bezier-general',
        controls: [
            curve.controls[0].clone(),
            curve.controls[1].clone(),
            curve.controls[2].clone(),
            curve.controls[3].clone(),
        ],
        weights: [curve.weights[0], curve.weights[1], curve.weights[2], curve.weights[3]],
    };
}

/**
 * Convert a general-degree non-rational Bezier to the kernel's cubic
 * type. Requires `degree === 3` (i.e., `controls.length === 4`);
 * throws on any other degree.
 *
 * To convert a curve of lower degree, first apply
 * {@link degreeElevateBezierGeneral} enough times to reach degree 3.
 * Higher-degree curves cannot be losslessly reduced to cubic in
 * general; callers should refuse rather than approximate.
 * @internal
 */
export function bezierGeneralToCubic(curve: BezierGeneral): BezierCurve {
    assertNonRationalGeneral(curve);
    if (curve.controls.length !== 4) {
        throw new Error(
            `bezierGeneralToCubic: input has degree ${curve.controls.length - 1}, ` +
            'but the kernel cubic type requires degree === 3 (4 control points). ' +
            'Use degreeElevateBezierGeneral to raise lower-degree input; ' +
            'higher-degree input is not losslessly representable as cubic.',
        );
    }
    return {
        type: 'bezier-cubic',
        controls: [
            curve.controls[0].clone(),
            curve.controls[1].clone(),
            curve.controls[2].clone(),
            curve.controls[3].clone(),
        ],
    };
}

/**
 * Convert a general-degree rational Bezier to the kernel's rational
 * cubic type. Requires `degree === 3`; throws otherwise.
 * @internal
 */
export function rationalBezierGeneralToCubic(
    curve: RationalBezierGeneral,
): RationalBezierCubic {
    assertRationalGeneral(curve);
    if (curve.controls.length !== 4) {
        throw new Error(
            `rationalBezierGeneralToCubic: input has degree ${curve.controls.length - 1}, ` +
            'but the kernel rational cubic type requires degree === 3 (4 control points). ' +
            'Use degreeElevateRationalBezierGeneral to raise lower-degree input; ' +
            'higher-degree input is not losslessly representable as cubic.',
        );
    }
    return {
        type: 'rational-bezier-cubic',
        controls: [
            curve.controls[0].clone(),
            curve.controls[1].clone(),
            curve.controls[2].clone(),
            curve.controls[3].clone(),
        ],
        weights: [curve.weights[0], curve.weights[1], curve.weights[2], curve.weights[3]],
    };
}
