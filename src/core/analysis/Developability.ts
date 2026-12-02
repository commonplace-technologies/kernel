/**
 * Developability analysis for ruled surfaces.
 *
 * A ruled surface σ(u,v) = α(u) + v·β(u) is **developable** (can be
 * unrolled flat without stretching) iff its Gaussian curvature K = 0
 * everywhere. For ruled surfaces, this reduces to the condition that
 * the scalar triple product [α̇, β, β̇] = 0 at every point along the
 * directrix — i.e., the directrix tangent, the ruling vector, and the
 * ruling's derivative are coplanar (Shelden eq. VI.5).
 *
 * This module implements the developability test and classifies ruled
 * faces into the four canonical developable forms:
 *
 * 1. **Planar** — K = 0 trivially
 * 2. **Cylindrical** (parallel rulings) — K = 0 by construction
 * 3. **Conical** (converging rulings) — K = 0 by construction
 * 4. **Tangent developable** (general ruled, K = 0) — tested here
 *
 * Non-developable ruled surfaces (general ruled with K ≠ 0) are the
 * only case requiring the full scalar triple product test.
 *
 * See ADR-002 (Phase C)
 * and Shelden, "Digital Surface Representation and the
 * Constructibility of Gehry's Architecture" (MIT, 2002), Ch VI.
 */
import type { Face } from '../half-edge/HalfEdgeMesh';
import { isRuledSurface } from '../half-edge/FaceSurface';
import { classifyRuling } from './RulingClassifier';
import { sampleRuledFace, computeKAtUV } from './RuledSurfaceSampler';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { DEVELOPABLE_KL2_BAND } from '../math/tolerances/other';
import { gridSurfaceCurvature } from './GridDevelopability';
import { ruledDevelopmentVerdict } from '../half-edge/DevelopedArcTrim';

/**
 * The default developability tolerance, on `|K| · L²` (ADR-083 D1/D2).
 * Gaussian curvature `K` is a length⁻², so a scale-free test multiplies it
 * by the square of the face's own extent `L` (its rails' AABB diagonal):
 * `1e-4` at unit extent, the absolute bound on `|K|` it replaced. Before,
 * a 2 mm patch read about 10⁵ times too curved and a 100 m one about
 * 10⁴ times too flat.
 * @internal
 */
export const DEVELOPABILITY_KL2 = DEVELOPABLE_KL2_BAND;

/**
 * Default sample count for the developability test. Matches the
 * curvature sampling in GaussianCurvature.ts and the tessellation
 * minimum in RuledSurface.ts.
 */
const DEFAULT_SAMPLES = 8;

// ─────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────

/**
 * Result of a developability analysis on a face.
 * @internal
 */
export interface DevelopabilityResult {
    /** True if the face is developable (can be unrolled flat). */
    isDevelopable: boolean;
    /**
     * Maximum absolute value of the scalar triple product [α̇, β, β̇]
     * sampled along the directrix. Zero for perfectly developable
     * surfaces; larger values indicate more double curvature.
     *
     * For planar and Level 1/2a faces, this is exactly 0.
     * For Level 3 general ruled, this is the test result.
     */
    maxDeviation: number;
    /**
     * Per-sample scalar triple product values along the directrix.
     * Empty for planar and short-circuit cases. Useful for
     * visualizing where a surface deviates from developability.
     */
    samples: number[];
    /**
     * `true` when the face could not be measured (a surface kind this
     * analysis does not read, or a sampler that declined on degenerate
     * geometry). `isDevelopable` is then `false`: unknown is never
     * reported as developable.
     */
    undetermined?: true;
}

/**
 * Test whether a face is developable.
 *
 * - Planar → always developable (K=0 trivially)
 * - Parallel ruled (cylindrical) → always developable by construction
 * - Converging ruled (conical) → always developable by construction
 * - General ruled → the development's torsal verdict, the one the flat
 *   pattern unrolls by (`ruledDevelopmentVerdict`); the sampled curvature
 *   decides only where the development cannot answer
 *
 * @param face The face to test.
 * @param tolerance Maximum allowable `|K| · L²` (dimensionless; `L` the
 *        face's extent) before the face is classified as
 *        non-developable, where the curvature samples decide. Default
 *        {@link DEVELOPABILITY_KL2}. The reported `maxDeviation` and
 *        `samples` stay raw `|K|` either way.
 * @param sampleCount Number of samples along the directrix for the
 *        scalar triple product test.
 * @internal
 */
export function analyzeDevelopability(
    face: Face,
    tolerance: number = DEVELOPABILITY_KL2,
    sampleCount: number = DEFAULT_SAMPLES,
): DevelopabilityResult {
    // Planar faces are trivially developable.
    if (face.surface.kind === 'planar') {
        return { isDevelopable: true, maxDeviation: 0, samples: [] };
    }

    // Developable Bezier patches (ADR-009) are developable by
    // Lang–Röschel construction — the validator has already
    // confirmed the ladder. Skip the sampling and return success.
    if (face.surface.kind === 'developable-bezier') {
        return { isDevelopable: true, maxDeviation: 0, samples: [] };
    }

    // Tangent-developable patches (ADR-031 F5c) are developable by
    // construction — `K ≡ 0` everywhere off the edge of regression at
    // `s = 0`. No sampling needed; return success directly.
    if (face.surface.kind === 'tangent-developable') {
        return { isDevelopable: true, maxDeviation: 0, samples: [] };
    }

    // A grid surface carried by value — a rational bicubic patch, a NURBS
    // surface, or a trimmed patch on either (every imported curved face
    // that is not a rail pair): its Gaussian curvature, read exactly off
    // the surface (`GridDevelopability.ts`). An imported cylinder or cone
    // is developable; a dome or a saddle is not.
    if (face.surface.kind === 'rational-bezier-bicubic-patch' || face.surface.kind === 'nurbs-surface-bicubic'
        || face.surface.kind === 'trimmed-patch') {
        if (face.surface.kind === 'trimmed-patch' && face.surface.patch.kind === 'tangent-developable') {
            return { isDevelopable: true, maxDeviation: 0, samples: [] };
        }
        const k = gridSurfaceCurvature(face.surface);
        if (!k) return { isDevelopable: false, maxDeviation: Infinity, samples: [], undetermined: true };
        return { isDevelopable: k.maxK * k.scale * k.scale <= tolerance, maxDeviation: k.maxK, samples: k.samples };
    }

    if (!isRuledSurface(face.surface)) {
        // A kind this analysis does not read (a trimmed rail, a host
        // patch, an n-sided ruled chain):
        // unknown, not developable by default.
        return { isDevelopable: false, maxDeviation: Infinity, samples: [], undetermined: true };
    }

    // Cylinders and cones are developable by construction.
    const ruling = classifyRuling(face);
    if (ruling === 'parallel' || ruling === 'converging') {
        return { isDevelopable: true, maxDeviation: 0, samples: [] };
    }

    // General ruled: compute K at sample points using the shared
    // sampler with v-dependent evaluation. Consistent with
    // GaussianCurvature — both now use sampleRuledFace + computeKAtUV.
    const sampleSet = sampleRuledFace(face, sampleCount);
    if (!sampleSet || sampleSet.samples.length === 0) {
        // The sampler declined (degenerate geometry). That is not a
        // measurement of zero curvature: it read as "developable", the
        // strongest positive verdict there is.
        return { isDevelopable: false, maxDeviation: Infinity, samples: [], undetermined: true };
    }

    const kValues: number[] = [];
    let maxDev = 0;
    for (const sample of sampleSet.samples) {
        // A singular point has no K (`null`); it is left out, never read
        // as 0.
        const ks = [computeKAtUV(sample, 0), computeKAtUV(sample, 0.5), computeKAtUV(sample, 1.0)]
            .filter((k): k is number => k !== null)
            .map(Math.abs);
        if (ks.length === 0) continue;
        const maxK = Math.max(...ks);
        kValues.push(maxK);
        if (maxK > maxDev) maxDev = maxK;
    }
    if (kValues.length === 0) {
        return { isDevelopable: false, maxDeviation: Infinity, samples: [], undetermined: true };
    }

    const scale = scaleFor([...sampleSet.aSamples, ...sampleSet.bSamples]);
    // The development's own verdict, the one the
    // flat pattern unrolls by and the edit guard reads; the curvature
    // samples decide only where it cannot answer.
    const verdict = ruledDevelopmentVerdict(face);
    return {
        isDevelopable: verdict ?? maxDev * scale * scale <= tolerance,
        maxDeviation: maxDev,
        samples: kValues,
    };
}


/**
 * Convenience: returns just the boolean.
 * @internal
 */
export function isDevelopable(
    face: Face,
    tolerance: number = DEVELOPABILITY_KL2,
): boolean {
    return analyzeDevelopability(face, tolerance).isDevelopable;
}

// Internal computeScalarTripleProducts removed — replaced by shared
// RuledSurfaceSampler + computeKAtUV. Both GaussianCurvature and
// Developability now use the same v-dependent K computation.
