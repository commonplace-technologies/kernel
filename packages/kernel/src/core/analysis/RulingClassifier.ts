/**
 * Derive the ruling classification from face geometry.
 *
 * Instead of storing construction provenance on the surface descriptor,
 * we inspect the rail geometry to classify the ruling family:
 *
 * - `'parallel'`:   B(u) - A(u) is a constant vector (cylindrical).
 * - `'converging'`: rulings converge to a common apex — constant span
 *   ratio AND rulings, when extended, meet at a common point (conical).
 * - `'general'`:    anything else (loft, twisted, etc.).
 *
 * The
 * classification is now a pure function of the geometry, so
 * geometrically identical quads always receive the same label regardless
 * of how they were constructed.
 */
import { Vector3 } from '../math/linear';
import { hasRails } from '../half-edge/FaceSurface';
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { sampleHalfEdgeUniform, sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { coordinateFloor, magnitudeFor, scaleFor } from '../math/ScaleRelativeTolerance';
import { RULING_CLASSIFY_TOL } from '../math/tolerances/other';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { RULED_SCALE_RATIO_TOLERANCE } from '../math/tolerances/halfEdge';
import { hypot3 } from '../math/hypot';

/**
 * Tolerance for the DIMENSIONLESS ruling classification comparisons (the
 * span-ratio drift, `× 10`, and how far the ratio is from 1).
 * 1e-6 is tight enough to catch real differences while absorbing
 * double-precision jitter from trigonometric arc evaluation.
 */
const CLASSIFY_TOL = RULING_CLASSIFY_TOL;

/**
 * The LENGTH comparisons (offset drift, a degenerate span, and the apex
 * agreement, `× 1000`) are the same 1e-6 as a fraction of the rails' own
 * extent (ADR-083 D1/D2, operand-first): unchanged at unit extent, where
 * the absolute band was calibrated. At 2 mm the absolute apex band was
 * half the model; at 100 m apex noise on a near-cylinder exceeded it.
 */
const CLASSIFY_LENGTH_REL = CLASSIFY_TOL;

/**
 * The length band the ruled-face invariants are judged in:
 * {@link CLASSIFY_LENGTH_REL} × the AABB diagonal of the rail samples, or
 * the unit-extent value when the rails have no extent, and never under
 * what coordinates of the samples' size resolve (`coordinateFloor`): a
 * wall 1e-9 across at x = 62 has a band of 1e-15, while one ulp there is
 * 7e-15, so its offsets drifted past the band by rounding alone (fuzz hunt
 * bucket df5e64190a). Validator rule 7c reads it, so the classifier and
 * the rule agree at every scale.
 * @internal
 */
export function rulingLengthTolerance(samples: Iterable<Vector3>): number {
    const points = [...samples];
    const scale = scaleFor(points);
    return Math.max(
        CLASSIFY_LENGTH_REL * (scale > 0 && Number.isFinite(scale) ? scale : 1),
        coordinateFloor(magnitudeFor(points)),
    );
}

/**
 * The rail parameters validator rule 7c checks the ruled invariants at:
 * the classifier's uniform grid's anchors {0, 1/2, 1} and the midpoints of
 * its quarter intervals. Spans between them are 1/8 and 1/4 of the rail,
 * so a span ratio that is constant on a uniform grid only because each
 * rail is evenly parameterized (an arc's equal-angle chords against a
 * line's equal steps) is not constant here.
 * @internal
 */
export const RULE7C_PARAMS: readonly number[] = [0, 1 / 8, 3 / 8, 1 / 2, 5 / 8, 7 / 8, 1];

/** @internal */
export type RulingKind = 'parallel' | 'converging' | 'general';

/**
 * Classify the ruling family of a ruled face by sampling its rail
 * geometry. Returns `null` if the face is not a ruled surface.
 *
 * @param face - A face whose surface may be ruled.
 * @param sampleCount - Number of uniform samples along each rail (default 5).
 * @internal
 */
export function classifyRuling(face: Face, sampleCount: number = 5): RulingKind | null {
    if (!hasRails(face.surface)) return null;

    const { railA, railB } = face.surface;
    const N = sampleCount;

    let aSamples, bSamples;
    try {
        aSamples = sampleHalfEdgeUniform(railA, N);
        bSamples = sampleHalfEdgeUniform(railB, N).slice().reverse();
    } catch {
        return 'general'; // If sampling fails, fall back to general.
    }

    if (aSamples.length !== N || bSamples.length !== N) return 'general';
    const lengthTol = rulingLengthTolerance([...aSamples, ...bSamples]);

    // Check parallel: B(u) - A(u) must be a constant offset vector.
    const dx0 = bSamples[0].x - aSamples[0].x;
    const dy0 = bSamples[0].y - aSamples[0].y;
    const dz0 = bSamples[0].z - aSamples[0].z;
    let isParallel = true;
    for (let i = 1; i < N; i++) {
        const dxi = bSamples[i].x - aSamples[i].x;
        const dyi = bSamples[i].y - aSamples[i].y;
        const dzi = bSamples[i].z - aSamples[i].z;
        const err = hypot3(dxi - dx0, dyi - dy0, dzi - dz0);
        if (err > lengthTol) {
            isParallel = false;
            break;
        }
    }
    if (isParallel) return 'parallel';

    // Check converging: two conditions must hold:
    // 1. |B span| / |A span| is a constant ratio (rails are "similar").
    // 2. Rulings, when extended, converge to a common apex point.
    //    This distinguishes a true cone from a twisted surface that
    //    happens to have constant span ratios (e.g., two same-radius
    //    arcs with skew normals).
    let referenceScale: number | null = null;
    let referenceRounding = 0;
    let isConverging = true;
    // Rail B shorter than the length tolerance at every span is a point
    // (a fan onto the apex: a faceted revolve's facet whose profile edge
    // ends on the axis). Its scale is 0 up to rounding, which rule 7c
    // refuses for a cone, so it is a general ruled face wherever it sits:
    // at the origin the rounding is exactly 0, elsewhere it is not
    // (verb fuzz 2026-11-27, a circle touching an axis off the origin).
    let railBHasLength = false;
    for (let i = 0; i < N - 1; i++) {
        const aSpan = aSamples[i].distanceTo(aSamples[i + 1]);
        const bSpan = bSamples[i].distanceTo(bSamples[i + 1]);
        if (bSpan >= lengthTol) railBHasLength = true;
        if (aSpan < lengthTol) continue; // rail A locally degenerate
        const scale = bSpan / aSpan;
        const rounding = spanRatioRounding(scale, aSpan, bSpan, lengthTol);
        if (referenceScale === null) {
            referenceScale = scale;
            referenceRounding = rounding;
        } else if (!spanRatiosAgree(scale, rounding, referenceScale, referenceRounding)) {
            isConverging = false;
            break;
        }
    }

    // The span ratio must also be constant on rule 7c's grid, with the
    // same tolerance: a uniform grid cannot tell an arc of a few degrees
    // from a line (equal chords against equal steps), and the rule, which
    // can, would then reject a face that is only a general ruled face
    // (found by the tool fuzzer: an arc rail against a line rail, scale ~35,
    // off by 3e-5 between a 1/8 and a 1/4 span).
    if (isConverging && referenceScale !== null
        && !spanRatioConstantAt(railA, railB, RULE7C_PARAMS, referenceScale, referenceRounding, lengthTol)) {
        isConverging = false;
    }

    if (isConverging && railBHasLength && referenceScale !== null && referenceScale > 0
        && Math.abs(referenceScale - 1) > CLASSIFY_TOL) {
        // Scale != 1 (not parallel — already ruled out above).
        // Verify apex convergence: extend each ruling ray from A(u)
        // through B(u) and check they all meet at approximately the
        // same point. For a true cone, all rulings converge to a
        // common apex.
        //
        // Use the first ruling to estimate the apex, then verify the
        // rest are consistent.
        const apex = estimateApex(aSamples[0], bSamples[0], referenceScale);
        if (apex) {
            let allConverge = true;
            for (let i = 1; i < N; i++) {
                const apexI = estimateApex(aSamples[i], bSamples[i], referenceScale);
                if (!apexI || apex.distanceTo(apexI) > lengthTol * 1000) {
                    allConverge = false;
                    break;
                }
            }
            if (allConverge) return 'converging';
        }
    }

    return 'general';
}

/**
 * Is |B span| / |A span| within the converging tolerance of `scale` for
 * every adjacent pair of `params` (railB read at `1 − u`, as rule 7c does)?
 */
function spanRatioConstantAt(
    railA: HalfEdge,
    railB: HalfEdge,
    params: readonly number[],
    scale: number,
    scaleRounding: number,
    lengthTol: number,
): boolean {
    let a, b;
    try {
        a = sampleHalfEdgeAtParameters(railA, [...params]);
        b = sampleHalfEdgeAtParameters(railB, params.map((u) => 1 - u));
    } catch {
        return false;
    }
    // Rule 7c measures each ratio against the grid's first one, not
    // against `scale`: check both, so that a face this calls converging
    // is one the rule accepts (two ratios each within the band of
    // `scale` can be twice the band apart).
    let first: number | null = null;
    let firstRounding = 0;
    for (let i = 0; i < params.length - 1; i++) {
        const aSpan = a[i].distanceTo(a[i + 1]);
        if (aSpan < lengthTol) continue;
        const bSpan = b[i].distanceTo(b[i + 1]);
        const ratio = bSpan / aSpan;
        const rounding = spanRatioRounding(ratio, aSpan, bSpan, lengthTol);
        if (!spanRatiosAgree(ratio, rounding, scale, scaleRounding)) return false;
        if (first === null) {
            first = ratio;
            firstRounding = rounding;
        } else if (!spanRatiosAgree(ratio, rounding, first, firstRounding)) return false;
    }
    return true;
}

/**
 * How far rounding alone can move a span ratio |B span| / |A span|: each
 * sampled point is good to {@link UNIT_ZERO} of the rails' extent (read
 * off `lengthTol`, which is `CLASSIFY_LENGTH_REL` of it), so the ratio is
 * good to that over each span, relative. A span shorter than `lengthTol`
 * counts as `lengthTol` long. Fuzz hunt bucket 3fd562e47e: a 1.15e-5
 * span of a 9.2e-5 rail against an 8-long rail, ratio 86,957, whose
 * ratios differ by 1.2e-5 from rounding, more than the fit band.
 * @internal
 */
export function spanRatioRounding(ratio: number, aSpan: number, bSpan: number, lengthTol: number): number {
    const pointRounding = lengthTol * (UNIT_ZERO / CLASSIFY_LENGTH_REL);
    return Math.abs(ratio) * pointRounding * (1 / Math.max(aSpan, lengthTol) + 1 / Math.max(bSpan, lengthTol));
}

/**
 * Do two span ratios of a ruled face agree, as the converging
 * classification and validator rule 7c read them? Within
 * {@link RULED_SCALE_RATIO_TOLERANCE} (the fit band), or within what
 * rounding can move the two (`spanRatioRounding` of each), whichever is
 * wider.
 * @internal
 */
export function spanRatiosAgree(ratio: number, rounding: number, reference: number, referenceRounding: number): boolean {
    return Math.abs(ratio - reference) <= Math.max(RULED_SCALE_RATIO_TOLERANCE, rounding + referenceRounding);
}

/**
 * Estimate the apex of a cone from a single ruling line A→B and the
 * known scale factor. The apex lies along the extension of the ray
 * from A through B at distance |AB| / (1 - scale) from A.
 *
 * Returns null if the scale is too close to 1 (parallel, no apex).
 */
function estimateApex(a: Vector3, b: Vector3, scale: number): Vector3 | null {
    const denom = 1 - scale;
    if (Math.abs(denom) < CLASSIFY_TOL) return null;

    const dir = new Vector3().subVectors(b, a);
    const t = 1 / denom;
    return a.clone().addScaledVector(dir, t);
}
