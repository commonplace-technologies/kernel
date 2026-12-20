/**
 * MeshNormals — Newell vectors and path normals.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { Vector3 } from '../math/linear';
import { type Vec3Out } from '../math/Vec3Like';
import { degenerateLoopAreaFloorSq, PATH_NORMAL_AREA_CALIBRATION } from './FaceDetection';
import type { HalfEdgeMesh, Vertex } from './HalfEdgeMesh';

/**
 * @internal Non-`private` so `detectFace` (`FaceDetection.ts`)
 * can run the degenerate-area gate on the raw
 * (unnormalized) Newell vector with the exact pre-extraction
 * semantics. Not public kernel API — external callers use
 * {@link computePathNormal}, which normalizes and zeroes
 * degenerate input. Stays on the class because it is shared with
 * `computePathNormal` (not detection-only).
 */
export function calculateNewellVector(_mesh: HalfEdgeMesh, vertices: Vertex[]): Vec3Out {
    const normal = new Vector3();
    if (vertices.length < 3) return normal;

    for (let i = 0; i < vertices.length; i++) {
        const vParams = vertices[i].position;
        const vNext = vertices[(i + 1) % vertices.length].position;

        normal.x += (vParams.y - vNext.y) * (vParams.z + vNext.z);
        normal.y += (vParams.z - vNext.z) * (vParams.x + vNext.x);
        normal.z += (vParams.x - vNext.x) * (vParams.y + vNext.y);
    }
    return normal;
}

/**
 * Compute an average "face normal" over a vertex path via Newell's
 * method. Semantics and caller contract:
 *
 * - **Planar vertices**: returns the exact plane normal (Newell's
 *   method is exact for planar polygons up to numerical precision).
 * - **Non-planar vertices** (a twisted ruled quad, a warped n-gon):
 *   returns the *area-weighted best-fit plane normal*. This is NOT
 *   a surface-normal-at-a-point sample; it's an aggregate. For a
 *   significantly twisted ruled face, the true surface normal
 *   varies substantially across (u, v); this function returns a
 *   single representative direction, not the pointwise surface
 *   normal.
 *
 * **Callers that want surface-normal-at-a-point semantics must NOT
 * use this function for ruled faces.** The kernel's
 * `MergeController.getFaceNormal` (`packages/kernel/src/core/controller/MergeController.ts`)
 * is the precedent: it explicitly returns `null` for any face
 * whose surface is ruled, so coplanarity tests never compare a
 * twisted face's "average" normal to a neighbor's true plane
 * normal and declare them coplanar spuriously.
 *
 * Current callers that use this function correctly — i.e. want
 * the "average face direction" semantics, not a point sample:
 * the extrude tool (drag direction), the offset tool (planar offset
 * direction), the select tool (axis display), and `HalfEdgeMesh`'s
 * internal face-detection / normal-fallback paths.
 *
 * Returns the zero vector on degenerate geometry (< 3 vertices
 * or vertices with vanishing signed area).
 *
 * @internal
 */
export function computePathNormal(mesh: HalfEdgeMesh, vertices: Vertex[]): Vec3Out {
    const normal = calculateNewellVector(mesh, vertices);
    const len = normal.lengthSq();
    // ADR-083 (Family 5) — the degeneracy floor is scale-relative.
    // `len` is `|Newell|² = (2·A)²` and so
    // carries [L⁴], exactly the quantity `detectFace`'s degenerate-area
    // gate compares, so it routes through the SAME deriver
    // (`degenerateLoopAreaFloorSq`) — one home, one calibration, no drift.
    //
    // WHY THIS WAS THE BLOCKER BELOW ~7.2e-4 (empirically pinned in
    // `PointLocation.scaleRelativeContainment.test.ts`): the absolute
    // `1e-12` means "un-normalized below |N| = 1e-6", i.e. below loop area
    // 5e-7 model-units². A legitimate 1.2·S × 0.8·S watch rectangle crosses
    // that at S ≈ 7.2e-4 — and the caller that matters is `detectFace`'s
    // OUTER-BOUNDARY rejection, which does `newFaceNormal.dot(
    // computePathNormal(neighborVertices)) < -0.1`. Handed a tiny
    // UN-normalized vector the dot collapses to ~1e-7, the anti-parallel
    // test silently misses, and `makeFaceEdge`'s companion detection mints a
    // SECOND face on the back of the loop — after which
    // `addCuboidShell.detachH2HoleIfRouted` throws "base outer twin has
    // face=… but is not registered as an inner loop". The
    // failure surfaces in the H2 hole-routing path but does NOT originate in
    // the containment predicates; it is a degenerate-measure gate.
    //
    // The calibration is mesh site's OWN (`1e-12` at unit extent, vs
    // `detectFace`'s `1e-10`) so it reproduces the historical absolute
    // floor at unit extent — see `PATH_NORMAL_AREA_CALIBRATION`.
    const floor = degenerateLoopAreaFloorSq(
        vertices.map((v) => v.position),
        PATH_NORMAL_AREA_CALIBRATION,
    );
    if (len < floor) return normal; // Return zero vector for degenerate geometry
    normal.normalize();
    return normal;
}
