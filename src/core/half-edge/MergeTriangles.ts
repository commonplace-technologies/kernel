/**
 * Merge Triangles operation — merge adjacent triangular faces into ruled quads.
 *
 * ADR-003 established that two adjacent triangles can be merged into a
 * ruled quad by dissolving their shared edge. This gives users explicit
 * control over the constructibility trade-off:
 * - Keep triangles = guaranteed planar panels
 * - Merge to ruled quad = one curved panel that may be developable
 *
 * Operates on a multi-selection: finds all shared edges between adjacent
 * triangular face pairs in the selection, dissolves them via KEF, and
 * tags the resulting quads with ruled descriptors.
 */
import { edgeStoresRadialRing, facesAroundEdge } from './RadialRingCore';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { KEF } from './EulerOperators';
import { makeQuadRuledSurface } from './FaceSurface';
import { isFirstHalfOfPair } from './CanonicalHalfEdge';

/** @internal */
export interface MergeTrianglesResult {
    /** The newly created ruled quad faces. */
    mergedFaces: Face[];
    /** Number of edges dissolved. */
    dissolvedEdgeCount: number;
}

/**
 * Merge across all eligible shared edges in the selection.
 *
 * An edge is eligible if:
 * 1. It is shared by exactly two faces (has twin, both sides have faces)
 * 2. Both adjacent faces are triangles (3 boundary edges)
 * 3. Both adjacent faces are in the selection
 *
 * Merging two tris that share one edge always produces a quad (3 + 3 - 2 = 4 edges).
 *
 * Edges are processed one at a time with re-validation after each KEF,
 * because merging edge A may promote a triangle to a quad, making a
 * neighboring edge B ineligible.
 *
 * @param mesh The half-edge mesh to mutate.
 * @param selectedIds Set of face IDs (or edge IDs) defining the selection.
 * @returns The list of merged faces and count of dissolved edges.
 * @internal
 */
export function mergeTriangles(
    mesh: HalfEdgeMesh,
    selectedIds: Set<string>,
): MergeTrianglesResult {
    const mergedFaces: Face[] = [];
    let dissolvedEdgeCount = 0;
    const selectedFaceIds = selectedFacesOf(mesh, selectedIds);

    // Iteratively find and dissolve eligible edges.
    // After each KEF, re-scan because the topology changed.
    let changed = true;
    while (changed) {
        changed = false;
        const candidate = findEligibleEdge(mesh, selectedFaceIds);
        if (!candidate) break;

        // Dissolve the shared edge via KEF (Kill Edge, Face).
        // KEF merges the two faces into one by removing the shared edge.
        const { survivingFace: mergedFace } = KEF(mesh, candidate.id);
        dissolvedEdgeCount++;

        // Tag as ruled if it's a quad
        const edges = mesh.getFaceHalfEdges(mergedFace);
        if (edges.length === 4) {
            mergedFace.surface = makeQuadRuledSurface(edges);
        }

        mergedFaces.push(mergedFace);
        selectedFaceIds.add(mergedFace.id);

        changed = true;
    }

    return { mergedFaces, dissolvedEdgeCount };
}

/**
 * Whether {@link mergeTriangles} would dissolve any edge for `selectedIds`:
 * the same first test it makes, without changing the mesh.
 * @internal
 */
export function hasMergeableEdge(mesh: HalfEdgeMesh, selectedIds: Set<string>): boolean {
    return findEligibleEdge(mesh, selectedFacesOf(mesh, selectedIds)) !== null;
}

/** The selected faces: the face ids, and every face on a selected edge. */
function selectedFacesOf(mesh: HalfEdgeMesh, selectedIds: Set<string>): Set<string> {
    const selectedFaceIds = new Set<string>();
    for (const id of selectedIds) {
        if (mesh.faces.has(id)) {
            selectedFaceIds.add(id);
        }
        // If an edge ID is selected, add both adjacent faces
        const he = mesh.halfEdges.get(id);
        if (he) {
            // Every face on the edge (ADR-110: every use).
            for (const f of facesAroundEdge(he)) selectedFaceIds.add(f.id);
        }
    }
    return selectedFaceIds;
}

/**
 * Find the first eligible edge to dissolve in the current selection.
 *
 * Returns null if no eligible edges exist.
 */
function findEligibleEdge(
    mesh: HalfEdgeMesh,
    selectedFaceIds: Set<string>,
): HalfEdge | null {
    // Scan all half-edges. For each canonical edge (skip twins to avoid
    // double-processing), check eligibility. The pick is order-sensitive:
    // the FIRST eligible edge is dissolved, and dissolving it can make a
    // neighbor ineligible — so it follows insertion order, never the
    // random ids.
    const seenPairs = new Set<HalfEdge>();
    for (const he of mesh.halfEdges.values()) {
        // Skip if no twin or already processed the twin
        if (!he.twin || !isFirstHalfOfPair(he, seenPairs)) continue;

        const faceA = he.face;
        const faceB = he.twin.face;

        // Both sides must have faces
        if (!faceA || !faceB) continue;

        // ADR-110 Q3 — an edge that carries another face holds it: the
        // two faces either side are not merged while it is there.
        if (edgeStoresRadialRing(he)) continue;

        // Both faces must be in the selection
        if (!selectedFaceIds.has(faceA.id) || !selectedFaceIds.has(faceB.id)) continue;

        // Both must be triangles (3 boundary edges)
        const edgesA = mesh.getFaceHalfEdges(faceA);
        const edgesB = mesh.getFaceHalfEdges(faceB);
        if (edgesA.length !== 3 || edgesB.length !== 3) continue;

        // Eligible!
        return he;
    }
    return null;
}
