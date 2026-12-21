/**
 * The Lang–Röschel check of a pair of cubic Bezier rails: whether they
 * bound a developable (1, 3) patch. A leaf of the math, apart from the
 * rest of the Bezier module, so a document read can drop a saved claim of
 * developability without loading the editing math.
 */
import { Vector3 } from './linear';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { isBezier, isRationalBezier } from '../half-edge/EdgeCurve';
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import { TOLERANCES } from './KernelTolerances';
import { rulingTwistRatio } from './RulingTwist';
import { LANG_ROSCHEL_LADDER_RATIO } from './tolerances/math';

/**
 * Tolerance for the Lang–Röschel ladder check, expressed as a
 * dimensionless ratio of `|tripleProduct| / (|e_j|·|d_j|·|d_{j+1}|)`.
 * The value (`~1e-6`) is the kernel's choice for double precision;
 * Shelden's thesis gives no tolerance.
 *
 * @see plan 202 §5
 * @internal
 */
export const LANG_ROSCHEL_TOLERANCE = LANG_ROSCHEL_LADDER_RATIO;

/**
 * Minimum allowed ruling magnitude `|d_j|` in world units. Below
 * this the patch degenerates to a curve and the ladder triple
 * product collapses vacuously.
 *
 * Sourced from `TOLERANCES.minRulingMagnitude` (single source of truth
 * per ADR-041); same numeric value (`1e-9`) preserved across the
 * migration.
 * @internal
 */
export const LANG_ROSCHEL_MIN_RULING = TOLERANCES.minRulingMagnitude;

/**
 * Outcome of a Lang–Röschel ladder check.
 *
 * @internal
 */
export interface LangRoschelResult {
    ok: boolean;
    /** When `ok === false`, a short diagnostic explaining which rule failed. */
    reason?: string;
    /** Index of the failing rung when `ok === false` (0, 1, or 2). */
    rungIndex?: number;
    /** Worst-case dimensionless ratio across all rungs (always reported). */
    worstRatio?: number;
    /**
     * `rulingTwistRatio` of the pair, reported once the ladder (and, for
     * rational rails, weight proportionality) passed.
     */
    worstTwistRatio?: number;
    /**
     * When `ok === false` and the violation is weight-related, the
     * worst dimensionless weight-ratio deviation (`|k_j - k_ref| / k_ref`).
     * Always reported when the check ran on rational rails.
     */
    worstWeightDeviation?: number;
}

/**
 * Extract control points and weights from a Bezier-family curve.
 * For non-rational `BezierCurve`, returns `weights = [1, 1, 1, 1]`.
 * For `RationalBezierCubic`, returns the curve's actual weights.
 * Returns `null` for non-Bezier curves (line, arc).
 */
function getCubicBezierControlsAndWeights(curve: EdgeCurve): {
    controls: readonly [Vector3, Vector3, Vector3, Vector3];
    weights: readonly [number, number, number, number];
    isRational: boolean;
} | null {
    if (isBezier(curve)) {
        return {
            controls: curve.controls,
            weights: [1, 1, 1, 1] as const,
            isRational: false,
        };
    }
    if (isRationalBezier(curve)) {
        return {
            controls: curve.controls,
            weights: curve.weights,
            isRational: true,
        };
    }
    return null;
}

/**
 * Test whether a pair of cubic Bezier rails forms a Lang–Röschel
 * developable (1, 3) patch.
 *
 * **Accepts both non-rational and rational cubic Bezier rails**
 * (`BezierCurve` and `RationalBezierCubic`). Mixed pairs (one rail
 * non-rational, one rational) are admitted — non-rational rails are
 * treated as `w ≡ 1`.
 *
 * ## Three conditions
 *
 * **(i) Ladder.** For each rung `j ∈ {0, 1, 2}`, the four control
 * points `(P_{A,j}, P_{A,j+1}, P_{B,j}, P_{B,j+1})` are coplanar. With
 * `e_j = P_{A,j+1} − P_{A,j}` (rail A's j-th edge) and
 * `d_j = P_{B,j} − P_{A,j}` (j-th rung), this reads
 *
 *     e_j · (d_j × d_{j+1}) = 0
 *
 * checked as the dimensionless ratio
 * `|triple| / (|e_j|·|d_j|·|d_{j+1}|) ≤ tolerance`. Geometric and
 * weight-independent. Planarity of the two END quads is necessary (they
 * are the tangent planes along the end rulings). The middle quad is not
 * necessary (a tangent developable of a twisted cubic has a non-planar
 * middle quad); the kernel keeps it as its admission rule, so a pair
 * whose middle quad bends is built as `ruled` (or `tangent-developable`
 * where the chain fit finds one).
 *
 * **(ii) Weight proportionality.** The two rails' weight tuples must be
 * proportional, `w_{B,j} = k · w_{A,j}`. Also an admission rule of the
 * kernel rather than a condition of developability: with it the rational
 * blend reparametrizes to a bilinear blend of the two rational rails.
 *
 * **(iii) No ruling twist.** The ladder alone is NOT sufficient: every
 * control quad can be planar while the rulings twist. Lang & Röschel
 * (1992, eq. 5 and Theorem 1) characterize developable rational (1, n)
 * patches by `det(a, a', b, b') ≡ 0` in homogeneous coordinates, `4n − 3`
 * Bernstein-coefficient conditions of which only the two end-quad
 * planarities are part of the ladder (Shelden 2002, eq. VI.15, is their
 * (1, 2) case). `rulingTwistRatio` (in `RulingTwist.ts`) tests those
 * coefficients. (iii) alone decides developability; with (i) and (ii)
 * the test stays sound and admits no pair the kernel refused before.
 *
 * ## Degeneracy guards
 *
 * - **Zero-length rungs.** Reject when `min_j |d_j| < ε_world`
 *   (`LANG_ROSCHEL_MIN_RULING = 1e-9`).
 * - **Non-positive weights.** Reject (the rational form requires
 *   `w_j > 0`).
 * - **Singular denominator.** The proportionality check skips ratios
 *   where `w_A,j < ε`; if all four are below threshold the rail's
 *   weight tuple is degenerate.
 *
 * ## Pairing convention
 *
 * Rungs are formed by pairing the j-th control of α (railA's curve)
 * with the j-th control of β (railB's curve), using each curve's
 * natural `controls[0..3]` order. This is **independent of half-edge
 * walk direction**. The boundary topology — which half-edge is the
 * "forward" twin — is the caller's responsibility
 * (`makeDevelopableBezierFace` enforces it by constructing the
 * boundary loop so railA walks `u = 0 → 1` and railB walks
 * `u = 1 → 0` per ADR-002's ruled convention). The ladder math is on
 * the curves alone.
 *
 * @returns `{ ok: true, worstRatio, worstWeightDeviation? }` for
 *   valid pairs;
 *   `{ ok: false, reason, rungIndex?, worstRatio, worstWeightDeviation? }`
 *   for invalid.
 *
 * @see ADR-009 §4
 * @see plan 202 §1
 *   (Shelden eqs. VI.13–VI.15, the (1, 2) case)
 * @internal
 */
export function isLangRoschelDevelopable(
    railA: HalfEdge,
    railB: HalfEdge,
    tolerance: number = LANG_ROSCHEL_TOLERANCE,
): LangRoschelResult {
    const aData = getCubicBezierControlsAndWeights(railA.curve);
    if (!aData) {
        return { ok: false, reason: /* internal */ 'railA is not a Bezier edge' };
    }
    const bData = getCubicBezierControlsAndWeights(railB.curve);
    if (!bData) {
        return { ok: false, reason: /* internal */ 'railB is not a Bezier edge' };
    }
    const A = aData.controls;
    const B = bData.controls;
    const wA = aData.weights;
    const wB = bData.weights;
    const anyRational = aData.isRational || bData.isRational;

    // (ii) Weight-proportionality check — only meaningful when at
    // least one rail is rational. For all-non-rational pairs every
    // weight is 1 and the ratio is trivially 1; skip the test.
    let worstWeightDeviation = 0;
    if (anyRational) {
        // Reject non-positive weights (the rational form requires
        // strictly positive weights; zero or negative is degenerate
        // / singular).
        for (let j = 0; j < 4; j++) {
            if (!(wA[j] > 0)) {
                return {
                    ok: false,
                    reason: /* internal */ `railA weight at index ${j} is non-positive (${wA[j]})`,
                };
            }
            if (!(wB[j] > 0)) {
                return {
                    ok: false,
                    reason: /* internal */ `railB weight at index ${j} is non-positive (${wB[j]})`,
                };
            }
        }
        // Constant ratio: k_j = w_{B,j} / w_{A,j} for j = 0..3.
        // Choose the reference at j=0; check all others against it.
        const kRef = wB[0] / wA[0];
        for (let j = 0; j < 4; j++) {
            const kj = wB[j] / wA[j];
            const dev = Math.abs(kj - kRef) / kRef;
            if (dev > worstWeightDeviation) worstWeightDeviation = dev;
            if (dev > tolerance) {
                return {
                    ok: false,
                    reason:
                        /* internal */ `weight-proportionality violation at j=${j}: ` +
                        `k_${j} = ${kj.toExponential(3)} differs from k_0 = ` +
                        `${kRef.toExponential(3)} by ${dev.toExponential(3)} > ` +
                        `tol ${tolerance.toExponential(3)}`,
                    worstWeightDeviation,
                };
            }
        }
    }

    // (i) Ladder condition — control-point coplanarity at every rung.
    // Geometric, weight-independent.
    let worstRatio = 0;
    for (let j = 0; j < 3; j++) {
        const e = new Vector3().subVectors(A[j + 1], A[j]);
        const dj = new Vector3().subVectors(B[j], A[j]);
        const djp1 = new Vector3().subVectors(B[j + 1], A[j + 1]);

        const dMag = dj.length();
        const dp1Mag = djp1.length();
        if (dMag < LANG_ROSCHEL_MIN_RULING) {
            return {
                ok: false,
                reason: /* internal */ `rung ${j} ruling is degenerate (length ${dMag.toExponential(3)})`,
                rungIndex: j,
                worstRatio,
                worstWeightDeviation: anyRational ? worstWeightDeviation : undefined,
            };
        }
        if (dp1Mag < LANG_ROSCHEL_MIN_RULING) {
            return {
                ok: false,
                reason: /* internal */ `rung ${j + 1} ruling is degenerate (length ${dp1Mag.toExponential(3)})`,
                rungIndex: j + 1,
                worstRatio,
                worstWeightDeviation: anyRational ? worstWeightDeviation : undefined,
            };
        }

        // Triple product: e · (dj × djp1).
        const cross = new Vector3().crossVectors(dj, djp1);
        const triple = e.dot(cross);
        const eMag = e.length();
        // Dimensionless ratio. Guard against zero rail-edge length —
        // that's a separate degeneracy (collapsed rail) not a
        // Lang–Röschel violation, so accept it conditionally rather
        // than dividing by zero.
        const denom = eMag * dMag * dp1Mag;
        const ratio = denom < LANG_ROSCHEL_MIN_RULING ? 0 : Math.abs(triple) / denom;
        if (ratio > worstRatio) worstRatio = ratio;
        if (ratio > tolerance) {
            return {
                ok: false,
                reason: /* internal */ `rung ${j} ladder violation: ratio ${ratio.toExponential(3)} > tol ${tolerance.toExponential(3)}`,
                rungIndex: j,
                worstRatio,
                worstWeightDeviation: anyRational ? worstWeightDeviation : undefined,
            };
        }
    }

    // (iii) No ruling twist — the condition (i) and (ii) do not imply.
    const twist = rulingTwistRatio(A, B, wA, wB);
    if (!(twist <= tolerance)) {
        return {
            ok: false,
            reason: /* internal */ `rulings twist: twist ratio ${twist.toExponential(3)} > tol ${tolerance.toExponential(3)}`,
            worstRatio,
            worstTwistRatio: twist,
            worstWeightDeviation: anyRational ? worstWeightDeviation : undefined,
        };
    }

    return {
        ok: true,
        worstRatio,
        worstTwistRatio: twist,
        worstWeightDeviation: anyRational ? worstWeightDeviation : undefined,
    };
}
