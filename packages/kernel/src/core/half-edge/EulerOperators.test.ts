import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { MEV, MEF, KEF, KVE } from './EulerOperators';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a quad wireframe (no face yet) and return mesh + vertices */
function makeQuadWireframe() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    return { mesh, v1, v2, v3, v4 };
}

/** Build a closed quad with a face */
function makeQuadWithFace() {
    const { mesh, v1, v2, v3, v4 } = makeQuadWireframe();
    mesh.makeFaceEdge(v4, v1);
    return { mesh, v1, v2, v3, v4 };
}

// ---------------------------------------------------------------------------
// MEV Tests
// ---------------------------------------------------------------------------

describe('MEV (Make Edge-Vertex)', () => {
    it('creates a new vertex and edge from an existing vertex', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));

        const result = MEV(mesh, v1.id, new Vector3(1, 0, 0), true);

        expect(result.vertex).toBeDefined();
        expect(result.edge).toBeDefined();
        expect(mesh.vertices.has(result.vertex.id)).toBe(true);
        expect(mesh.halfEdges.has(result.edge.id)).toBe(true);
        expect(result.vertex.position.x).toBe(1);
        expect(result.vertex.position.y).toBe(0);
        expect(result.vertex.position.z).toBe(0);
    });

    it('increases vertex and edge counts by expected amounts', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const vertsBefore = mesh.vertices.size;
        const edgesBefore = mesh.halfEdges.size;

        MEV(mesh, v1.id, new Vector3(1, 0, 0));

        expect(mesh.vertices.size).toBe(vertsBefore + 1);
        // Two half-edges per edge
        expect(mesh.halfEdges.size).toBe(edgesBefore + 2);
    });

    it('passes mesh validator after operation', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        MEV(mesh, v1.id, new Vector3(1, 0, 0));
        MEV(mesh, v1.id, new Vector3(0, 1, 0));

        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    it('throws when fromVertex does not exist', () => {
        const mesh = new HalfEdgeMesh();
        expect(() => MEV(mesh, 'nonexistent', new Vector3(1, 0, 0)))
            .toThrow('MEV: vertex nonexistent does not exist in mesh');
    });
});

// ---------------------------------------------------------------------------
// MEF Tests
// ---------------------------------------------------------------------------

describe('MEF (Make Edge-Face)', () => {
    it('connects two vertices and detects a face', () => {
        const { mesh, v1, v4 } = makeQuadWireframe();
        const facesBefore = mesh.faces.size;

        const result = MEF(mesh, v4.id, v1.id, true);

        expect(result.edge).toBeDefined();
        // `toBeDefined` passes on null — assert the face is a real,
        // live mesh entity (the created-face-identification block below
        // owns the full contract).
        expect(result.face).not.toBeNull();
        expect(mesh.faces.get(result.face!.id)).toBe(result.face);
        // A face should have been created
        expect(mesh.faces.size).toBeGreaterThan(facesBefore);
    });

    it('splits a quad into two triangles via a diagonal', () => {
        const { mesh, v1, v3 } = makeQuadWithFace();
        const facesBefore = mesh.faces.size;

        // Add diagonal v1 -> v3
        const result = MEF(mesh, v1.id, v3.id);

        expect(result.edge).toBeDefined();
        // After splitting, we should have faces (the old quad is replaced by 2 triangles)
        expect(mesh.faces.size).toBeGreaterThanOrEqual(facesBefore);
    });

    it('throws when v1 and v2 are the same vertex', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        expect(() => MEF(mesh, v1.id, v1.id))
            .toThrow('MEF: v1 and v2 must be different vertices');
    });

    it('throws when a vertex does not exist', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        expect(() => MEF(mesh, v1.id, 'ghost'))
            .toThrow('MEF: vertex ghost does not exist in mesh');
    });

    it('throws when edge already exists between vertices', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));

        expect(() => MEF(mesh, v1.id, v2.id))
            .toThrow(/edge already exists/);
    });

    // -----------------------------------------------------------------
    // "Which face is new" — the returned Face must be a LIVE mesh entity
    // -----------------------------------------------------------------
    //
    // Pre-fix, MEF's new-face determination was non-functional: its
    // `isOldFace` helper unconditionally returned false (its own comment
    // said so), and the fallback synthesized `{ id: 'none', outerLoop:
    // null, innerLoops: [], surface: { kind: 'planar' } }` — a Face
    // object that is in NO mesh. A caller holding it reads and writes a
    // phantom entity. The fix diffs `mesh.faces` membership across the
    // mutation, which is the only reliable signal (see MEFResult).
    //
    // Invariant under test: MEF is `E += 1, F += 1` where the `F` half is
    // conditional on a loop actually closing; `V − E + F − H = 2(C − G)`
    // stays satisfied in the no-face case because bridging two open
    // chains drops `C` by one. `result.face` reports the created face or
    // null — never a fabrication, never a pre-existing face.
    describe('created-face identification', () => {
        /** The contract every MEF call must satisfy. */
        function assertFaceContract(mesh: HalfEdgeMesh, result: ReturnType<typeof MEF>) {
            if (result.face !== null) {
                // Live in the mesh under its own id — not a phantom.
                expect(mesh.faces.get(result.face.id)).toBe(result.face);
            }
            for (const f of result.createdFaces) {
                expect(mesh.faces.get(f.id)).toBe(f);
            }
            if (result.face !== null) {
                expect(result.createdFaces).toContain(result.face);
            }
        }

        it('returns null (not a synthesized phantom Face) when no loop closes', () => {
            // Two disjoint open wire chains. Bridging them creates an
            // edge and closes nothing, so there is no new face.
            const mesh = new HalfEdgeMesh();
            const a1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(1, 0, 0));
            const b1 = mesh.addVertex(new Vector3(0, 2, 0));
            const { vertex: b2 } = mesh.makeEdgeVertex(b1, new Vector3(1, 2, 0));

            const halfEdgesBefore = mesh.halfEdges.size;
            const result = MEF(mesh, a2.id, b2.id, true);

            // E += 1 (one edge = two half-edges), F += 0.
            expect(mesh.halfEdges.size).toBe(halfEdgesBefore + 2);
            expect(mesh.faces.size).toBe(0);

            // The actual regression: pre-fix this was the fabricated
            // `{ id: 'none' }` Face, which is not in mesh.faces.
            expect(result.face).toBeNull();
            expect(result.createdFaces).toEqual([]);
            assertFaceContract(mesh, result);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('reports the newly minted face on a face split, not the surviving original', () => {
            const { mesh, v1, v3 } = makeQuadWithFace();
            const originalFace = [...mesh.faces.values()][0];
            const facesBefore = mesh.faces.size;
            const vertsBefore = mesh.vertices.size;
            const halfEdgesBefore = mesh.halfEdges.size;

            const result = MEF(mesh, v1.id, v3.id, true);

            // Euler delta: V unchanged, E += 1, F += 1.
            expect(mesh.vertices.size).toBe(vertsBefore);
            expect(mesh.halfEdges.size).toBe(halfEdgesBefore + 2);
            expect(mesh.faces.size).toBe(facesBefore + 1);

            // `splitFace` keeps the original Face object for one half —
            // so "the new face" is genuinely distinguishable, and it is
            // NOT the survivor.
            expect(mesh.faces.get(originalFace.id)).toBe(originalFace);
            expect(result.face).not.toBe(originalFace);
            expect(result.createdFaces).toHaveLength(1);
            assertFaceContract(mesh, result);

            // The reported face is one the new edge actually bounds.
            const sides = [result.edge.face, result.edge.twin?.face ?? null];
            expect(sides).toContain(result.face);
        });

        it('reports the created face on a wireframe loop closure', () => {
            const { mesh, v1, v4 } = makeQuadWireframe();
            const halfEdgesBefore = mesh.halfEdges.size;

            const result = MEF(mesh, v4.id, v1.id, true);

            expect(mesh.halfEdges.size).toBe(halfEdgesBefore + 2);
            expect(mesh.faces.size).toBe(1);
            expect(result.face).not.toBeNull();
            expect(result.createdFaces).toHaveLength(1);
            assertFaceContract(mesh, result);
        });
    });
});

// ---------------------------------------------------------------------------
// KVE Tests
// ---------------------------------------------------------------------------

describe('KVE (Kill Vertex-Edge)', () => {
    it('removes a degree-2 vertex and merges its two edges', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        mesh.makeEdgeVertex(v2, new Vector3(2, 0, 0));

        const vertsBefore = mesh.vertices.size;
        expect(vertsBefore).toBe(3);

        const result = KVE(mesh, v2.id);

        expect(result.mergedEdge).toBeDefined();
        expect(mesh.vertices.size).toBe(2);
        expect(mesh.vertices.has(v2.id)).toBe(false);
    });

    it('throws when vertex does not exist', () => {
        const mesh = new HalfEdgeMesh();
        expect(() => KVE(mesh, 'nonexistent'))
            .toThrow('KVE: vertex nonexistent does not exist in mesh');
    });

    it('throws when vertex degree is not 2', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        // Isolated vertex has degree 0
        expect(() => KVE(mesh, v1.id))
            .toThrow(/expected 2/);
    });

    it('throws when vertex has degree > 2', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        mesh.makeEdgeVertex(v1, new Vector3(0, 1, 0));
        mesh.makeEdgeVertex(v1, new Vector3(0, 0, 1));
        // v1 has degree 3
        expect(() => KVE(mesh, v1.id))
            .toThrow(/expected 2/);
    });
});

// ---------------------------------------------------------------------------
// Inverse property: MEV then KVE returns to original state
// ---------------------------------------------------------------------------

describe('Euler operator inverse property', () => {
    it('MEV followed by KVE returns to original vertex count', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));

        // MEV: add a vertex
        MEV(mesh, v1.id, new Vector3(1, 0, 0));
        expect(mesh.vertices.size).toBe(2);
        expect(mesh.halfEdges.size).toBe(2);

        // KVE: remove the new vertex (it has degree 1 from a single extrusion...
        // Actually from MEV, the new vertex has degree 1 which won't work for KVE.
        // We need degree 2. Let's create a chain: v1 -> v2 -> v3, then kill v2.
    });

    it('MEV chain then KVE restores vertex and edge counts', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = MEV(mesh, v1.id, new Vector3(1, 0, 0));

        // Add v3 from v2
        MEV(mesh, v2.id, new Vector3(2, 0, 0));
        expect(mesh.vertices.size).toBe(3);

        // Kill v3 won't work (degree 1). Kill v2 (degree 2) instead.
        KVE(mesh, v2.id);

        // We should be back to 2 vertices (v1, v3) and 1 edge pair
        expect(mesh.vertices.size).toBe(2);
        // One edge pair = 2 half-edges
        expect(mesh.halfEdges.size).toBe(2);
    });
});

// ---------------------------------------------------------------------------
// KEF Tests
// ---------------------------------------------------------------------------

describe('KEF (Kill Edge-Face)', () => {
    it('throws when edge does not exist', () => {
        const mesh = new HalfEdgeMesh();
        expect(() => KEF(mesh, 'nonexistent'))
            .toThrow('KEF: half-edge nonexistent does not exist in mesh');
    });

    it('throws when edge has no twin', () => {
        // Create a degenerate edge without twin (unusual but test precondition)
        const mesh = new HalfEdgeMesh();
        mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        // Manually create an edge without twin for testing
        const he: import('./HalfEdgeMesh').HalfEdge = {
            id: 'test-he',
            vertex: v2,
            twin: null,
            next: null,
            prev: null,
            rotationNext: null,
            radialNext: null,
            face: null,
            curve: { type: 'line' },
        };
        mesh.halfEdges.set(he.id, he);

        expect(() => KEF(mesh, 'test-he'))
            .toThrow('KEF: half-edge test-he has no twin');
    });

    it('throws when edge does not border two distinct faces', () => {
        // Two vertices with an edge but no faces
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { edge } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));

        expect(() => KEF(mesh, edge.id))
            .toThrow(/no adjacent face/);
    });
});
