/**
 * ADR-009 F5a Phase 3a — NURBS decomposition to piecewise rational Bezier.
 *
 * NURBS curves (Non-Uniform Rational B-Splines) are the lingua franca
 * of industrial CAD exchange — STEP, IFC, IGES, and the native formats
 * of Rhino / SolidWorks / CATIA all carry NURBS curves and surfaces.
 * To import them faithfully into the host, we need to convert each
 * NURBS curve into one or more pieces the kernel can carry on edges.
 *
 * The kernel's edge-curve types post-Phase 2a are `LineCurve`,
 * `ArcCurve`, `BezierCurve`, and `RationalBezierCubic`. The math
 * connection is well-known: **every NURBS curve is, equivalently, a
 * sequence of rational Bezier pieces** glued at knot boundaries —
 * Piegl & Tiller, *The NURBS Book* §5.6, "Decomposition of a B-spline
 * curve into Bezier segments." The algorithm: insert each internal
 * knot until its multiplicity equals the degree, then the inflated
 * control polygon partitions into consecutive (p+1)-blocks, each of
 * which IS the control polygon of one Bezier piece.
 *
 * **Phase 3a scope:** the math primitive. Locked to **degree 3**
 * (cubic NURBS) for parity with the rest of the F5a family. Higher
 * degrees would require degree elevation (or kernel admission of
 * higher-degree Bezier per ADR-009 F5b, which is explicitly
 * deferred). Most architectural NURBS (Rhino default, IFC
 * `IfcBSplineCurveWithKnots` design profile) IS cubic, so the
 * limitation is rarely binding for the import use case that drives
 * this work.
 *
 * **What this change explicitly does NOT do (deferred F5a Phase 3b+):**
 *
 * - **IFC parser.** Reading `.ifc` files end-to-end requires a STEP-
 *   based parser (likely via the `web-ifc` library). Phase 3b.
 * - **STEP parser.** Same for native STEP `.step` / `.stp` files.
 *   Phase 3c.
 * - **Surface NURBS.** This module handles 1D curves. NURBS surfaces
 *   (2D parameter domain, doubly-knotted control net) decompose
 *   analogously but produce rational Bezier patches that the kernel
 *   doesn't yet have a face-surface variant for. Phase 3d.
 * - **Higher-degree input.** Cubic only. Quadratic NURBS would degree-
 *   elevate cleanly via `degreeElevateQuadraticToCubic` from
 *   `RationalBezierMath.ts`; higher degrees are F5b territory.
 * - **Unclamped / periodic knots.** Only clamped knot vectors are
 *   accepted (multiplicity p+1 at both ends). This is the standard
 *   for architectural curves; periodic NURBS would need a
 *   pre-conversion to clamped form.
 */

import { Vector3 } from './linear';
import type { RationalBezierCubic } from '../half-edge/EdgeCurve';
import { decomposeCurve, toHomogeneous } from './nurbs/NurbsCore';

/**
 * A cubic NURBS curve in 3D — degree 3, rational (per-control-point
 * positive weights), with a clamped non-uniform knot vector.
 *
 * **Invariants** (validated by `decomposeNurbsToRationalBeziers`):
 *
 * - `degree === 3`. The kernel's Bezier admission is cubic-only per
 *   ADR-009 D2; higher-degree NURBS would require degree elevation
 *   to cubic (lossless if dropping degree; lossy if elevating).
 * - `controls.length === n + 1` for some `n ≥ 3`.
 * - `weights.length === controls.length`; each `weight > 0`.
 * - `knots.length === n + p + 2` (i.e., `m + 1` where `m = n + p + 1`).
 * - **Clamped**: first p+1 knots are equal (start clamp), last p+1
 *   knots are equal (end clamp). Standard for design curves.
 * - `knots` is non-decreasing.
 *
 * Evaluation `C(u) = (Σ N_{i,p}(u)·w_i·P_i) / (Σ N_{i,p}(u)·w_i)`
 * where `N_{i,p}` is the B-spline basis of degree p — equivalent
 * after decomposition to evaluating the appropriate rational Bezier
 * piece via `pointOnRationalBezier`.
 * @internal
 */
export interface NurbsCurveCubic {
    /** Curve degree — locked to 3 for Phase 3a. */
    readonly degree: 3;
    /** Control points `P_0..P_n`. */
    readonly controls: readonly Vector3[];
    /** Per-control-point positive weights. */
    readonly weights: readonly number[];
    /** Clamped non-decreasing knot vector of length `n + degree + 2`. */
    readonly knots: readonly number[];
}

/**
 * Decompose a cubic NURBS curve into a sequence of rational Bezier
 * pieces, one per non-empty knot span between consecutive distinct
 * internal knot values (or the curve's full parameter range when
 * there are no internal knots).
 *
 * Algorithm (Piegl & Tiller §5.6):
 *
 * 1. **Lift to homogeneous coordinates.** Each `(P_i, w_i)` becomes
 *    a 4D point `H_i = (w_i·P_i, w_i)`. The rest of the algorithm
 *    runs on the homogeneous control polygon — knot insertion in
 *    homogeneous coords gives correct rational results when projected
 *    back to 3D.
 *
 * 2. **Inflate internal knots.** For each distinct internal knot
 *    value `u` (i.e., values strictly between `knots[p]` and
 *    `knots[n+1]`), compute its current multiplicity in the knot
 *    vector and insert it `(p - multiplicity)` more times via the
 *    standard B-spline knot insertion algorithm.
 *
 * 3. **Extract Bezier pieces.** After inflation, every internal knot
 *    has multiplicity `p`. The control polygon then partitions into
 *    consecutive `(p+1)`-blocks (with the last control of each block
 *    shared with the first of the next). Each block IS the rational
 *    Bezier control polygon for one piece.
 *
 * @param nurbs - The input NURBS curve.
 * @returns An array of rational Bezier pieces. The pieces share end-
 *          point coordinates: `pieces[i].controls[3] ===` (positions
 *          coincide with) `pieces[i+1].controls[0]`.
 * @throws If the input violates any invariant (wrong degree, weight
 *         signs, knot ordering, clamping).
 * @internal
 */
export function decomposeNurbsToRationalBeziers(
    nurbs: NurbsCurveCubic,
): RationalBezierCubic[] {
    validateNurbs(nurbs);
    // Homogeneous `(w·P, w)` and the core's Bézier extraction (A5.6), which
    // makes the controls repeated single insertions made, bit for bit.
    const { pieces } = decomposeCurve({
        degree: 3,
        knots: nurbs.knots,
        hom: toHomogeneous(nurbs.controls.flatMap((c) => [c.x, c.y, c.z]), nurbs.weights),
        dim: 4,
    });
    return pieces.map((h) => {
        const at = (i: number) => new Vector3(h[4 * i] / h[4 * i + 3], h[4 * i + 1] / h[4 * i + 3], h[4 * i + 2] / h[4 * i + 3]);
        return {
            type: 'rational-bezier-cubic',
            controls: [at(0), at(1), at(2), at(3)],
            weights: [h[3], h[7], h[11], h[15]],
        };
    });
}

/**
 * Validate a `NurbsCurveCubic` against this module's expected
 * invariants. Throws with a descriptive message on the first
 * violation.
 */
function validateNurbs(nurbs: NurbsCurveCubic): void {
    if (nurbs.degree !== 3) {
        throw new Error(
            `decomposeNurbsToRationalBeziers: degree must be 3 ` +
            `(got ${nurbs.degree}). Only cubic curves are supported.`,
        );
    }
    const p = 3;
    const nPlus1 = nurbs.controls.length;
    if (nPlus1 < p + 1) {
        throw new Error(
            `decomposeNurbsToRationalBeziers: need at least ${p + 1} control ` +
            `points for degree ${p} (got ${nPlus1}).`,
        );
    }
    if (nurbs.weights.length !== nPlus1) {
        throw new Error(
            `decomposeNurbsToRationalBeziers: weights array length ` +
            `(${nurbs.weights.length}) must match controls (${nPlus1}).`,
        );
    }
    for (let i = 0; i < nPlus1; i++) {
        const w = nurbs.weights[i];
        if (!Number.isFinite(w) || w <= 0) {
            throw new Error(
                `decomposeNurbsToRationalBeziers: weights[${i}] = ${w} ` +
                'is not a positive finite number.',
            );
        }
    }
    const expectedKnotLen = nPlus1 + p + 1;
    if (nurbs.knots.length !== expectedKnotLen) {
        throw new Error(
            `decomposeNurbsToRationalBeziers: knot vector length must be ` +
            `n+p+2 = ${expectedKnotLen} (got ${nurbs.knots.length}).`,
        );
    }
    for (let i = 1; i < nurbs.knots.length; i++) {
        if (nurbs.knots[i] < nurbs.knots[i - 1]) {
            throw new Error(
                `decomposeNurbsToRationalBeziers: knots[${i}] = ${nurbs.knots[i]} ` +
                `< knots[${i - 1}] = ${nurbs.knots[i - 1]}. ` +
                'Knot vector must be non-decreasing.',
            );
        }
    }
    // Clamped check: first p+1 equal, last p+1 equal.
    const k0 = nurbs.knots[0];
    for (let i = 1; i <= p; i++) {
        if (nurbs.knots[i] !== k0) {
            throw new Error(
                `decomposeNurbsToRationalBeziers: knot vector is not clamped at ` +
                `the start — knots[0..${p}] must all equal (got ` +
                `knots[${i}]=${nurbs.knots[i]} vs knots[0]=${k0}). ` +
                'Periodic / unclamped NURBS are not yet supported.',
            );
        }
    }
    const kEnd = nurbs.knots[nurbs.knots.length - 1];
    for (let i = nurbs.knots.length - p - 1; i < nurbs.knots.length - 1; i++) {
        if (nurbs.knots[i] !== kEnd) {
            throw new Error(
                `decomposeNurbsToRationalBeziers: knot vector is not clamped at ` +
                `the end — last ${p + 1} knots must all equal (got ` +
                `knots[${i}]=${nurbs.knots[i]} vs knots[end]=${kEnd}). ` +
                'Periodic / unclamped NURBS are not yet supported.',
            );
        }
    }
    if (k0 === kEnd) {
        throw new Error(
            `decomposeNurbsToRationalBeziers: degenerate parameter range — ` +
            `knot start ${k0} equals knot end ${kEnd}.`,
        );
    }
}
