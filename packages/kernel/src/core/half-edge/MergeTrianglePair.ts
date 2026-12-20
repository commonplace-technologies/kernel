/**
 * Merge Triangle Pair — single-edge variant of ADR-003's merge-triangles
 * operator.
 *
 * Given one shared edge between two triangular faces, dissolve the edge
 * via KEF and emit a single ruled quad (3 + 3 − 2 = 4 boundary edges).
 * Per ADR-003, every quad is a ruled surface; planar is the degenerate
 * case. Two triangles sharing an edge can always be promoted to a ruled
 * quad (possibly degenerate if coplanar).
 *
 * This is the explicit single-edge sibling of `mergeTriangles` in
 * `MergeTriangles.ts`: where `mergeTriangles` scans a face selection for
 * eligible tri/tri pairs, this op takes an explicit `sharedEdgeId` and
 * performs exactly one merge. It exists so that the UI can wire a
 * "select one edge → merge the two adjacent triangles" action without
 * routing through a face-level selection.
 *
 * Preconditions are enforced strictly: any failure returns `null` with
 * the mesh untouched. The caller inspects the return value and surfaces
 * errors or falls through silently as UX dictates.
 *
 * @see ADR-003
 */
import { edgeStoresRadialRing } from './RadialRingCore';
import type { Face } from './HalfEdgeMesh';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { KEF } from './EulerOperators';
import { makeQuadRuledSurface } from './FaceSurface';

/** @internal */
export interface MergeTrianglePairResult {
    /** The merged quad face that replaces the two triangles. */
    mergedFace: Face;
    /** ID of the half-edge that was dissolved (the input ID, normalized). */
    killedEdgeId: string;
}

/**
 * Merge two triangular faces across their shared edge into a single ruled
 * quad.
 *
 * Preconditions (all must hold; returns `null` otherwise and leaves the
 * mesh unchanged):
 *   1. `sharedEdgeId` resolves to a half-edge in the mesh.
 *   2. That half-edge has a twin (shared — not a boundary edge).
 *   3. Both half-edges have adjacent faces (a well-formed 2-cell).
 *   4. The two adjacent faces are distinct.
 *   5. Each face is a triangle (outer loop has exactly 3 half-edges).
 *
 * On success, the dissolve is performed via KEF and the resulting face's
 * `surface` is set to a ruled descriptor following ADR-003's default
 * grain convention: on the new CCW outer loop `[e0, e1, e2, e3]`,
 * `railA = e0` and `railB = e2`. Users who want the other grain can
 * follow up with `flipFaceGrain`.
 *
 * Passing either side of the shared edge is fine — we always operate on
 * the canonical half-edge pair that KEF resolves internally.
 *
 * @param mesh - The half-edge mesh to mutate.
 * @param sharedEdgeId - ID of either half-edge of the shared edge.
 * @returns The merged face and dissolved edge ID, or `null` on any
 *          precondition failure.
 * @internal
 */
export function mergeTrianglePair(
    mesh: HalfEdgeMesh,
    sharedEdgeId: string,
): MergeTrianglePairResult | null {
    // (1) Edge lookup
    const he = mesh.halfEdges.get(sharedEdgeId);
    if (!he) return null;

    // (2) Shared edge — must have a twin
    const twin = he.twin;
    if (!twin) return null;

    // (3) Both sides must have adjacent faces
    const faceA = he.face;
    const faceB = twin.face;
    if (!faceA || !faceB) return null;

    // (4) The two adjacent faces must be distinct (an edge whose twins
    //     share a face means KEMR territory, not KEF).
    if (faceA === faceB) return null;
    // ADR-110 Q3 — an edge another face stands on is not dissolved.
    if (edgeStoresRadialRing(he)) return null;

    // (5) Each face must be a triangle
    const edgesA = mesh.getFaceHalfEdges(faceA);
    const edgesB = mesh.getFaceHalfEdges(faceB);
    if (edgesA.length !== 3 || edgesB.length !== 3) return null;

    // Perform the dissolve via KEF. KEF merges the two adjacent faces
    // into `he.face` (the "surviving face") by removing the edge pair.
    //
    // Use `he.id` (canonicalizing to the side whose face survives is
    // unnecessary — KEF works from either half-edge). Wrap in try/catch
    // so that any kernel-level precondition we missed surfaces as a
    // `null` return rather than a corrupt mesh / thrown exception
    // leaking to the caller.
    let mergedFace: Face;
    try {
        const kef = KEF(mesh, he.id);
        mergedFace = kef.survivingFace;
    } catch {
        return null;
    }

    // Tag the merged face as ruled per ADR-003. 3 + 3 − 2 = 4, so the
    // outer loop should have exactly 4 half-edges. Guard defensively:
    // if for any reason we landed on something other than a quad, fall
    // back to the kernel's default and don't force a bad descriptor.
    const mergedEdges = mesh.getFaceHalfEdges(mergedFace);
    if (mergedEdges.length === 4) {
        // grainBias = 1.0 → always pick edges[0]+edges[2] (topological
        // default). This matches ADR-003's stated default grain; the
        // geometric twist heuristic used by `mergeTriangles` is a later
        // convenience, not the spec.
        mergedFace.surface = makeQuadRuledSurface(mergedEdges, 1.0);
    }

    return { mergedFace, killedEdgeId: sharedEdgeId };
}
