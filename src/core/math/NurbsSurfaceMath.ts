/**
 * ADR-009 F5a Phase 3d — NURBS surface → rational bicubic Bezier
 * patch decomposition (math substrate).
 *
 * Companion to `NurbsMath.ts` (which handles 1D NURBS curve →
 * rational Bezier piece decomposition). This module is the **2D
 * parameter domain** analog: it converts a bicubic NURBS surface
 * into a 2D grid of rational bicubic Bezier patches by **tensor-product
 * knot insertion**.
 *
 * The math is the textbook generalization of Piegl & Tiller §5.6
 * from curves to surfaces. Every NURBS surface is, equivalently, a
 * rectangular array of rational Bezier patches glued at the knot
 * lines of each parameter direction. Inflating each internal knot to
 * multiplicity `p` in both directions partitions the (extended)
 * control net into 4×4 blocks, each of which IS the control net of
 * one rational bicubic Bezier patch.
 *
 * **Phase 3d-math scope.** This is the *math* substrate — no kernel
 * admission. The `FaceSurface` union does not gain a `rational-bezier-
 * bicubic` variant in this slice; that's a separate kernel slice
 * (Phase 3d-kernel) similar in scope to ADR-009 F2's `developable-
 * bezier` face admission. The IFC / STEP NURBS-surface parser is
 * Phase 3b/c-surface — once kernel admission lands, this module is
 * the parsing target.
 *
 * **Bicubic** (`p_u = p_v = 3`) for the F5a family's
 * `decomposeNurbsSurfaceToRationalBezierPatches`; ADR-127 adds
 * {@link decomposeNurbsSurfaceToBezierPatches} at any degree from 1 to
 * {@link MAX_NURBS_DEGREE} in each direction, which the bicubic one
 * calls.
 *
 * **Clamped knot vectors only.** Both `knotsU` and `knotsV` must have
 * multiplicity `p + 1` at both ends. Periodic / unclamped surfaces
 * would need a pre-conversion to clamped form.
 *
 * **Reference.** Piegl & Tiller, *The NURBS Book*, §5.6 (curve
 * decomposition) generalized to the tensor-product surface case.
 * The same `insertKnotHomogeneous`-style update applied along each
 * `v`-column for u-knots, then each `u`-column for v-knots.
 */

import { Vector3 } from './linear';
import type { Vec3Out } from './Vec3Like';
import type { RationalBezierBicubicPatch } from './RationalBezierSurfaceMath';
import { decomposeSurface, toHomogeneous } from './nurbs/NurbsCore';

// ─── Type ───────────────────────────────────────────────────────────

/**
 * A bicubic NURBS surface in 3D — degree 3 in both parameter
 * directions, rational (per-control-point positive weights), with
 * clamped non-uniform knot vectors in both `u` and `v`.
 *
 * **Storage.** `controls` and `weights` are flat row-major arrays of
 * length `uCount * vCount`:
 *
 *     controls[i * vCount + j] = P_{i, j}
 *     weights[i * vCount + j]  = w_{i, j}
 *
 * with `i ∈ [0, uCount)` indexing the u-direction and `j ∈ [0, vCount)`
 * indexing the v-direction. Matches the curve-side `NurbsCurveCubic`
 * (1D analog) and `RationalBezierBicubicPatch` (single-patch
 * analog).
 *
 * **Invariants** (validated by `decomposeNurbsSurfaceToRationalBezierPatches`):
 *
 * - `degreeU === 3 && degreeV === 3`. Bicubic-only for Phase 3d.
 * - `uCount >= 4 && vCount >= 4` (need at least `p + 1` controls per
 *   direction for a non-degenerate cubic).
 * - `controls.length === uCount * vCount`.
 * - `weights.length === uCount * vCount`; each weight is a positive
 *   finite number.
 * - `knotsU.length === uCount + degreeU + 1` (so `n_u + p + 2`).
 * - `knotsV.length === vCount + degreeV + 1`.
 * - `knotsU` and `knotsV` are non-decreasing and clamped at both ends.
 *
 * **Evaluation** (not implemented here — provided in the test file
 * as the reference Cox-de Boor 2D tensor-product):
 *
 *     S(u, v) = (Σ_i Σ_j N_{i,p}(u) N_{j,p}(v) w_{i,j} P_{i,j})
 *             / (Σ_i Σ_j N_{i,p}(u) N_{j,p}(v) w_{i,j})
 *
 * where `N_{k,p}` is the B-spline basis of degree p.
 *
 * @since 2026-Q2
 * @stability experimental
 * @experimental — stable-by target: 2027-Q1
 */
export interface NurbsSurfaceBicubic {
    /** The degree in u: always 3. */
    readonly degreeU: 3;
    /** The degree in v: always 3. */
    readonly degreeV: 3;
    /**
     * `uCount × vCount` control net, row-major:
     * `controls[i * vCount + j] = P_{i,j}`.
     */
    readonly controls: readonly Vec3Out[];
    /**
     * `uCount × vCount` weight net, row-major. Each weight must be
     * a positive finite number.
     */
    readonly weights: readonly number[];
    /** Number of control points in the u-direction (= n_u + 1). */
    readonly uCount: number;
    /** Number of control points in the v-direction (= n_v + 1). */
    readonly vCount: number;
    /** Clamped knot vector in u (length `uCount + degreeU + 1`). */
    readonly knotsU: readonly number[];
    /** Clamped knot vector in v (length `countV + degreeV + 1`). */
    readonly knotsV: readonly number[];
}

/**
 * ADR-127 — a NURBS surface of any degree (1 to {@link MAX_NURBS_DEGREE})
 * in each direction: the same storage and invariants as
 * {@link NurbsSurfaceBicubic}, with the degrees as numbers. A
 * `NurbsSurfaceBicubic` is one.
 * @internal
 */
export interface NurbsSurface {
    /** The degree in u, from 1 to 11. */
    readonly degreeU: number;
    /** The degree in v, from 1 to 11. */
    readonly degreeV: number;
    /** The `countU × countV` control net, row-major: `controls[i * countV + j]` is P(i, j). */
    readonly controls: readonly Vector3[];
    /** One positive weight for each control point, in the same order. */
    readonly weights: readonly number[];
    /** Number of control points in the u-direction. */
    readonly uCount: number;
    /** Number of control points in the v-direction. */
    readonly vCount: number;
    /** The clamped knot vector in u, of length `uCount + degreeU + 1`. */
    readonly knotsU: readonly number[];
    /** The clamped knot vector in v, of length `countV + degreeV + 1`. */
    readonly knotsV: readonly number[];
}

/** The highest degree a {@link NurbsSurface} may have (Rhino's limit).
 * @internal */
export const MAX_NURBS_DEGREE = 11;

/**
 * ADR-127 — one rational Bézier patch of degree `(degreeU, degreeV)`:
 * `(degreeU + 1) × (degreeV + 1)` controls, row-major
 * (`controls[i * (degreeV + 1) + j]`, `i` along u).
 * @internal
 */
export interface RationalBezierPatchGeneral {
    /** The degree in u. */
    readonly degreeU: number;
    /** The degree in v. */
    readonly degreeV: number;
    /** The `(degreeU + 1) × (degreeV + 1)` control points, row-major along u. */
    readonly controls: readonly Vector3[];
    /** One positive weight for each control point, in the same order. */
    readonly weights: readonly number[];
}

// ─── Decomposition ──────────────────────────────────────────────────

/**
 * Decompose a bicubic NURBS surface into a 2D grid of rational
 * bicubic Bezier patches via tensor-product knot insertion
 * (Piegl & Tiller §5.6, tensor form).
 *
 * Algorithm:
 *
 *   1. Validate degrees, sizes, knot lengths, clamping, monotonicity,
 *      positive weights.
 *   2. Lift the entire control net to homogeneous 4D coords:
 *      `H_{i,j} = (w_{i,j} P_{i,j}, w_{i,j})`.
 *   3. **U-pass.** For each distinct internal u-knot value, insert it
 *      `(p - s)` more times into `knotsU`. Each insertion is the
 *      standard 1D update applied to every v-column in parallel —
 *      the α coefficients depend only on `knotsU`, so columns share
 *      the same convex combinations. After this pass, every internal
 *      u-knot has multiplicity `p_u = 3` and the net's u-extent grew
 *      accordingly.
 *   4. **V-pass.** Same thing in v-direction: for each distinct
 *      internal v-knot, insert `(p - s)` times applied to every
 *      u-row in parallel.
 *   5. Extract patches. After both passes the net partitions into
 *      `numPiecesU × numPiecesV` blocks of 4×4 controls each. Project
 *      each block back to 3D to form a `RationalBezierBicubicPatch`.
 *
 * @param nurbs - The input bicubic NURBS surface.
 * @returns A 2D array `pieces[i][j]` of rational bicubic Bezier
 *          patches, with `i` indexing the u-direction Bezier strip
 *          and `j` indexing the v-direction within that strip.
 *          Adjacent patches share an edge: the v-direction control
 *          row at the seam of `pieces[i][j]` and `pieces[i + 1][j]`
 *          carry the same four 3D points (and vice versa for u-seams).
 * @throws If the input violates any invariant.
 *
 * @since 2026-Q2
 * @stability experimental
 * @experimental — stable-by target: 2027-Q1
 */
export function decomposeNurbsSurfaceToRationalBezierPatches(
    nurbs: NurbsSurfaceBicubic,
): RationalBezierBicubicPatch[][] {
    for (const [name, d] of [['degreeU', nurbs.degreeU], ['degreeV', nurbs.degreeV]] as const) {
        if (d !== 3) {
            throw new Error(
                `decomposeNurbsSurfaceToRationalBezierPatches: ${name} must be 3 (got ${d}); ` +
                'another degree decomposes through decomposeNurbsSurfaceToBezierPatches.',
            );
        }
    }
    return decomposeNurbsSurfaceToBezierPatches(nurbs).map((row) => row.map((b) => ({
        type: 'rational-bezier-bicubic' as const, controls: b.controls, weights: b.weights,
    })));
}

/**
 * ADR-127 — the decomposition at the surface's own degrees: every
 * internal knot inserted to multiplicity `p` in u and `q` in v, and
 * the net cut into `(p + 1) × (q + 1)` blocks, each one rational Bézier
 * patch. Exact (knot insertion only).
 * @internal
 */
export function decomposeNurbsSurfaceToBezierPatches(
    nurbs: NurbsSurface,
): RationalBezierPatchGeneral[][] {
    validateNurbsSurface(nurbs);
    const p = nurbs.degreeU, q = nurbs.degreeV;
    // The NURBS core's decomposition (A5.6, plan N1): the same
    // controls bit for bit as inserting every internal knot one at a time
    // into the whole net, which rebuilt the net for every insertion.
    const xyz = new Float64Array(3 * nurbs.controls.length);
    nurbs.controls.forEach((c, i) => { xyz[3 * i] = c.x; xyz[3 * i + 1] = c.y; xyz[3 * i + 2] = c.z; });
    const { patches } = decomposeSurface({
        degreeU: p, degreeV: q, countU: nurbs.uCount, countV: nurbs.vCount,
        knotsU: nurbs.knotsU, knotsV: nurbs.knotsV, hom: toHomogeneous(xyz, nurbs.weights),
    });
    return patches.map((strip) => strip.map((H) => {
        const controls: Vector3[] = [];
        const weights: number[] = [];
        for (let k = 0; k < H.length; k += 4) {
            const w = H[k + 3];
            // Project back to 3D: P = (x/w, y/w, z/w).
            controls.push(new Vector3(H[k] / w, H[k + 1] / w, H[k + 2] / w));
            weights.push(w);
        }
        return { degreeU: p, degreeV: q, controls, weights };
    }));
}

// ─── Validation ─────────────────────────────────────────────────────

/**
 * Validate a `NurbsSurfaceBicubic` against this module's expected
 * invariants. Throws with a descriptive message on the first
 * violation.
 */
function validateNurbsSurface(nurbs: NurbsSurface): void {
    const p = nurbs.degreeU, q = nurbs.degreeV;
    for (const [name, d] of [['degreeU', p], ['degreeV', q]] as const) {
        if (!Number.isInteger(d) || d < 1 || d > MAX_NURBS_DEGREE) {
            throw new Error(
                `decomposeNurbsSurfaceToBezierPatches: ${name} must be an integer ` +
                `from 1 to ${MAX_NURBS_DEGREE} (got ${d}).`,
            );
        }
    }
    if (nurbs.uCount < p + 1) {
        throw new Error(
            `decomposeNurbsSurfaceToRationalBezierPatches: uCount must be at ` +
            `least ${p + 1} for degree ${p} (got ${nurbs.uCount}).`,
        );
    }
    if (nurbs.vCount < q + 1) {
        throw new Error(
            `decomposeNurbsSurfaceToRationalBezierPatches: vCount must be at ` +
            `least ${q + 1} for degree ${q} (got ${nurbs.vCount}).`,
        );
    }
    const expectedSize = nurbs.uCount * nurbs.vCount;
    if (nurbs.controls.length !== expectedSize) {
        throw new Error(
            `decomposeNurbsSurfaceToRationalBezierPatches: controls length ` +
            `(${nurbs.controls.length}) must equal uCount * vCount = ${expectedSize}.`,
        );
    }
    if (nurbs.weights.length !== expectedSize) {
        throw new Error(
            `decomposeNurbsSurfaceToRationalBezierPatches: weights length ` +
            `(${nurbs.weights.length}) must equal uCount * vCount = ${expectedSize}.`,
        );
    }
    for (let i = 0; i < expectedSize; i++) {
        const w = nurbs.weights[i];
        if (!Number.isFinite(w) || w <= 0) {
            throw new Error(
                `decomposeNurbsSurfaceToRationalBezierPatches: weights[${i}] = ${w} ` +
                'is not a positive finite number.',
            );
        }
    }
    validateKnotVector(nurbs.knotsU, nurbs.uCount, p, 'knotsU');
    validateKnotVector(nurbs.knotsV, nurbs.vCount, q, 'knotsV');
}

/**
 * Validate one knot vector: length matches, non-decreasing, clamped
 * at both ends, non-degenerate parameter range.
 */
function validateKnotVector(
    knots: readonly number[],
    count: number,
    p: number,
    name: 'knotsU' | 'knotsV',
): void {
    const expectedLen = count + p + 1;
    if (knots.length !== expectedLen) {
        throw new Error(
            `decomposeNurbsSurfaceToRationalBezierPatches: ${name} length must be ` +
            `count + degree + 1 = ${expectedLen} (got ${knots.length}).`,
        );
    }
    for (let i = 1; i < knots.length; i++) {
        if (knots[i] < knots[i - 1]) {
            throw new Error(
                `decomposeNurbsSurfaceToRationalBezierPatches: ${name}[${i}] = ` +
                `${knots[i]} < ${name}[${i - 1}] = ${knots[i - 1]}. Knot vector ` +
                'must be non-decreasing.',
            );
        }
    }
    const k0 = knots[0];
    for (let i = 1; i <= p; i++) {
        if (knots[i] !== k0) {
            throw new Error(
                `decomposeNurbsSurfaceToRationalBezierPatches: ${name} is not ` +
                `clamped at the start — ${name}[0..${p}] must all equal (got ` +
                `${name}[${i}]=${knots[i]} vs ${name}[0]=${k0}). Periodic / ` +
                'unclamped NURBS are not supported.',
            );
        }
    }
    const kEnd = knots[knots.length - 1];
    for (let i = knots.length - p - 1; i < knots.length - 1; i++) {
        if (knots[i] !== kEnd) {
            throw new Error(
                `decomposeNurbsSurfaceToRationalBezierPatches: ${name} is not ` +
                `clamped at the end — last ${p + 1} entries must all equal (got ` +
                `${name}[${i}]=${knots[i]} vs ${name}[end]=${kEnd}). Periodic / ` +
                'unclamped NURBS are not supported.',
            );
        }
    }
    if (k0 === kEnd) {
        throw new Error(
            `decomposeNurbsSurfaceToRationalBezierPatches: ${name} has degenerate ` +
            `parameter range — start ${k0} equals end ${kEnd}.`,
        );
    }
}
