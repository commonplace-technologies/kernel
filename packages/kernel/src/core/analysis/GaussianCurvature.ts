/**
 * Gaussian curvature estimation for mesh faces.
 *
 * Gaussian curvature (K) is the product of the two principal curvatures
 * at a point on a surface. K = 0 implies the surface is developable —
 * it can be unrolled flat onto a plane without stretching or tearing.
 * This is the defining geometric property of "paper surfaces" in
 * Shelden's taxonomy (MIT, 2002, Ch VI).
 *
 * Two computation strategies are provided:
 *
 * 1. **Discrete angle defect** at mesh vertices (Descartes–Euler):
 *    K_v = 2π − Σ(face angles at v). Works for any vertex topology.
 *
 * 2. **Analytic ruled-surface K** via the two-rail parameterization
 *    (Shelden eq. VI.4, read in the two-rail form of eq. VI.10): for
 *    σ(u,v) = (1−v)·A(u) + v·B(u), the
 *    Gaussian curvature reduces to K = −(σ_uv · N)² / (eg − f²).
 *    Since σ_vv = 0 for all ruled surfaces, the second fundamental
 *    form coefficient n = 0, simplifying the expression.
 *
 * The top-level `computeIsometryScore` returns the maximum |K| sampled
 * across a face — a single number that quantifies how far the face is
 * from being developable. Score = 0 means perfectly constructible from
 * sheet material; higher values indicate increasing double curvature.
 *
 * See ADR-002 (Shelden
 * forward plan, Phase A).
 */
import { Vector3 } from '../math/linear';
import type { Face, Vertex, HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { isRuledSurface } from '../half-edge/FaceSurface';
import { classifyRuling } from './RulingClassifier';
import { sampleRuledFace, computeKAtUV } from './RuledSurfaceSampler';
import { collectVertexFans, facesAroundEdge, isRingCorruption } from '../half-edge/RadialRingCore';
import { ZERO_VECTOR_LENGTH } from '../math/tolerances/shared';
import * as libm from '../math/fdlibm';

// --- Reusable Vector3 temporaries (avoid per-call allocation) ---
const _edgeA = new Vector3();
const _edgeB = new Vector3();

/**
 * Default number of sample points along the directrix for analytic K
 * computation on ruled faces. Matches MIN_RULED_SUBDIVISIONS from
 * RuledSurface.ts — 8 is enough to capture moderate twist at
 * negligible cost.
 */
const DEFAULT_K_SAMPLES = 8;

// ─────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────

/**
 * Compute the isometry score for a face: the maximum |K| (Gaussian
 * curvature) sampled across the face. Returns 0 for faces that are
 * developable by construction.
 *
 * - Planar faces → 0 (trivially developable)
 * - Level 1 parallel ruled (cylinders) → 0 (developable by construction)
 * - Level 2a converging ruled (cones) → 0 (developable by construction)
 * - Level 3 general ruled → compute analytically via the two-rail
 *   parameterization and return max |K|
 * - Fallback → compute via vertex angle defect
 *
 * `null` when a general ruled face yields no curvature sample: unmeasured,
 * which the heatmap must not draw as the flat `0`.
 * @internal
 */
export function computeIsometryScore(
    face: Face,
    mesh: HalfEdgeMesh,
): number | null {
    // Planar faces are trivially flat.
    if (face.surface.kind === 'planar') return 0;

    // Developable Bezier patches (ADR-009) are K ≡ 0 by Lang–Röschel
    // construction — the validator has already confirmed the ladder
    // condition holds. No sampling needed; return zero directly.
    if (face.surface.kind === 'developable-bezier') return 0;

    // Tangent-developable patches (ADR-031 F5c) are K ≡ 0 by construction
    // — `S_{ss} ≡ 0` and `c''(t) · (c'(t) × c''(t)) ≡ 0` give `M = N = 0`
    // identically, hence `K = (LN − M²) / (EG − F²) = 0`. Off the edge
    // of regression at `s = 0` (singular parameterization, but the
    // geometry is still developable). Zero sampling required.
    if (face.surface.kind === 'tangent-developable') return 0;

    // Rational bicubic Bezier patches (ADR-009 F5a Phase 3d-kernel) are
    // GENERALLY non-developable — `K` varies across the patch. Computing
    // analytic `K` via the second fundamental form is a future slice;
    // for now we fall through to the discrete vertex-angle-defect path
    // below, which gives a non-zero estimate that correctly reflects
    // the patch's doubly-curved nature for the four corner vertices.
    // The result is an underestimate (it samples only the corners) but
    // is sufficient for "flat vs not flat" classification by callers
    // comparing against zero.

    if (isRuledSurface(face.surface)) {
        // Cylinders and cones are developable by construction — K = 0
        // everywhere. Skip the computation.
        const ruling = classifyRuling(face);
        if (ruling === 'parallel' || ruling === 'converging') {
            return 0;
        }

        // General ruled: compute analytically.
        const samples = ruledFaceGaussianCurvature(face);
        if (samples.length === 0) return null;
        let maxK = 0;
        for (const k of samples) {
            const absK = Math.abs(k);
            if (absK > maxK) maxK = absK;
        }
        return maxK;
    }

    // Fallback: discrete angle defect at the face's vertices.
    // Take the max |K| across all face vertices.
    const vertices = mesh.getFaceVertices(face);
    let maxK = 0;
    for (const v of vertices) {
        const k = vertexAngleDefect(v, mesh);
        const absK = Math.abs(k);
        if (absK > maxK) maxK = absK;
    }
    return maxK;
}

/**
 * Compute discrete Gaussian curvature at a mesh vertex via the angle
 * defect (Descartes–Euler theorem):
 *
 *   K_v = 2π − Σ(interior face angles at v)
 *
 * For an interior vertex of a flat mesh, K_v ≈ 0. For a vertex at the
 * corner of a cube (three right-angle faces), K_v = 2π − 3(π/2) = π/2.
 * Boundary vertices (where the fan does not close) return the raw
 * defect without correction — this is geometrically meaningful as the
 * "turning" at the boundary.
 *
 * Note: this computes K integrated over the vertex's Voronoi area, not
 * pointwise K. For a constructibility heuristic this is sufficient.
 * @internal
 */
export function vertexAngleDefect(
    vertex: Vertex,
    mesh: HalfEdgeMesh,
): number {
    const angleSum = sumIncidentFaceAngles(vertex, mesh);
    return 2 * Math.PI - angleSum;
}

/**
 * Compute analytic Gaussian curvature at sample points along the
 * directrix of a ruled face.
 *
 * For a ruled surface σ(u,v) = α(u) + v·β(u), the Gaussian curvature
 * is (Shelden eq. VI.4):
 *
 *   K = −m² / (eg − f²)
 *
 * where m = σ_uv · N and n = σ_vv · N = 0 (since σ_vv = 0 for ruled
 * surfaces). The zero Gaussian curvature (developability) condition
 * reduces to m = 0, which holds iff the scalar triple product
 * [α̇, β, β̇] = 0 — i.e., the directrix tangent, the ruling vector,
 * and the ruling's derivative are coplanar (Shelden eq. VI.5).
 *
 * We compute the full K (not just the developability test) because the
 * magnitude of K is useful as a constructibility metric: it quantifies
 * how much in-plane stretching a sheet material would need to assume
 * this surface form.
 *
 * Returns an array of K values at each interior sample point along the
 * directrix. Endpoint samples are excluded because the finite
 * difference stencil is one-sided there.
 * @internal
 */
export function ruledFaceGaussianCurvature(
    face: Face,
    sampleCount: number = DEFAULT_K_SAMPLES,
): number[] {
    const sampleSet = sampleRuledFace(face, sampleCount);
    if (!sampleSet) return [];

    const results: number[] = [];

    // Evaluate K at each interior u sample, taking the maximum |K|
    // across v = 0, 0.5, and 1. This fixes the v=0-only bug found in review: K varies across the ruling direction for
    // non-cylindrical surfaces. Evaluating at v=0 only misses curvature
    // in the surface interior (e.g., twisted bilinear quads).
    for (const sample of sampleSet.samples) {
        // A singular point (K undefined) is left out rather than read as
        // K = 0, which biased the heatmap toward "developable".
        const ks = [computeKAtUV(sample, 0), computeKAtUV(sample, 0.5), computeKAtUV(sample, 1.0)]
            .filter((k): k is number => k !== null);
        if (ks.length === 0) continue;
        let dominant = ks[0];
        for (const k of ks) if (Math.abs(k) > Math.abs(dominant)) dominant = k;
        results.push(dominant);
    }

    return results;
}

// ─────────────────────────────────────────────────────────────────────
// Internal helpers
// ─────────────────────────────────────────────────────────────────────

/**
 * Sum the interior angles of all faces incident to a vertex.
 *
 * Walks the half-edge fan around `vertex` using the standard DCEL
 * circulation pattern (h → h.twin.next). For each incident face,
 * computes the angle at `vertex` between the two adjacent edge vectors.
 */
function sumIncidentFaceAngles(vertex: Vertex, mesh: HalfEdgeMesh): number {
    if (!vertex.halfEdge) return 0;

    let totalAngle = 0;
    const visitedFaces = new Set<string>();

    // Every fan at the vertex (ADR-110 phase 2, D4). A ring that does not
    // close reads as a vertex with no faces.
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(vertex, mesh.loopWalkBound(), 'sumIncidentFaceAngles');
    } catch (e) {
        if (isRingCorruption(e)) return 0;
        throw e;
    }
    for (const fan of fans) {
        for (const h of fan) {
            // The face on this half-edge, then the faces on the other
            // side of its edge.
            for (const f of facesAroundEdge(h)) {
                if (visitedFaces.has(f.id)) continue;
                visitedFaces.add(f.id);
                totalAngle += faceAngleAtVertex(f, vertex, mesh);
            }
        }
    }

    return totalAngle;
}

/**
 * Compute the interior angle of a face at a specific vertex.
 *
 * Walks the face's boundary loop to find the vertex, then computes the
 * angle between the incoming and outgoing edge vectors at that vertex.
 */
function faceAngleAtVertex(face: Face, vertex: Vertex, mesh: HalfEdgeMesh): number {
    if (!face.outerLoop) return 0;

    // Find the half-edge whose destination is `vertex` (incoming edge)
    // and whose next's destination is the outgoing neighbor.
    const halfEdges = mesh.getFaceHalfEdges(face);

    for (const he of halfEdges) {
        if (he.vertex === vertex) {
            // `he` points TO vertex.
            // The incoming edge vector: from previous vertex to this vertex.
            // The outgoing edge vector: from this vertex to next vertex.
            const prev = he.twin ? he.twin.vertex.position : null;
            if (!prev) continue;

            const next = he.next ? he.next.vertex.position : null;
            if (!next) continue;

            // Edge vectors emanating from `vertex`
            _edgeA.subVectors(prev, vertex.position);
            _edgeB.subVectors(next, vertex.position);

            const lenA = _edgeA.length();
            const lenB = _edgeB.length();
            // ADR-083: zero sentinel — guards the angle's division, not a size test.
            if (lenA < ZERO_VECTOR_LENGTH || lenB < ZERO_VECTOR_LENGTH) return 0;

            // Clamp the dot product to [-1, 1] to avoid NaN from acos
            const cosAngle = Math.max(-1, Math.min(1,
                _edgeA.dot(_edgeB) / (lenA * lenB)
            ));
            return libm.acos(cosAngle);
        }
    }

    return 0;
}
