/**
 * Shared rail-sampling and finite-difference computation for ruled
 * surface analysis.
 *
 * Extracts the common logic from GaussianCurvature.ts and
 * Developability.ts: sample both rails uniformly, compute central
 * finite differences for α̇ (directrix tangent) and β̇ (ruling
 * derivative), and return the raw vectors at each sample point.
 *
 * Consumers compute different quantities from these vectors:
 * - GaussianCurvature: full K = −m² / (eg − f²) at multiple v values
 * - Developability: checks max|K| < tolerance
 *
 * One sampler for both callers, so `K` can be evaluated per `v`.
 */
import { Vector3 } from '../math/linear';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { UNIT_ZERO_SQ } from '../math/tolerances/basis';
import { ZERO_VECTOR_LENGTH } from '../math/tolerances/shared';

/**
 * Per-sample-point data for a ruled surface at a given u parameter.
 * All vectors are in world space.
 * @internal
 */
export interface RuledSample {
    /** Rail A position at this u. */
    a: Vector3;
    /** Rail B position at this u. */
    b: Vector3;
    /** α̇ — directrix tangent (central finite difference). */
    alphaDot: Vector3;
    /** β — ruling vector from A to B (unnormalized). */
    beta: Vector3;
    /** β̇ — ruling derivative (central finite difference). */
    betaDot: Vector3;
    /** Parameter step Δu. */
    du: number;
}

/**
 * Result of sampling a ruled face's rails.
 * @internal
 */
export interface RuledSampleSet {
    /** Per-sample data at interior points (indices 1..N-2). */
    samples: RuledSample[];
    /** All rail A sample positions (length N). */
    aSamples: Vector3[];
    /** All rail B sample positions (length N, reversed to align with A). */
    bSamples: Vector3[];
    /** Number of sample points. */
    N: number;
}

/**
 * Sample both rails of a ruled face uniformly and compute finite
 * differences at each interior point.
 *
 * Returns null if the face is not ruled or has degenerate geometry.
 *
 * @param face The ruled face to sample.
 * @param sampleCount Number of uniform samples along each rail.
 * @internal
 */
export function sampleRuledFace(
    face: Face,
    sampleCount: number = 8,
): RuledSampleSet | null {
    if (!hasRails(face.surface)) return null;
    const { railA, railB } = face.surface;

    if (railA.face !== face || railB.face !== face) return null;

    const N = Math.max(sampleCount, 4);
    const aSamples = sampleHalfEdgeUniform(railA, N);
    const bSamples = sampleHalfEdgeUniform(railB, N).slice().reverse();

    if (aSamples.length !== N || bSamples.length !== N) return null;

    const du = 1.0 / (N - 1);
    const samples: RuledSample[] = [];

    for (let i = 1; i < N - 1; i++) {
        const a = aSamples[i];
        const b = bSamples[i];
        const aPrev = aSamples[i - 1];
        const aNext = aSamples[i + 1];

        // α̇ ≈ (α[i+1] − α[i-1]) / (2·Δu)
        const alphaDot = new Vector3().subVectors(aNext, aPrev).divideScalar(2 * du);

        // β = B(u) - A(u)
        const beta = new Vector3().subVectors(b, a);

        // β̇ ≈ (β[i+1] − β[i-1]) / (2·Δu)
        const betaPrev = new Vector3().subVectors(bSamples[i - 1], aPrev);
        const betaNext = new Vector3().subVectors(bSamples[i + 1], aNext);
        const betaDot = new Vector3().subVectors(betaNext, betaPrev).divideScalar(2 * du);

        samples.push({ a, b, alphaDot, beta, betaDot, du });
    }

    return { samples, aSamples, bSamples, N };
}

/**
 * Compute Gaussian curvature K at a specific (u, v) point on a ruled
 * surface, given the pre-computed sample vectors at that u.
 *
 * The full formula (Shelden eq. VI.4):
 *   σ_u(u,v) = α̇(u) + v·β̇(u)
 *   σ_v(u,v) = β(u)
 *   N = (σ_u × σ_v) / |σ_u × σ_v|
 *   e = σ_u · σ_u,  f = σ_u · σ_v,  g = σ_v · σ_v
 *   m = β̇ · N  (since σ_uv = β̇, and n = σ_vv · N = 0 for ruled)
 *   K = −m² / (eg − f²)
 *
 * @param sample The pre-computed vectors at this u.
 * @param v The v parameter (0 = rail A, 1 = rail B, 0.5 = midpoint).
 * @returns The Gaussian curvature K at (u, v), or `null` where the
 *   surface is singular (`σ_u × σ_v = 0`, a cone's apex): K is undefined
 *   there, and the `0` this used to answer is the definition of
 *   developable.
 * @internal
 */
export function computeKAtUV(sample: RuledSample, v: number): number | null {
    const { alphaDot, beta, betaDot } = sample;

    // σ_u = α̇ + v·β̇
    const sigmaU = new Vector3().copy(alphaDot).addScaledVector(betaDot, v);

    // σ_v = β
    const sigmaV = beta;

    // Surface normal N = (σ_u × σ_v) / |σ_u × σ_v|
    const normal = new Vector3().crossVectors(sigmaU, sigmaV);
    const normalLen = normal.length();
    // ADR-083: zero sentinels (here and the determinant below) — K is undefined at a singular point.
    if (normalLen < ZERO_VECTOR_LENGTH) return null; // singular
    normal.divideScalar(normalLen);

    // First fundamental form
    const e = sigmaU.dot(sigmaU);
    const f = sigmaU.dot(sigmaV);
    const g = sigmaV.dot(sigmaV);
    const denom = e * g - f * f;
    if (Math.abs(denom) < UNIT_ZERO_SQ) return null;

    // Second fundamental form: m = σ_uv · N = β̇ · N
    const m = betaDot.dot(normal);

    // K = −m² / (eg − f²)
    return -(m * m) / denom;
}
