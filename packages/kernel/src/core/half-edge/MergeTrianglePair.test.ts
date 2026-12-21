/**
 * Merge Triangle Pair tests (ADR-003).
 *
 * Covers: coplanar and non-coplanar tri/tri → ruled quad, either-side
 * shared-edge lookup, strict rejection on malformed inputs (missing
 * edge, boundary edge, non-triangle pair, mismatched loops), mesh
 * validator cleanliness, round-trip, and grain-flip interoperability.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { isRuledSurface } from './FaceSurface';
import { validateMesh } from './MeshValidator';
import { mergeTrianglePair } from './MergeTrianglePair';
import { flipFaceGrain } from './FlipFaceGrain';

// ─────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────

/**
 * Build a quad split diagonally into two triangles. All four corners
 * lie in the z=0 plane (coplanar).
 *
 * Returns the mesh, the two triangles, and the shared-edge half-edge.
 */
function makeCoplanarSplitQuad(): {
    mesh: HalfEdgeMesh;
    tris: Face[];
    sharedEdge: HalfEdge;
} {
    const mesh = new HalfEdgeMesh();
    const a1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(2, 0, 0));
    const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(2, 1, 0));
    const { vertex: a4 } = mesh.makeEdgeVertex(a3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(a4, a1);
    // Diagonal split a1 → a3 — produces two triangles
    mesh.makeFaceEdge(a1, a3);

    const tris: Face[] = [];
    for (const f of mesh.faces.values()) {
        if (mesh.getFaceHalfEdges(f).length === 3) tris.push(f);
    }
    if (tris.length !== 2) {
        throw new Error(`setup: expected 2 tris, got ${tris.length}`);
    }

    // Find the shared edge (the diagonal) — it's the edge between a1 and a3
    const sharedEdge = mesh.findHalfEdge(a1, a3);
    if (!sharedEdge) throw new Error('setup: shared edge a1→a3 not found');

    return { mesh, tris, sharedEdge };
}

/**
 * Build a non-coplanar triangle pair. Four corners with one lifted out
 * of the plane so the two tris have different normals. The shared edge
 * is the diagonal.
 *
 * Note: we build this by constructing the planar version first, then
 * lifting a corner after the faces are detected. This bypasses the
 * auto-fold logic that would otherwise split a non-planar quad.
 */
function makeNonCoplanarSplitQuad(): {
    mesh: HalfEdgeMesh;
    tris: Face[];
    sharedEdge: HalfEdge;
} {
    const built = makeCoplanarSplitQuad();

    // Find the vertex at (0, 1, 0) — one of the non-diagonal corners —
    // and lift it to z=0.5 so the two tris no longer coplanar.
    for (const v of built.mesh.vertices.values()) {
        if (
            Math.abs(v.position.x - 0) < 1e-9 &&
            Math.abs(v.position.y - 1) < 1e-9 &&
            Math.abs(v.position.z - 0) < 1e-9
        ) {
            v.position.setZ(0.5);
            break;
        }
    }

    return built;
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe('mergeTrianglePair', () => {
    it('two coplanar triangles → single ruled quad (no new vertices)', () => {
        const { mesh, tris, sharedEdge } = makeCoplanarSplitQuad();
        const vertexCountBefore = mesh.vertices.size;
        const faceCountBefore = mesh.faces.size;
        expect(tris.length).toBe(2);
        expect(faceCountBefore).toBe(2);

        const result = mergeTrianglePair(mesh, sharedEdge.id);
        expect(result).not.toBeNull();
        if (!result) return;

        // Exactly one face remains (the merged quad)
        expect(mesh.faces.size).toBe(faceCountBefore - 1);
        // No new vertices
        expect(mesh.vertices.size).toBe(vertexCountBefore);

        const merged = result.mergedFace;
        const edges = mesh.getFaceHalfEdges(merged);
        expect(edges.length).toBe(4); // quad

        // Ruled descriptor per ADR-003
        expect(isRuledSurface(merged.surface)).toBe(true);

        // Default grain: railA = edges[0], railB = edges[2]
        if (isRuledSurface(merged.surface)) {
            expect(merged.surface.railA).toBe(edges[0]);
            expect(merged.surface.railB).toBe(edges[2]);
        }

        expect(validateMesh(mesh)).toEqual([]);
    });

    it('two non-coplanar triangles → ruled quad with default grain', () => {
        const { mesh, sharedEdge } = makeNonCoplanarSplitQuad();
        const result = mergeTrianglePair(mesh, sharedEdge.id);
        expect(result).not.toBeNull();
        if (!result) return;

        const merged = result.mergedFace;
        const edges = mesh.getFaceHalfEdges(merged);
        expect(edges.length).toBe(4);
        expect(isRuledSurface(merged.surface)).toBe(true);
        if (isRuledSurface(merged.surface)) {
            // Default grain = topological default (edges[0], edges[2]).
            // We intentionally pass grainBias=1.0 inside the op, so the
            // geometric twist heuristic is disabled and the assignment
            // is deterministic for the non-coplanar case too.
            expect(merged.surface.railA).toBe(edges[0]);
            expect(merged.surface.railB).toBe(edges[2]);
        }

        // The merged face is 4-sided on a non-coplanar point set — that
        // is the ADR-003 use case: a ruled quad, not two planar tris.
    });

    it('passing the twin half-edge id also works', () => {
        const { mesh, sharedEdge } = makeCoplanarSplitQuad();
        expect(sharedEdge.twin).not.toBeNull();
        if (!sharedEdge.twin) return;

        const result = mergeTrianglePair(mesh, sharedEdge.twin.id);
        expect(result).not.toBeNull();
        if (!result) return;
        expect(mesh.getFaceHalfEdges(result.mergedFace).length).toBe(4);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('returns null when the edge id does not exist', () => {
        const { mesh } = makeCoplanarSplitQuad();
        const faceCountBefore = mesh.faces.size;
        const edgeCountBefore = mesh.halfEdges.size;

        const result = mergeTrianglePair(mesh, 'no-such-edge-id');
        expect(result).toBeNull();
        // Mesh untouched
        expect(mesh.faces.size).toBe(faceCountBefore);
        expect(mesh.halfEdges.size).toBe(edgeCountBefore);
    });

    it('returns null when the edge is a boundary (no twin face)', () => {
        const { mesh, sharedEdge } = makeCoplanarSplitQuad();
        // Pick a boundary edge on the outer triangle: the outer ring of
        // the split quad has edges whose twins have no face (open mesh).
        let boundaryEdge: HalfEdge | null = null;
        for (const he of mesh.halfEdges.values()) {
            // A boundary half-edge on this split quad is one whose
            // twin.face is null (the twin is on the "outside" of the mesh).
            if (he.face && he.twin && !he.twin.face) {
                boundaryEdge = he;
                break;
            }
        }
        expect(boundaryEdge).not.toBeNull();
        // Also confirm we actually used a different edge than sharedEdge
        expect(boundaryEdge?.id).not.toBe(sharedEdge.id);
        if (!boundaryEdge) return;

        const result = mergeTrianglePair(mesh, boundaryEdge.id);
        expect(result).toBeNull();
        // Mesh still has 2 tris
        expect(mesh.faces.size).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('returns null when one adjacent face is not a triangle (tri + quad)', () => {
        // Build a triangle adjacent to a quad sharing one edge.
        const mesh = new HalfEdgeMesh();
        // Triangle: a1 (0,0), a2 (1,0), a3 (1,1)
        const a1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(1, 0, 0));
        const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(1, 1, 0));
        mesh.makeFaceEdge(a3, a1); // closes triangle

        // Quad adjacent on edge a2→a3: add a4=(2,0) and a5=(2,1)
        const { vertex: a4 } = mesh.makeEdgeVertex(a2, new Vector3(2, 0, 0));
        const { vertex: a5 } = mesh.makeEdgeVertex(a4, new Vector3(2, 1, 0));
        mesh.makeFaceEdge(a5, a3); // closes quad

        const faces = [...mesh.faces.values()];
        expect(faces.length).toBe(2);

        // Shared edge is a2↔a3
        const shared = mesh.findHalfEdge(a2, a3) ?? mesh.findHalfEdge(a3, a2);
        expect(shared).toBeDefined();
        if (!shared) return;

        const faceCountBefore = mesh.faces.size;
        const result = mergeTrianglePair(mesh, shared.id);
        expect(result).toBeNull();
        expect(mesh.faces.size).toBe(faceCountBefore);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('returns null when both sides are the same face (internal wire edge)', () => {
        // A face whose "shared edge" has both half-edges on itself
        // (degenerate same-face case — KEMR territory, not KEF).
        //
        // Build a triangle, then add a wire stub from one vertex inward.
        // The wire's two half-edges both border the same outer region.
        const mesh = new HalfEdgeMesh();
        const a1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(2, 0, 0));
        const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(1, 2, 0));
        mesh.makeFaceEdge(a3, a1);

        // Wire stub from a1 inward — no face created on either side
        const { edge: stub } = mesh.makeEdgeVertex(a1, new Vector3(0.8, 0.5, 0));

        // stub.face === stub.twin.face (both null for this wire),
        // so precondition (3) "both sides must have adjacent faces"
        // fails → null.
        const result = mergeTrianglePair(mesh, stub.id);
        expect(result).toBeNull();
    });

    it('does not corrupt the mesh on a rejected input', () => {
        const { mesh, sharedEdge } = makeCoplanarSplitQuad();
        const jsonBefore = JSON.stringify(mesh.toJSON());

        // Invalid edge ID: silent null, no mutation.
        mergeTrianglePair(mesh, 'garbage');
        expect(JSON.stringify(mesh.toJSON())).toBe(jsonBefore);

        // Boundary edge: silent null, no mutation.
        let boundary: HalfEdge | null = null;
        for (const he of mesh.halfEdges.values()) {
            if (he.face && he.twin && !he.twin.face) {
                boundary = he;
                break;
            }
        }
        if (boundary) {
            mergeTrianglePair(mesh, boundary.id);
            expect(JSON.stringify(mesh.toJSON())).toBe(jsonBefore);
        }

        // Sanity: the valid shared edge still merges correctly after
        // those null-returning probes.
        const result = mergeTrianglePair(mesh, sharedEdge.id);
        expect(result).not.toBeNull();
    });

    it('JSON round-trip preserves the merged quad and its ruled descriptor', () => {
        const { mesh, sharedEdge } = makeCoplanarSplitQuad();
        const result = mergeTrianglePair(mesh, sharedEdge.id);
        expect(result).not.toBeNull();
        if (!result) return;

        const mergedId = result.mergedFace.id;
        const origEdges = mesh.getFaceHalfEdges(result.mergedFace);
        const origRailAId = isRuledSurface(result.mergedFace.surface)
            ? result.mergedFace.surface.railA.id
            : null;
        const origRailBId = isRuledSurface(result.mergedFace.surface)
            ? result.mergedFace.surface.railB.id
            : null;
        expect(origRailAId).not.toBeNull();
        expect(origRailBId).not.toBeNull();

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        expect(validateMesh(restored)).toEqual([]);

        const restoredFace = restored.faces.get(mergedId);
        expect(restoredFace).toBeDefined();
        if (!restoredFace) return;

        const restoredEdges = restored.getFaceHalfEdges(restoredFace);
        expect(restoredEdges.length).toBe(4);
        expect(restoredEdges.length).toBe(origEdges.length);
        expect(isRuledSurface(restoredFace.surface)).toBe(true);
        if (isRuledSurface(restoredFace.surface)) {
            expect(restoredFace.surface.railA.id).toBe(origRailAId);
            expect(restoredFace.surface.railB.id).toBe(origRailBId);
        }
    });

    it('flipFaceGrain after merge swaps the rails to the other opposite pair', () => {
        const { mesh, sharedEdge } = makeCoplanarSplitQuad();
        const result = mergeTrianglePair(mesh, sharedEdge.id);
        expect(result).not.toBeNull();
        if (!result) return;

        const merged = result.mergedFace;
        const edges = mesh.getFaceHalfEdges(merged);
        expect(edges.length).toBe(4);
        expect(isRuledSurface(merged.surface)).toBe(true);
        if (!isRuledSurface(merged.surface)) return;

        // Default grain: (edges[0], edges[2])
        expect(merged.surface.railA).toBe(edges[0]);
        expect(merged.surface.railB).toBe(edges[2]);

        // Flip grain → rails become the other opposite pair (edges[1], edges[3])
        const flip = flipFaceGrain(mesh, new Set([merged.id]));
        expect(flip.flippedFaceCount).toBe(1);

        expect(isRuledSurface(merged.surface)).toBe(true);
        if (!isRuledSurface(merged.surface)) return;
        const postEdges = mesh.getFaceHalfEdges(merged);
        const idxA = postEdges.indexOf(merged.surface.railA);
        const idxB = postEdges.indexOf(merged.surface.railB);
        expect(idxA).toBeGreaterThanOrEqual(0);
        expect(idxB).toBeGreaterThanOrEqual(0);
        // Opposite pair, and flipped parity relative to the default
        expect((idxA + 2) % 4).toBe(idxB);
        expect(idxA % 2).toBe(1);
    });

    it('validateMesh passes on all success cases', () => {
        // Coplanar
        {
            const { mesh, sharedEdge } = makeCoplanarSplitQuad();
            mergeTrianglePair(mesh, sharedEdge.id);
            expect(validateMesh(mesh)).toEqual([]);
        }
        // Non-coplanar
        {
            const { mesh, sharedEdge } = makeNonCoplanarSplitQuad();
            mergeTrianglePair(mesh, sharedEdge.id);
            expect(validateMesh(mesh)).toEqual([]);
        }
    });
});
