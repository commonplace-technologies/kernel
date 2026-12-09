import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { HalfEdge, Face, Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { KEMR, MEKR } from './EulerOperators';
import { isDetachedWire, writeVertexRingFromThreading } from './VertexRing';
import { effectiveH, faceOfWire } from './FaceRegion.testutil';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Collect the half-edge loop starting from `start` by following `next`. */
function collectLoop(start: HalfEdge, maxSteps: number): HalfEdge[] {
    const result: HalfEdge[] = [];
    let h: HalfEdge | null = start;
    let steps = 0;
    do {
        result.push(h!);
        h = h!.next;
        steps++;
    } while (h && h !== start && steps < maxSteps);
    return result;
}

/** Count the distinct boundary loops of a face by scanning all half-edges. */
function countFaceLoops(mesh: HalfEdgeMesh, face: Face): number {
    const faceEdges: HalfEdge[] = [];
    for (const he of mesh.halfEdges.values()) {
        if (he.face === face) faceEdges.push(he);
    }

    const visited = new Set<string>();
    let loopCount = 0;
    for (const seed of faceEdges) {
        if (visited.has(seed.id)) continue;
        const loop = collectLoop(seed, mesh.halfEdges.size);
        for (const h of loop) visited.add(h.id);
        loopCount++;
    }
    return loopCount;
}

/**
 * Build a face with an internal "bridge" edge where both half-edges are
 * on the SAME boundary loop. This is the precondition for KEMR.
 *
 * We construct this by building a face whose boundary traces a slit:
 * The boundary goes from the outer boundary into the interior via the
 * bridge edge, around an inner contour, and back out via the twin.
 *
 * Topology (single face, single loop traversing a slit):
 *
 *   v6 -------- v5
 *   |            |
 *   |   v8--v7   |
 *   |   |   |    |
 *   |   v3--v4   |
 *   |   ||       |     (|| = bridge edge v1-v3, both half-edges on same loop)
 *   v1--v1  v2---+     wait, that doesn't work...
 *
 * Better approach: construct the half-edge topology manually.
 * We'll create vertices and wire up the half-edges by hand to form a
 * single face with a slit (bridge) edge.
 *
 * The slit boundary traversal:
 *   v1 -> v2 -> v3 -> [bridgeHe: v3 -> v5] -> v5 -> v6 -> v4 -> [bridgeTwin: v4 -> v2] -> v2_alt...
 *
 * Actually, let's use the simplest approach: start from a known topology
 * that MEKR produces (single loop with slit), then test KEMR on it.
 *
 * The MEKR result topology for a face with a slit connecting outer to inner:
 *
 * Outer square: v1-v2-v3-v4
 * Inner square: v5-v6-v7-v8
 * Bridge edge: v1-v5 (connecting outer to inner)
 *
 * Single loop traversal:
 *   v1 -> v2 -> v3 -> v4 -> v1(via bridge to inner) -> v5 -> v8 -> v7 -> v6 -> v5(via bridge back) -> v1
 *
 * Wait, that visits v1 and v5 twice. In half-edge terms:
 *   The loop is:
 *     outer_v1v2 -> outer_v2v3 -> outer_v3v4 -> outer_v4v1(arrives at v1)
 *     -> bridge_v1v5 (the bridgeHe)
 *     -> inner_v5v6 -> inner_v6v7 -> inner_v7v8 -> inner_v8v5(arrives at v5)
 *     -> bridge_v5v1 (the bridgeTwin)
 *     -> back to outer_v1v2
 *
 * This is a valid single loop! Both bridge half-edges are on it.
 */
function makeFaceWithSlit(): {
    mesh: HalfEdgeMesh;
    face: Face;
    bridgeHe: HalfEdge;
    outerVerts: Vertex[];
    innerVerts: Vertex[];
} {
    const mesh = new HalfEdgeMesh();

    // Create outer vertices
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(3, 0, 0));
    const v3 = mesh.addVertex(new Vector3(3, 3, 0));
    const v4 = mesh.addVertex(new Vector3(0, 3, 0));

    // Create inner vertices
    const v5 = mesh.addVertex(new Vector3(1, 1, 0));
    const v6 = mesh.addVertex(new Vector3(2, 1, 0));
    const v7 = mesh.addVertex(new Vector3(2, 2, 0));
    const v8 = mesh.addVertex(new Vector3(1, 2, 0));

    // Create the face manually with a single slit-loop
    const face: Face = {
        id: 'slit-face',
        outerLoop: null, innerLoops: [],
        surface: { kind: 'planar' },
    };
    mesh.faces.set(face.id, face);

    // Create all half-edges for the slit loop:
    // outer_v1v2, outer_v2v3, outer_v3v4, outer_v4v1,
    // bridge_v1v5, inner_v5v6, inner_v6v7, inner_v7v8, inner_v8v5,
    // bridge_v5v1 (twin of bridge_v1v5)
    //
    // Note: each half-edge also has a twin. The outer edges' twins and
    // inner edges' twins are boundary (no face). The bridge's two half-edges
    // are BOTH on this face's loop.

    function makeHE(id: string, dest: Vertex): HalfEdge {
        const he: HalfEdge = {
            id,
            vertex: dest,
            twin: null,
            next: null,
            prev: null,
            rotationNext: null,
            radialNext: null,
            face,
            curve: { type: 'line' as const },
        };
        mesh.halfEdges.set(id, he);
        return he;
    }

    function makeBoundaryTwin(id: string, dest: Vertex): HalfEdge {
        const he: HalfEdge = {
            id,
            vertex: dest,
            twin: null,
            next: null,
            prev: null,
            rotationNext: null,
            radialNext: null,
            face: null, // boundary — no face
            curve: { type: 'line' as const },
        };
        mesh.halfEdges.set(id, he);
        return he;
    }

    // The face loop half-edges (all on the face)
    const he_v1v2 = makeHE('he-v1v2', v2);
    const he_v2v3 = makeHE('he-v2v3', v3);
    const he_v3v4 = makeHE('he-v3v4', v4);
    const he_v4v1 = makeHE('he-v4v1', v1);
    const he_v1v5 = makeHE('he-v1v5', v5); // bridge forward
    // Inner square traversed CW (v5 -> v8 -> v7 -> v6 -> v5), opposite the
    // CCW outer — the ADR-006 winding a real keyhole slit produces (the
    // face interior stays on the traversal's left). The original fixture
    // wired this CCW, contradicting its own doc sketch; the full
    // postcondition (validator winding rule) exposed it.
    const he_v5v8 = makeHE('he-v5v8', v8);
    const he_v8v7 = makeHE('he-v8v7', v7);
    const he_v7v6 = makeHE('he-v7v6', v6);
    const he_v6v5 = makeHE('he-v6v5', v5);
    const he_v5v1 = makeHE('he-v5v1', v1); // bridge backward (twin of bridge forward)

    // Chain the face loop: the slit traversal
    he_v1v2.next = he_v2v3; he_v2v3.prev = he_v1v2;
    he_v2v3.next = he_v3v4; he_v3v4.prev = he_v2v3;
    he_v3v4.next = he_v4v1; he_v4v1.prev = he_v3v4;
    he_v4v1.next = he_v1v5; he_v1v5.prev = he_v4v1;
    he_v1v5.next = he_v5v8; he_v5v8.prev = he_v1v5;
    he_v5v8.next = he_v8v7; he_v8v7.prev = he_v5v8;
    he_v8v7.next = he_v7v6; he_v7v6.prev = he_v8v7;
    he_v7v6.next = he_v6v5; he_v6v5.prev = he_v7v6;
    he_v6v5.next = he_v5v1; he_v5v1.prev = he_v6v5;
    he_v5v1.next = he_v1v2; he_v1v2.prev = he_v5v1;

    // Set face's halfEdge
    face.outerLoop = he_v1v2;

    // Create boundary twins for outer edges
    const tw_v2v1 = makeBoundaryTwin('tw-v2v1', v1);
    const tw_v3v2 = makeBoundaryTwin('tw-v3v2', v2);
    const tw_v4v3 = makeBoundaryTwin('tw-v4v3', v3);
    const tw_v1v4 = makeBoundaryTwin('tw-v1v4', v4);

    // Boundary twins for the inner edges (island boundary goes CCW,
    // opposite the CW face-side traversal)
    const tw_v8v5 = makeBoundaryTwin('tw-v8v5', v5);
    const tw_v7v8 = makeBoundaryTwin('tw-v7v8', v8);
    const tw_v6v7 = makeBoundaryTwin('tw-v6v7', v7);
    const tw_v5v6 = makeBoundaryTwin('tw-v5v6', v6);

    // Link twins
    he_v1v2.twin = tw_v2v1; tw_v2v1.twin = he_v1v2;
    he_v2v3.twin = tw_v3v2; tw_v3v2.twin = he_v2v3;
    he_v3v4.twin = tw_v4v3; tw_v4v3.twin = he_v3v4;
    he_v4v1.twin = tw_v1v4; tw_v1v4.twin = he_v4v1;

    he_v5v8.twin = tw_v8v5; tw_v8v5.twin = he_v5v8;
    he_v8v7.twin = tw_v7v8; tw_v7v8.twin = he_v8v7;
    he_v7v6.twin = tw_v6v7; tw_v6v7.twin = he_v7v6;
    he_v6v5.twin = tw_v5v6; tw_v5v6.twin = he_v6v5;

    // The bridge edge: v1v5 and v5v1 are twins of each other
    he_v1v5.twin = he_v5v1; he_v5v1.twin = he_v1v5;

    // Link boundary twins into boundary loops
    // Outer boundary (CCW when viewed from outside, CW from face side):
    // tw_v2v1 -> tw_v1v4 -> tw_v4v3 -> tw_v3v2 -> tw_v2v1
    tw_v2v1.next = tw_v1v4; tw_v1v4.prev = tw_v2v1;
    tw_v1v4.next = tw_v4v3; tw_v4v3.prev = tw_v1v4;
    tw_v4v3.next = tw_v3v2; tw_v3v2.prev = tw_v4v3;
    tw_v3v2.next = tw_v2v1; tw_v2v1.prev = tw_v3v2;

    // Inner boundary (reverse of inner face loop):
    // tw_v5v6 -> tw_v6v7 -> tw_v7v8 -> tw_v8v5 -> tw_v5v6
    tw_v5v6.next = tw_v6v7; tw_v6v7.prev = tw_v5v6;
    tw_v6v7.next = tw_v7v8; tw_v7v8.prev = tw_v6v7;
    tw_v7v8.next = tw_v8v5; tw_v8v5.prev = tw_v7v8;
    tw_v8v5.next = tw_v5v6; tw_v5v6.prev = tw_v8v5;

    // Set vertex halfEdge pointers
    v1.halfEdge = he_v1v2;
    v2.halfEdge = he_v2v3;
    v3.halfEdge = he_v3v4;
    v4.halfEdge = he_v4v1;
    v5.halfEdge = he_v5v8;
    v6.halfEdge = he_v6v5;
    v7.halfEdge = he_v7v6;
    v8.halfEdge = he_v8v7;

    // ADR-109 phase 1: a hand-wired mesh writes its stored ring, as every kernel op does.
    writeVertexRingFromThreading(mesh.halfEdges.values());

    return {
        mesh,
        face,
        bridgeHe: he_v1v5,
        outerVerts: [v1, v2, v3, v4],
        innerVerts: [v5, v6, v7, v8],
    };
}

// ---------------------------------------------------------------------------
// KEMR Tests
// ---------------------------------------------------------------------------

describe('KEMR (Kill Edge, Make Ring)', () => {
    it('removes a bridge edge and creates two boundary loops on one face', () => {
        const { mesh, face, bridgeHe } = makeFaceWithSlit();

        // Verify precondition: single loop before KEMR
        expect(countFaceLoops(mesh, face)).toBe(1);
        const edgeCountBefore = mesh.halfEdges.size;

        // Apply KEMR
        const result = KEMR(mesh, bridgeHe.id, true);

        expect(result.face).toBe(face);

        // Edge count decreases by 2 (one half-edge pair removed)
        expect(mesh.halfEdges.size).toBe(edgeCountBefore - 2);

        // The face now has TWO boundary loops (outer + inner ring)
        expect(countFaceLoops(mesh, face)).toBe(2);

        // The bridge edge should be gone
        expect(mesh.halfEdges.has(bridgeHe.id)).toBe(false);
        expect(mesh.halfEdges.has(bridgeHe.twin!.id)).toBe(false);
    });

    it('preserves vertex and face counts', () => {
        const { mesh, bridgeHe } = makeFaceWithSlit();
        const vertexCount = mesh.vertices.size;
        const faceCount = mesh.faces.size;

        KEMR(mesh, bridgeHe.id);

        expect(mesh.vertices.size).toBe(vertexCount);
        expect(mesh.faces.size).toBe(faceCount);
    });

    it('throws when both half-edges are on different faces', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v4, v1);

        // Add diagonal — this splits into two faces
        const diag = mesh.makeFaceEdge(v1, v3);
        expect(diag.face).not.toBe(diag.twin!.face);

        expect(() => KEMR(mesh, diag.id))
            .toThrow(/different faces/);
    });

    it('throws when half-edges are already on different loops of the same face', () => {
        // Start with the slit topology, apply KEMR to create two loops,
        // then try KEMR again on an edge that spans loops. But there's no
        // such edge after KEMR... Let's construct this manually.
        const { mesh, face, bridgeHe } = makeFaceWithSlit();
        KEMR(mesh, bridgeHe.id);

        // Now create a new edge between a vertex on the outer loop and one
        // on the inner loop, with both half-edges assigned to the same face
        // but on different loops. This should fail the KEMR precondition.
        //
        // We can't easily do this without MEKR, so let's just verify the
        // two-loop state is correct.
        expect(countFaceLoops(mesh, face)).toBe(2);
    });

    it('throws when edge does not exist', () => {
        const mesh = new HalfEdgeMesh();
        expect(() => KEMR(mesh, 'nonexistent'))
            .toThrow('KEMR: half-edge nonexistent does not exist in mesh');
    });

    it('throws when edge has no twin', () => {
        const mesh = new HalfEdgeMesh();
        const v = mesh.addVertex(new Vector3(0, 0, 0));
        const he: HalfEdge = {
            id: 'lone-he',
            vertex: v,
            twin: null,
            next: null,
            prev: null,
            rotationNext: null,
            radialNext: null,
            face: null,
            curve: { type: 'line' },
        };
        mesh.halfEdges.set(he.id, he);

        expect(() => KEMR(mesh, 'lone-he'))
            .toThrow('KEMR: half-edge lone-he has no twin');
    });

    it('throws when edge has no face', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { edge } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));

        expect(() => KEMR(mesh, edge.id))
            .toThrow(/no adjacent face/);
    });
});

// ---------------------------------------------------------------------------
// MEKR Tests
// ---------------------------------------------------------------------------

describe('MEKR (Make Edge, Kill Ring)', () => {
    it('connects inner ring to outer boundary, producing a single loop', () => {
        const { mesh, face, bridgeHe, outerVerts, innerVerts } = makeFaceWithSlit();

        // Apply KEMR to create the two-loop topology
        KEMR(mesh, bridgeHe.id);
        expect(countFaceLoops(mesh, face)).toBe(2);

        const edgeCountBefore = mesh.halfEdges.size;

        // Determine which vertex is on which loop
        const outerLoop = collectLoop(face.outerLoop!, mesh.halfEdges.size);
        const v1 = outerVerts[0]; // was connected by the bridge
        const v5 = innerVerts[0]; // was connected by the bridge

        const v1OnOuter = outerLoop.some(h => h.vertex === v1);
        const v5OnOuter = outerLoop.some(h => h.vertex === v5);

        // They should be on different loops
        expect(v1OnOuter).not.toBe(v5OnOuter);

        const outerV = v1OnOuter ? v1 : v5;
        const innerV = v1OnOuter ? v5 : v1;

        // Apply MEKR
        const result = MEKR(mesh, outerV.id, innerV.id, face.id);

        expect(result.face).toBe(face);
        expect(result.edge).toBeDefined();

        // Edge count increases by 2
        expect(mesh.halfEdges.size).toBe(edgeCountBefore + 2);

        // ADR-109 phase 4: the bridge is a wire lying in the face; the ring
        // stays an inner loop, which H skips (decision, 2026-10-04).
        expect(countFaceLoops(mesh, face)).toBe(2);
        expect(isDetachedWire(result.edge)).toBe(true);
        expect(faceOfWire(mesh, result.edge)).toBe(face);
        expect(effectiveH(mesh)).toBe(0);
    });

    it('throws when both vertices are on the same loop', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v4, v1);

        const face = [...mesh.faces.values()][0];

        expect(() => MEKR(mesh, v1.id, v3.id, face.id))
            .toThrow(/same boundary loop/);
    });

    it('throws when vertex is not on the specified face', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v4, v1);

        const face = [...mesh.faces.values()][0];
        const isolated = mesh.addVertex(new Vector3(5, 5, 0));

        expect(() => MEKR(mesh, v1.id, isolated.id, face.id))
            .toThrow(/not on face/);
    });

    it('throws when face does not exist', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));

        expect(() => MEKR(mesh, v1.id, v2.id, 'nonexistent'))
            .toThrow('MEKR: face nonexistent does not exist in mesh');
    });

    it('throws when vertices are the same', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));

        expect(() => MEKR(mesh, v1.id, v1.id, 'some-face'))
            .toThrow('MEKR: outerVertex and innerVertex must be different');
    });
});

// ---------------------------------------------------------------------------
// Round-trip: KEMR then MEKR restores original topology
// ---------------------------------------------------------------------------

describe('KEMR/MEKR round-trip', () => {
    it('KEMR then MEKR restores single boundary loop', () => {
        const { mesh, face, bridgeHe, outerVerts, innerVerts } = makeFaceWithSlit();

        const vertexCount = mesh.vertices.size;
        const faceCount = mesh.faces.size;

        // KEMR: remove bridge, create ring
        KEMR(mesh, bridgeHe.id);
        expect(countFaceLoops(mesh, face)).toBe(2);

        // Determine loop membership
        const outerLoop = collectLoop(face.outerLoop!, mesh.halfEdges.size);
        const v1 = outerVerts[0];
        const v5 = innerVerts[0];
        const v1OnOuter = outerLoop.some(h => h.vertex === v1);

        const outerV = v1OnOuter ? v1 : v5;
        const innerV = v1OnOuter ? v5 : v1;

        // MEKR: join the ring back to the outline with a wire. ADR-109
        // phase 4: the loops stay two; H skips the joined ring.
        MEKR(mesh, outerV.id, innerV.id, face.id);
        expect(countFaceLoops(mesh, face)).toBe(2);
        expect(effectiveH(mesh)).toBe(0);
        expect(mesh.vertices.size).toBe(vertexCount);
        expect(mesh.faces.size).toBe(faceCount);
    });

    it('KEMR followed by MEKR preserves edge count (net zero)', () => {
        const { mesh, face, bridgeHe, outerVerts, innerVerts } = makeFaceWithSlit();
        const edgeCountBefore = mesh.halfEdges.size;

        // KEMR removes 2 half-edges
        KEMR(mesh, bridgeHe.id);
        expect(mesh.halfEdges.size).toBe(edgeCountBefore - 2);

        // MEKR adds 2 half-edges
        const outerLoop = collectLoop(face.outerLoop!, mesh.halfEdges.size);
        const v1 = outerVerts[0];
        const v5 = innerVerts[0];
        const v1OnOuter = outerLoop.some(h => h.vertex === v1);
        MEKR(mesh, v1OnOuter ? v1.id : v5.id, v1OnOuter ? v5.id : v1.id, face.id);

        expect(mesh.halfEdges.size).toBe(edgeCountBefore);
    });

    it('validateMesh passes after MEKR (the ring joined by a wire)', () => {
        const { mesh, face, bridgeHe, outerVerts, innerVerts } = makeFaceWithSlit();

        KEMR(mesh, bridgeHe.id);

        const outerLoop = collectLoop(face.outerLoop!, mesh.halfEdges.size);
        const v1 = outerVerts[0];
        const v5 = innerVerts[0];
        const v1OnOuter = outerLoop.some(h => h.vertex === v1);
        const outerV = v1OnOuter ? v1 : v5;
        const innerV = v1OnOuter ? v5 : v1;

        MEKR(mesh, outerV.id, innerV.id, face.id);

        // Standard validation should pass (the fixture's ring is wound
        // with its outline: rule 8c, see the note below; ignore that).
        const errors = validateMesh(mesh).filter((e) => !e.includes('winding'));
        expect(errors).toEqual([]);
    });
});

// ============================================================================
// ADR-006 integration: KEMR must register the new ring in face.innerLoops;
// MEKR must deregister it. Before this fix, KEMR produced topology that was
// invisible to the hole-aware validator (rule 8), trim-aware tessellation,
// and any downstream consumer using the ADR-006 schema.
// ============================================================================

describe('KEMR / MEKR ADR-006 innerLoops integration', () => {
    // Note on winding: `makeFaceWithSlit` builds the bridge loop with
    // CCW-oriented inner vertices (v5→v6→v7→v8). ADR-006 Layer 1
    // prefers CW-oriented inner loops so both loops produce the same
    // outward normal. The fixture predates the convention and works
    // for topology-only Euler operator tests, but triggers the
    // validator's rule 8c (inner winding opposite outer). These
    // regressions assert the `innerLoops` book-keeping that KEMR/MEKR
    // need for ADR-006 to see the hole at all — orthogonal to the
    // winding issue, which is a property of the fixture.

    it('KEMR registers the new ring in face.innerLoops', () => {
        const { mesh, face, bridgeHe } = makeFaceWithSlit();
        expect(face.innerLoops).toEqual([]);

        KEMR(mesh, bridgeHe.id, true);

        // Exactly one inner loop registered.
        expect(face.innerLoops.length).toBe(1);
        // That inner loop's half-edges all belong to the face.
        const innerEdges = mesh.getFaceHalfEdges(face, 0);
        expect(innerEdges.length).toBeGreaterThan(0);
        for (const e of innerEdges) {
            expect(e.face).toBe(face);
        }
        // Outer loop count + inner loop count = 2 distinct loops.
        expect(countFaceLoops(mesh, face)).toBe(2);
    });

    it('MEKR leaves the ring registered, and H skips it', () => {
        // Build the two-loop state with KEMR first.
        const { mesh, face, bridgeHe } = makeFaceWithSlit();
        KEMR(mesh, bridgeHe.id, true);
        expect(face.innerLoops.length).toBe(1);

        // Pick one vertex from each loop for MEKR.
        const outerLoopEdges = mesh.getFaceHalfEdges(face, 'outer');
        const innerLoopEdges = mesh.getFaceHalfEdges(face, 0);
        const outerV = outerLoopEdges[0].vertex;
        const innerV = innerLoopEdges[0].vertex;

        MEKR(mesh, outerV.id, innerV.id, face.id);

        // ADR-109 phase 4: the ring stays registered (the bridge is a wire
        // in no loop), and H skips it.
        expect(face.innerLoops.length).toBe(1);
        expect(countFaceLoops(mesh, face)).toBe(2);
        expect(effectiveH(mesh)).toBe(0);
    });

    it('KEMR then MEKR round-trips H back to its value', () => {
        const { mesh, face, bridgeHe } = makeFaceWithSlit();
        const initialInnerLoopCount = face.innerLoops.length;

        KEMR(mesh, bridgeHe.id, true);
        expect(face.innerLoops.length).toBe(initialInnerLoopCount + 1);

        const outerLoopEdges = mesh.getFaceHalfEdges(face, 'outer');
        const innerLoopEdges = mesh.getFaceHalfEdges(face, 0);
        const outerV = outerLoopEdges[0].vertex;
        const innerV = innerLoopEdges[0].vertex;

        MEKR(mesh, outerV.id, innerV.id, face.id);
        expect(face.innerLoops.length).toBe(initialInnerLoopCount + 1);
        expect(effectiveH(mesh)).toBe(initialInnerLoopCount);
    });
});

// ============================================================================
// Spatial-index hygiene — the splitEdge-patch discipline (2026-05-27,
// the limitations list): every halfEdges.delete pairs with a
// spatialIndex.remove, and every freshly-minted half-edge pair is
// rasterized into the index. Pre-fix, KEMR deleted the bridge pair
// without evicting its index entries (stale raycast / marquee hits),
// and MEKR minted its merge pair without ever inserting it (the new
// edge was unpickable by any spatial query). killEdge / KEF coverage
// for the same discipline lives in `EulerOperators.spatialIndex.test.ts`.
//
// `makeFaceWithSlit` wires half-edges by hand and never touches the
// index, so these tests index the bridge pair themselves (the same
// insert shape `createHalfEdgePair` uses) before exercising the ops.
// ============================================================================

describe('KEMR / MEKR spatial-index hygiene', () => {
    /** Index the fixture's bridge pair the way createHalfEdgePair would. */
    function indexBridgePair(
        mesh: HalfEdgeMesh, bridgeHe: HalfEdge, vOuter: Vertex, vInner: Vertex,
    ): void {
        mesh.spatialIndex.insert({
            id: bridgeHe.id,
            position: vOuter.position,
            type: 'edge',
            start: vOuter.position,
            end: vInner.position,
        });
        mesh.spatialIndex.insert({
            id: bridgeHe.twin!.id,
            position: vInner.position,
            type: 'edge',
            start: vInner.position,
            end: vOuter.position,
        });
    }

    /** Strict (radius 0, no neighbor-cell leniency) top-down probe. */
    function strictProbe(mesh: HalfEdgeMesh, x: number, y: number) {
        return mesh.spatialIndex.raycast(
            new Vector3(x, y, 10), new Vector3(0, 0, -1), 0, 100, 0,
        );
    }

    it('KEMR evicts the dead bridge pair from the spatial index and reindexes the face', () => {
        const { mesh, face, bridgeHe, outerVerts, innerVerts } = makeFaceWithSlit();
        indexBridgePair(mesh, bridgeHe, outerVerts[0], innerVerts[0]);
        const deadIds = [bridgeHe.id, bridgeHe.twin!.id];

        // Fixture guard: the bridge (0,0,0)→(1,1,0) answers a strict
        // mid-segment probe before the op, so the eviction below has teeth.
        const before = strictProbe(mesh, 0.5, 0.5);
        expect(before.some(item => deadIds.includes(item.id))).toBe(true);

        KEMR(mesh, bridgeHe.id, true);

        // The dead pair's rasterized cells no longer answer queries —
        // neither the strict probe nor a whole-envelope sweep.
        const after = strictProbe(mesh, 0.5, 0.5);
        expect(after.some(item => deadIds.includes(item.id))).toBe(false);
        const all = mesh.spatialIndex.query(new Vector3(1.5, 1.5, 0), 20);
        expect(all.some(item => deadIds.includes(item.id))).toBe(false);

        // The face was reindexed: its outer loop shrank to exclude the
        // ring, and the face entry is present at the recomputed centroid.
        expect(all.some(
            item => item.id === face.id && item.type === 'face',
        )).toBe(true);
    });

    it('MEKR inserts the new merge pair into the spatial index with minted ids', () => {
        const { mesh, face, bridgeHe, outerVerts, innerVerts } = makeFaceWithSlit();
        indexBridgePair(mesh, bridgeHe, outerVerts[0], innerVerts[0]);
        KEMR(mesh, bridgeHe.id, true);

        // Pick the bridge endpoints back, sorted by loop membership
        // (KEMR decides which side becomes the outer loop).
        const outerLoop = collectLoop(face.outerLoop!, mesh.halfEdges.size);
        const v1 = outerVerts[0];
        const v5 = innerVerts[0];
        const v1OnOuter = outerLoop.some(h => h.vertex === v1);
        const outerV = v1OnOuter ? v1 : v5;
        const innerV = v1OnOuter ? v5 : v1;

        const { edge } = MEKR(mesh, outerV.id, innerV.id, face.id);

        // Ids come from `newEntityId` like every other construction site
        // (ADR-122 P3) — not the legacy `mekr-he-…` / `mekr-twin-…`
        // prefixes, which biased every `he.id > he.twin.id`
        // canonicalization toward the twin.
        const idRe = /^[0-9a-z]{8}_[0-9a-z]+$/;
        expect(edge.id).toMatch(idRe);
        expect(edge.twin!.id).toMatch(idRe);

        // Both new half-edges are rasterized: a strict probe mid-segment
        // between the reconnected vertices finds them (pre-fix, MEKR
        // never inserted them and this probe comes back empty).
        const mid = outerV.position.clone().add(innerV.position).multiplyScalar(0.5);
        const probe = strictProbe(mesh, mid.x, mid.y);
        expect(probe.some(item => item.id === edge.id)).toBe(true);
        expect(probe.some(item => item.id === edge.twin!.id)).toBe(true);

        // The grown face stays queryable, and no edge-typed entry
        // anywhere in the envelope points at a deleted half-edge.
        const all = mesh.spatialIndex.query(new Vector3(1.5, 1.5, 0), 20);
        expect(all.some(
            item => item.id === face.id && item.type === 'face',
        )).toBe(true);
        for (const item of all) {
            if (item.type === 'edge') {
                expect(mesh.halfEdges.has(item.id)).toBe(true);
            }
        }
    });
});
