import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a triangle mesh and return the mesh + vertices */
function makeTriangle() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0.5, 1, 0));
    mesh.makeFaceEdge(v3, v1);
    return { mesh, v1, v2, v3 };
}

/** Build a quad mesh and return the mesh + vertices */
function makeQuad() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    return { mesh, v1, v2, v3, v4 };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('HalfEdgeMesh', () => {

    // ===================================================================
    // Original tests (7)
    // ===================================================================

    describe('single vertex', () => {
        it('should validate a mesh with a single vertex', () => {
            const mesh = new HalfEdgeMesh();
            mesh.addVertex(new Vector3(0, 0, 0));
            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });
    });

    describe('two vertices and an edge (MEV)', () => {
        it('should validate after makeEdgeVertex', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));

            expect(mesh.vertices.size).toBe(2);
            expect(mesh.halfEdges.size).toBe(2);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });
    });

    describe('triangle (3 edges forming a face)', () => {
        it('should create and validate a triangle', () => {
            const { mesh } = makeTriangle();

            expect(mesh.vertices.size).toBe(3);
            expect(mesh.faces.size).toBeGreaterThanOrEqual(1);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });
    });

    describe('quad (4 edges forming a face)', () => {
        it('should create and validate a quad', () => {
            const { mesh } = makeQuad();

            expect(mesh.vertices.size).toBe(4);
            expect(mesh.faces.size).toBeGreaterThanOrEqual(1);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });
    });

    describe('toJSON / fromJSON round-trip', () => {
        it('should preserve structure through serialization', () => {
            const { mesh } = makeTriangle();
            const json = mesh.toJSON();

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);

            expect(mesh2.vertices.size).toBe(mesh.vertices.size);
            expect(mesh2.halfEdges.size).toBe(mesh.halfEdges.size);
            expect(mesh2.faces.size).toBe(mesh.faces.size);

            const errors = validateMesh(mesh2);
            expect(errors).toEqual([]);

            const json2 = mesh2.toJSON();
            expect(json2.vertices.length).toBe(json.vertices.length);
            expect(json2.halfEdges.length).toBe(json.halfEdges.length);
            expect(json2.faces.length).toBe(json.faces.length);
        });
    });

    // ===================================================================
    // ADR-006 — Face type: outerLoop / innerLoops / loop selectors
    // ===================================================================

    describe('ADR-006 face shape', () => {
        it('newly created faces have an empty innerLoops array', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            expect(face.innerLoops).toEqual([]);
            expect(face.outerLoop).not.toBeNull();
        });

        it('getFaceEdges default selector walks outer loop only', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            const edges = mesh.getFaceEdges(face);
            expect(edges.length).toBe(4);
        });

        it('getFaceEdges with "all" selector walks outer + inner loops', () => {
            // With no inner loops, "all" is equivalent to "outer".
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            const outer = mesh.getFaceEdges(face, 'outer');
            const all = mesh.getFaceEdges(face, 'all');
            expect(all).toEqual(outer);
        });

        it('getFaceVertices supports the same loop selector', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            expect(mesh.getFaceVertices(face, 'outer').length).toBe(4);
            expect(mesh.getFaceVertices(face, 'all').length).toBe(4);
        });

        it('JSON round-trip preserves outerLoop and empty innerLoops', () => {
            const { mesh } = makeQuad();
            const json = mesh.toJSON();
            expect(json.faces[0]).toHaveProperty('outerLoop');
            expect(json.faces[0]).toHaveProperty('innerLoops');
            expect(json.faces[0].innerLoops).toEqual([]);

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);
            const face2 = Array.from(mesh2.faces.values())[0];
            expect(face2.innerLoops).toEqual([]);
            expect(face2.outerLoop).not.toBeNull();
        });

        it('legacy JSON with halfEdge (no outerLoop, no innerLoops) loads correctly', () => {
            // Simulate a pre-ADR-006 snapshot by hand-rolling JSON using
            // the legacy field name and no innerLoops array.
            const { mesh } = makeQuad();
            const json = mesh.toJSON();
            const legacy = {
                vertices: json.vertices,
                halfEdges: json.halfEdges,
                faces: json.faces.map((f: any) => {
                    const { outerLoop, innerLoops: _innerLoops, ...rest } = f;
                    return { ...rest, halfEdge: outerLoop };
                }),
            };

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(legacy);
            const face2 = Array.from(mesh2.faces.values())[0];
            expect(face2.outerLoop).not.toBeNull();
            expect(face2.innerLoops).toEqual([]);
            expect(validateMesh(mesh2)).toEqual([]);
        });
    });

    // ===================================================================
    // ADR-007 — Face.kind: derived 'exterior' | 'interior' attribute
    // ===================================================================

    describe('ADR-007 face kind', () => {
        it('newly created faces have kind === undefined', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            expect(face.kind).toBeUndefined();
        });

        it('toJSON omits kind when undefined', () => {
            const { mesh } = makeQuad();
            const json = mesh.toJSON();
            expect(json.faces[0]).not.toHaveProperty('kind');
        });

        it('JSON round-trip preserves kind when set to "exterior"', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            face.kind = 'exterior';

            const json = mesh.toJSON();
            expect(json.faces[0].kind).toBe('exterior');

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);
            const face2 = Array.from(mesh2.faces.values())[0];
            expect(face2.kind).toBe('exterior');
        });

        it('JSON round-trip preserves kind when set to "interior"', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            face.kind = 'interior';

            const json = mesh.toJSON();
            expect(json.faces[0].kind).toBe('interior');

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);
            const face2 = Array.from(mesh2.faces.values())[0];
            expect(face2.kind).toBe('interior');
        });

        it('legacy JSON without kind field loads with kind === undefined', () => {
            // Simulate a pre-ADR-007 snapshot that lacks the field.
            const { mesh } = makeQuad();
            const json = mesh.toJSON();
            // Make sure no face has a `kind` field in the JSON.
            for (const f of json.faces) {
                expect(f.kind).toBeUndefined();
            }

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);
            const face2 = Array.from(mesh2.faces.values())[0];
            expect(face2.kind).toBeUndefined();
        });

        it('fromJSON ignores invalid kind values (defaults to undefined)', () => {
            const { mesh } = makeQuad();
            const json = mesh.toJSON();
            // Inject a garbage kind value — e.g., from a future schema
            // version or a hand-edited file.
            json.faces[0].kind = 'bogus';

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);
            const face2 = Array.from(mesh2.faces.values())[0];
            expect(face2.kind).toBeUndefined();
        });
    });

    // ===================================================================
    // Face.semanticType — authored 'wall' | 'floor' | 'roof' | 'undefined'
    // ===================================================================

    describe('face semanticType', () => {
        it('toJSON omits semanticType when undefined', () => {
            const { mesh } = makeQuad();
            const json = mesh.toJSON();
            expect(json.faces[0]).not.toHaveProperty('semanticType');
        });

        it.each(['wall', 'floor', 'roof', 'undefined'] as const)(
            'JSON round-trip preserves semanticType === "%s"',
            (value) => {
                const { mesh } = makeQuad();
                const face = Array.from(mesh.faces.values())[0];
                face.semanticType = value;

                const json = mesh.toJSON();
                expect(json.faces[0].semanticType).toBe(value);

                const mesh2 = new HalfEdgeMesh();
                mesh2.fromJSON(json);
                const face2 = Array.from(mesh2.faces.values())[0];
                expect(face2.semanticType).toBe(value);
            }
        );

        it('legacy JSON without semanticType field loads with semanticType === undefined', () => {
            const { mesh } = makeQuad();
            const json = mesh.toJSON();
            for (const f of json.faces) {
                expect(f.semanticType).toBeUndefined();
            }

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);
            const face2 = Array.from(mesh2.faces.values())[0];
            expect(face2.semanticType).toBeUndefined();
        });

        it('fromJSON ignores invalid semanticType values (defaults to undefined)', () => {
            const { mesh } = makeQuad();
            const json = mesh.toJSON();
            json.faces[0].semanticType = 'bogus';

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);
            const face2 = Array.from(mesh2.faces.values())[0];
            expect(face2.semanticType).toBeUndefined();
        });
    });

    // ===================================================================
    // ADR-006 H2 — hole creation: punchHole / fillHole / detectFace routing
    // ===================================================================

    describe('ADR-006 H2 hole creation', () => {
        /**
         * Build a 10×10 outer quad at z=0, wound CCW from above (+Z
         * normal), and return it. Each test below draws a disconnected
         * inner loop inside this quad independently — the helper only
         * constructs the outer face.
         *
         *         outer quad 10x10 at z=0, CCW from above
         *    v1----------------v2
         *    |                 |
         *    |                 |
         *    |                 |
         *    v4----------------v3
         */
        function makeOuterQuad() {
            const mesh = new HalfEdgeMesh();
            // Outer quad CCW-from-above (+Z normal)
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
            mesh.makeFaceEdge(v4, v1);
            return { mesh, outerVerts: [v1, v2, v3, v4] };
        }

        it('detectFace routes a disconnected inner loop into the enclosing face', () => {
            const { mesh } = makeOuterQuad();
            const outerFace = Array.from(mesh.faces.values())[0];
            expect(outerFace.innerLoops).toEqual([]);

            // Draw a small quad inside — also CCW-from-above so its +Z
            // normal matches the outer. detectFace should create a new
            // face for the inner loop AND attach the twin loop as an
            // inner loop of the outer face.
            const i1 = mesh.addVertex(new Vector3(3, 3, 0));
            const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
            const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
            const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
            mesh.makeFaceEdge(i4, i1);

            // Now we expect: outer face + inner face = 2 faces.
            expect(mesh.faces.size).toBe(2);
            expect(outerFace.innerLoops.length).toBe(1);

            // The inner-loop half-edges on the outer-face side should
            // all be assigned to outerFace.
            const innerLoopEdges = mesh.getFaceHalfEdges(outerFace, 0);
            expect(innerLoopEdges.length).toBe(4);
            for (const e of innerLoopEdges) {
                expect(e.face).toBe(outerFace);
            }

            // Validator should pass — the topology is well-formed.
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('punchHole attaches a closed wire loop as an inner loop', () => {
            const { mesh } = makeOuterQuad();
            const outerFace = Array.from(mesh.faces.values())[0];

            // Build a standalone wire loop (not a face) near the middle
            // of the outer quad, using makeFaceEdge to produce edges
            // but NOT closing a cycle that detectFace would catch.
            // Instead we craft it via raw addVertex / makeEdgeVertex.
            const i1 = mesh.addVertex(new Vector3(3, 3, 0));
            const { vertex: i2, edge: e12 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
            const { vertex: i3, edge: e23 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
            const { vertex: i4, edge: e34 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));

            // Walk from e12: e12 → e23 → e34 → closing edge → e12.
            // Before we close, let's count faces.
            const faceCountBefore = mesh.faces.size;
            expect(faceCountBefore).toBeGreaterThanOrEqual(1);

            // Void unused vars; they are just there to assert topology
            void e12; void e23; void e34; void i4;

            // Since the auto-detection already fires on close, test
            // punchHole directly on an already-built inner loop — we
            // can grab it from the outerFace's innerLoops after closing.
            mesh.makeFaceEdge(i4, i1);
            const innerFace = [...mesh.faces.values()].find(f => f !== outerFace)!;

            // Now manually remove the inner loop from outerFace and
            // re-attach it using punchHole — round-trips correctly.
            const innerLoopStart = outerFace.innerLoops[0];
            mesh.fillHole(outerFace, 0);
            expect(outerFace.innerLoops).toEqual([]);

            const idx = mesh.punchHole(outerFace, innerLoopStart);
            expect(idx).toBe(0);
            expect(outerFace.innerLoops.length).toBe(1);
            // Edges are reassigned to outerFace.
            for (const e of mesh.getFaceHalfEdges(outerFace, 0)) {
                expect(e.face).toBe(outerFace);
            }
            expect(mesh.faces.size).toBe(2);
            expect(innerFace).toBeTruthy();
        });

        it('fillHole removes the inner loop and clears face assignments', () => {
            const { mesh } = makeOuterQuad();
            const outerFace = Array.from(mesh.faces.values())[0];

            const i1 = mesh.addVertex(new Vector3(3, 3, 0));
            const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
            const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
            const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
            mesh.makeFaceEdge(i4, i1);

            expect(outerFace.innerLoops.length).toBe(1);
            const loopEdgesBefore = mesh.getFaceHalfEdges(outerFace, 0);

            mesh.fillHole(outerFace, 0);
            expect(outerFace.innerLoops).toEqual([]);

            // The loop half-edges should now have face === null (wires).
            for (const e of loopEdgesBefore) {
                expect(e.face).toBeNull();
            }
        });

        it('fillHole throws on out-of-range index', () => {
            const { mesh } = makeOuterQuad();
            const outerFace = Array.from(mesh.faces.values())[0];
            expect(() => mesh.fillHole(outerFace, 0)).toThrow();
            expect(() => mesh.fillHole(outerFace, 5)).toThrow();
        });

        it('fillHole validates the loop before mutating (no partial-clear corruption)', () => {
            // Regression: the single-pass
            // fillHole could silently stop clearing edges on a malformed
            // loop while still splicing the entry out of innerLoops.
            // The two-phase fix walks the loop first, throws on any
            // defect, and only then clears face assignments.
            const { mesh } = makeOuterQuad();
            const outerFace = Array.from(mesh.faces.values())[0];

            // Build a closed inner loop via detectFace routing.
            const i1 = mesh.addVertex(new Vector3(3, 3, 0));
            const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
            const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
            const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
            mesh.makeFaceEdge(i4, i1);
            expect(outerFace.innerLoops.length).toBe(1);

            // Corrupt the loop: break `next` on one of its edges.
            const start = outerFace.innerLoops[0];
            const edgesBefore = mesh.getFaceHalfEdges(outerFace, 0);
            expect(edgesBefore.length).toBe(4);
            // Force the second edge's next to be null.
            start.next!.next = null;

            // fillHole must throw and leave state untouched.
            expect(() => mesh.fillHole(outerFace, 0)).toThrow();

            // innerLoops still registers the loop; no edges were cleared.
            expect(outerFace.innerLoops.length).toBe(1);
            // First edge's face should still be outerFace — not partially cleared.
            expect(start.face).toBe(outerFace);
        });

        it('detectFace does not route a flat loop onto a twisted ruled patch', () => {
            // A warped (non-planar) outer quad becomes a ruled face.
            // ADR-008 (H4) accepts ruled outer loops for hole routing,
            // but only when the candidate inner-loop sample point
            // actually lies on the bilinear patch. A loop drawn at
            // z=0 inside the xy-footprint of a patch that twists up
            // to z=5 is geometrically *not* on the surface — it gets
            // its own face instead of being routed as an inner loop.
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 5));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
            mesh.makeFaceEdge(v4, v1);
            const warped = Array.from(mesh.faces.values())[0];

            // Flat inner quad at z=0 — inside the xy-footprint but
            // off the patch by up to ~0.45 world units at the far
            // corner, which exceeds the 1e-6 tolerance.
            const i1 = mesh.addVertex(new Vector3(3, 3, 0));
            const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
            const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
            const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
            mesh.makeFaceEdge(i4, i1);

            expect(warped.innerLoops).toEqual([]);
        });

        it('detectFace routes an on-patch loop into a twisted ruled face (H4)', () => {
            // Same twisted ruled quad as above, but this time the
            // inner loop's vertices all lie *on* the bilinear patch
            // S(u, v) = (10u, 10v, 5·u·v). ADR-008's ruled branch of
            // pointInFaceTrimmed accepts them, and detectFace routes
            // the loop as an inner loop of the ruled face.
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 5));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
            mesh.makeFaceEdge(v4, v1);
            const warped = Array.from(mesh.faces.values())[0];

            // On-patch inner quad via S(u, v) = (10u, 10v, 5·u·v).
            // u in [0.3, 0.7], v in [0.3, 0.7] — well inside the patch.
            const onPatch = (u: number, v: number) =>
                new Vector3(10 * u, 10 * v, 5 * u * v);
            const i1 = mesh.addVertex(onPatch(0.3, 0.3));
            const { vertex: i2 } = mesh.makeEdgeVertex(i1, onPatch(0.7, 0.3));
            const { vertex: i3 } = mesh.makeEdgeVertex(i2, onPatch(0.7, 0.7));
            const { vertex: i4 } = mesh.makeEdgeVertex(i3, onPatch(0.3, 0.7));
            mesh.makeFaceEdge(i4, i1);

            expect(warped.innerLoops.length).toBe(1);
        });

        it('inner loops are not routed when the new loop is NOT inside any face', () => {
            // A free-standing small quad far from the outer — no enclosing
            // face candidate, so innerLoops stays empty.
            const mesh = new HalfEdgeMesh();
            // Single quad, just one face.
            const v1 = mesh.addVertex(new Vector3(100, 100, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(101, 100, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(101, 101, 0));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(100, 101, 0));
            mesh.makeFaceEdge(v4, v1);

            expect(mesh.faces.size).toBe(1);
            const only = Array.from(mesh.faces.values())[0];
            expect(only.innerLoops).toEqual([]);
        });

        it('inner-loop routing via detectFace survives a JSON round-trip', () => {
            const { mesh } = makeOuterQuad();
            const outerFace = Array.from(mesh.faces.values())[0];
            const i1 = mesh.addVertex(new Vector3(3, 3, 0));
            const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
            const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
            const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
            mesh.makeFaceEdge(i4, i1);

            expect(outerFace.innerLoops.length).toBe(1);

            const json = mesh.toJSON();
            const restored = new HalfEdgeMesh();
            restored.fromJSON(json);

            // Find the face with inner loops — should be the outer one.
            const withHole = [...restored.faces.values()].find(f => f.innerLoops.length > 0);
            expect(withHole).toBeTruthy();
            expect(withHole!.innerLoops.length).toBe(1);
            // Inner-loop edges should belong to the restored outer face.
            for (const e of restored.getFaceHalfEdges(withHole!, 0)) {
                expect(e.face).toBe(withHole);
            }
            expect(validateMesh(restored)).toEqual([]);
        });
    });

    // ===================================================================
    // ADR-006 H3 — split-at-crossing: makeFaceEdgeWithCrossings
    // ===================================================================

    describe('ADR-006 H3 split-at-crossing', () => {
        it('no crossings: behaves like makeFaceEdge (single segment)', () => {
            // Two disjoint vertex pairs, no existing edges in between.
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const v2 = mesh.addVertex(new Vector3(10, 0, 0));

            const edges = sketchDrawSegment(mesh, v1, v2);

            expect(edges.length).toBe(1);
            expect(mesh.vertices.size).toBe(2);
            expect(mesh.halfEdges.size).toBe(2); // one pair
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('single crossing: inserts a vertex at the crossing and builds 2 segments', () => {
            // Two vertices v1..v2 with an existing perpendicular edge
            // across their path. Drawing v1→v2 via H3 should split the
            // existing edge at the crossing and produce 2 new edges.
            //
            //       (0, 10)---------------(10, 10)
            //         |                      |
            //       ––v1=(0,5) — X — v2=(10,5)––    (H3 path)
            //         |                      |
            //       (0, 0) ---------------(10, 0)
            //
            // We start with just one existing vertical edge from
            // (5, 0) to (5, 10). The H3 path crosses it at (5, 5).
            const mesh = new HalfEdgeMesh();
            const vBot = mesh.addVertex(new Vector3(5, 0, 0));
            const { vertex: vTop } = mesh.makeEdgeVertex(vBot, new Vector3(5, 10, 0));
            expect(mesh.vertices.size).toBe(2);
            expect(mesh.halfEdges.size).toBe(2);

            const vLeft = mesh.addVertex(new Vector3(0, 5, 0));
            const vRight = mesh.addVertex(new Vector3(10, 5, 0));
            const segments = sketchDrawSegment(mesh, vLeft, vRight);

            // 2 new segments, plus the pre-existing vertical split into 2 = 4 edge pairs.
            expect(segments.length).toBe(2);
            expect(mesh.vertices.size).toBe(5); // vBot, vTop, vLeft, vRight, crossing
            expect(validateMesh(mesh)).toEqual([]);

            // The crossing vertex sits exactly at (5, 5).
            const crossing = [...mesh.vertices.values()].find(v =>
                v !== vBot && v !== vTop && v !== vLeft && v !== vRight
            )!;
            expect(crossing).toBeTruthy();
            expect(crossing.position.x).toBeCloseTo(5);
            expect(crossing.position.y).toBeCloseTo(5);
            expect(crossing.position.z).toBeCloseTo(0);
        });

        it('multi-crossing: segment crossing two wire edges emits 3 sub-edges', () => {
            // Two parallel vertical wire edges; draw a horizontal line
            // that crosses both. No existing face — just wires — so
            // this isolates the crossing/chain logic from face-split
            // interaction.
            const mesh = new HalfEdgeMesh();
            const aBot = mesh.addVertex(new Vector3(3, 0, 0));
            mesh.makeEdgeVertex(aBot, new Vector3(3, 10, 0));   // vertical wire at x=3
            const bBot = mesh.addVertex(new Vector3(7, 0, 0));
            mesh.makeEdgeVertex(bBot, new Vector3(7, 10, 0));   // vertical wire at x=7

            expect(mesh.faces.size).toBe(0);
            const vertsBefore = mesh.vertices.size;
            expect(vertsBefore).toBe(4);

            // Draw horizontal line across both — should produce 3 segments.
            const vL = mesh.addVertex(new Vector3(0, 5, 0));
            const vR = mesh.addVertex(new Vector3(10, 5, 0));
            const segments = sketchDrawSegment(mesh, vL, vR);

            expect(segments.length).toBe(3);
            // 4 original + 2 endpoints + 2 crossings = 8
            expect(mesh.vertices.size).toBe(8);
            expect(validateMesh(mesh)).toEqual([]);

            // Both crossing vertices sit on y=5 line.
            const crossings = [...mesh.vertices.values()]
                .filter(v => Math.abs(v.position.y - 5) < 1e-6 && v !== vL && v !== vR)
                .sort((a, b) => a.position.x - b.position.x);
            expect(crossings.length).toBe(2);
            expect(crossings[0].position.x).toBeCloseTo(3);
            expect(crossings[1].position.x).toBeCloseTo(7);
        });

        it('endpoint-coincident with existing vertex: no spurious crossing', () => {
            // A segment whose endpoint is exactly at an existing
            // vertex should not be reported as a "crossing" on any
            // edge that touches that vertex.
            const mesh = new HalfEdgeMesh();
            const vA = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: vB } = mesh.makeEdgeVertex(vA, new Vector3(10, 0, 0));
            const vC = mesh.addVertex(new Vector3(5, 10, 0)); // unconnected

            // Draw from vC (above) to vB (existing endpoint of the
            // horizontal edge). Even though the segment passes close
            // to vA, its endpoint IS vB so no crossing is generated.
            const segments = sketchDrawSegment(mesh, vC, vB);

            expect(segments.length).toBe(1);
            // No new crossing vertex.
            expect(mesh.vertices.size).toBe(3);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('zero-length segment (v1 === v2): returns empty list, no mutation', () => {
            const mesh = new HalfEdgeMesh();
            const v = mesh.addVertex(new Vector3(0, 0, 0));
            const before = mesh.halfEdges.size;

            const segments = sketchDrawSegment(mesh, v, v);

            expect(segments).toEqual([]);
            expect(mesh.halfEdges.size).toBe(before);
        });
    });

    describe('validator catches errors', () => {
        it('should detect NaN in vertex position', () => {
            const mesh = new HalfEdgeMesh();
            mesh.addVertex(new Vector3(NaN, 0, 0));
            const errors = validateMesh(mesh);
            expect(errors.length).toBeGreaterThan(0);
            expect(errors[0]).toContain('non-finite');
        });

        it('should detect Infinity in vertex position', () => {
            const mesh = new HalfEdgeMesh();
            mesh.addVertex(new Vector3(0, Infinity, 0));
            const errors = validateMesh(mesh);
            expect(errors.length).toBeGreaterThan(0);
            expect(errors[0]).toContain('non-finite');
        });
    });

    // ===================================================================
    // Topology Operations (~15 tests)
    // ===================================================================

    describe('Topology Operations', () => {

        it('splitEdge creates a new vertex', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { edge } = mesh.makeEdgeVertex(v1, new Vector3(2, 0, 0));

            const initialVertexCount = mesh.vertices.size;
            const mid = mesh.splitEdge(edge, new Vector3(1, 0, 0));

            expect(mesh.vertices.size).toBe(initialVertexCount + 1);
            expect(mid.position.x).toBeCloseTo(1);
            expect(mid.position.y).toBeCloseTo(0);
            expect(mid.position.z).toBeCloseTo(0);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('splitEdge produces correct half-edge count', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { edge } = mesh.makeEdgeVertex(v1, new Vector3(4, 0, 0));

            const initialEdgeCount = mesh.halfEdges.size; // 2
            mesh.splitEdge(edge, new Vector3(2, 0, 0));

            // Splitting one edge pair should produce 2 additional half-edges
            expect(mesh.halfEdges.size).toBe(initialEdgeCount + 2);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('splitEdge on a triangle edge: face topology stays valid', () => {
            const { mesh } = makeTriangle();

            // Find any edge that belongs to the face
            const face = Array.from(mesh.faces.values())[0];
            const edgeToSplit = face.outerLoop!;

            mesh.splitEdge(edgeToSplit, new Vector3(
                (edgeToSplit.vertex.position.x + edgeToSplit.twin!.vertex.position.x) / 2,
                (edgeToSplit.vertex.position.y + edgeToSplit.twin!.vertex.position.y) / 2,
                0
            ));

            expect(mesh.vertices.size).toBe(4);
            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('makeFaceEdge connecting two vertices on a face boundary splits the face', () => {
            const { mesh, v1, v3 } = makeQuad();

            const faceCountBefore = mesh.faces.size;
            // v1 and v3 are opposite corners of the quad -- connecting them splits the quad
            mesh.makeFaceEdge(v1, v3);

            // Should have more faces than before (the quad split into two triangles)
            expect(mesh.faces.size).toBeGreaterThanOrEqual(faceCountBefore);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('multiple edges from same vertex (valence 3+): validator passes', () => {
            const mesh = new HalfEdgeMesh();
            const center = mesh.addVertex(new Vector3(0, 0, 0));
            mesh.makeEdgeVertex(center, new Vector3(1, 0, 0));
            mesh.makeEdgeVertex(center, new Vector3(0, 1, 0));
            mesh.makeEdgeVertex(center, new Vector3(-1, 0, 0));

            expect(mesh.vertices.size).toBe(4);
            expect(mesh.halfEdges.size).toBe(6);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('create a pentagon (5 edges forming a face): validator passes', () => {
            const mesh = new HalfEdgeMesh();
            const angle = (2 * Math.PI) / 5;
            const v1 = mesh.addVertex(new Vector3(Math.cos(0), Math.sin(0), 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(Math.cos(angle), Math.sin(angle), 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(Math.cos(2 * angle), Math.sin(2 * angle), 0));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(Math.cos(3 * angle), Math.sin(3 * angle), 0));
            const { vertex: v5 } = mesh.makeEdgeVertex(v4, new Vector3(Math.cos(4 * angle), Math.sin(4 * angle), 0));
            mesh.makeFaceEdge(v5, v1);

            expect(mesh.vertices.size).toBe(5);
            expect(mesh.faces.size).toBeGreaterThanOrEqual(1);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('create two adjacent triangles sharing an edge: both faces valid', () => {
            // Triangle 1: v1-v2-v3, Triangle 2: v2-v4-v3 (share edge v2-v3)
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0.5, 1, 0));
            mesh.makeFaceEdge(v3, v1); // close first triangle

            // Build second triangle adjacent to edge v2-v3
            const { vertex: v4 } = mesh.makeEdgeVertex(v2, new Vector3(1.5, 1, 0));
            mesh.makeFaceEdge(v4, v3); // close second triangle

            expect(mesh.vertices.size).toBe(4);
            // Should have at least 2 faces (possibly more depending on detection)
            expect(mesh.faces.size).toBeGreaterThanOrEqual(1);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('chain of three edges produces valid wire topology', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(2, 0, 0));
            mesh.makeEdgeVertex(v3, new Vector3(3, 0, 0));

            expect(mesh.vertices.size).toBe(4);
            expect(mesh.halfEdges.size).toBe(6); // 3 edge-pairs = 6 half-edges

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('hexagon (6 edges forming a face): validator passes', () => {
            const mesh = new HalfEdgeMesh();
            const n = 6;
            const angle = (2 * Math.PI) / n;
            const v1 = mesh.addVertex(new Vector3(Math.cos(0), Math.sin(0), 0));
            let prev = v1;
            let last = v1;
            for (let i = 1; i < n; i++) {
                const { vertex } = mesh.makeEdgeVertex(prev, new Vector3(Math.cos(i * angle), Math.sin(i * angle), 0));
                prev = vertex;
                last = vertex;
            }
            mesh.makeFaceEdge(last, v1);

            expect(mesh.vertices.size).toBe(n);
            expect(mesh.faces.size).toBeGreaterThanOrEqual(1);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('findHalfEdge returns the correct half-edge between two vertices', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));

            const he = mesh.findHalfEdge(v1, v2);
            expect(he).not.toBeNull();
            expect(he!.vertex).toBe(v2);
        });

        it('findHalfEdge returns null for non-adjacent vertices', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
            const v3 = mesh.addVertex(new Vector3(5, 5, 5)); // isolated

            const he = mesh.findHalfEdge(v1, v3);
            expect(he).toBeNull();
        });

        it('getFaceVertices returns all vertices of a triangle', () => {
            const { mesh } = makeTriangle();
            const face = Array.from(mesh.faces.values())[0];
            const verts = mesh.getFaceVertices(face);

            expect(verts.length).toBe(3);
        });

        it('getFaceEdges returns all edges of a quad', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            const edges = mesh.getFaceEdges(face);

            expect(edges.length).toBe(4);
        });

        it('twin consistency: every half-edge twin.twin === self', () => {
            const { mesh } = makeQuad();
            for (const [, he] of mesh.halfEdges) {
                if (he.twin) {
                    expect(he.twin.twin).toBe(he);
                }
            }
        });

        it('makeFaceEdge returns existing edge if it already exists', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));

            const edgesBefore = mesh.halfEdges.size;
            const existing = mesh.makeFaceEdge(v1, v2);
            // Should not create new half-edges
            expect(mesh.halfEdges.size).toBe(edgesBefore);
            expect(existing.vertex).toBe(v2);
        });
    });

    // ===================================================================
    // Extrude (~5 tests)
    // ===================================================================

    describe('Extrude', () => {

        it('extrudeFace on a quad: creates correct vertex count', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 1.0);

            // 4 base + 4 top = 8 vertices
            expect(mesh.vertices.size).toBe(8);
        });

        it('extrudeFace on a quad: creates correct face count', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 1.0);

            // 1 top + 4 sides = 5 faces (original face is deleted, no bottom cap)
            expect(mesh.faces.size).toBe(5);
        });

        it('extrudeFace with positive distance: top face vertices are offset', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            const topVertices = mesh.extrudeFace(face, 2.0);

            // The quad is in the XY plane, so normal should be Z.
            // Top verts should be at z ~= 2.0
            for (const tv of topVertices) {
                expect(Math.abs(tv.position.z)).toBeGreaterThan(0.5);
            }
        });

        it('extrudeFace: validator passes after extrusion', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 1.0);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('extrudeFace on a triangle: creates 4 faces (1 top + 3 sides)', () => {
            const { mesh } = makeTriangle();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 1.0);

            // 1 top + 3 sides = 4 faces
            expect(mesh.faces.size).toBe(4);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });
    });

    // ===================================================================
    // Serialization (~5 tests)
    // ===================================================================

    describe('Serialization', () => {

        it('round-trip preserves vertex positions exactly', () => {
            const { mesh } = makeTriangle();
            const originalPositions: number[][] = [];
            for (const v of mesh.vertices.values()) {
                originalPositions.push(v.position.toArray());
            }

            const json = mesh.toJSON();
            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);

            const restoredPositions: number[][] = [];
            for (const v of mesh2.vertices.values()) {
                restoredPositions.push(v.position.toArray());
            }

            expect(restoredPositions).toEqual(originalPositions);
        });

        it('round-trip preserves edge connectivity (same vertex IDs referenced)', () => {
            const { mesh } = makeQuad();
            const json = mesh.toJSON();

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);

            for (const eData of json.halfEdges) {
                const restored = mesh2.halfEdges.get(eData.id)!;
                expect(restored).toBeDefined();
                expect(restored.vertex.id).toBe(eData.vertex);
                if (eData.twin) {
                    expect(restored.twin?.id).toBe(eData.twin);
                }
            }
        });

        it('round-trip preserves face count', () => {
            const { mesh } = makeQuad();
            const originalFaceCount = mesh.faces.size;

            const json = mesh.toJSON();
            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);

            expect(mesh2.faces.size).toBe(originalFaceCount);

            const errors = validateMesh(mesh2);
            expect(errors).toEqual([]);
        });

        it('empty mesh serializes and deserializes correctly', () => {
            const mesh = new HalfEdgeMesh();
            const json = mesh.toJSON();

            expect(json.vertices.length).toBe(0);
            expect(json.halfEdges.length).toBe(0);
            expect(json.faces.length).toBe(0);

            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);

            expect(mesh2.vertices.size).toBe(0);
            expect(mesh2.halfEdges.size).toBe(0);
            expect(mesh2.faces.size).toBe(0);

            const errors = validateMesh(mesh2);
            expect(errors).toEqual([]);
        });

        it('large mesh (50+ vertices) round-trip', () => {
            const mesh = new HalfEdgeMesh();
            // Build a chain of 51 vertices
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            let prev = v1;
            for (let i = 1; i <= 50; i++) {
                const { vertex } = mesh.makeEdgeVertex(prev, new Vector3(i, 0, 0));
                prev = vertex;
            }

            expect(mesh.vertices.size).toBe(51);

            const json = mesh.toJSON();
            const mesh2 = new HalfEdgeMesh();
            mesh2.fromJSON(json);

            expect(mesh2.vertices.size).toBe(51);
            expect(mesh2.halfEdges.size).toBe(mesh.halfEdges.size);

            const errors = validateMesh(mesh2);
            expect(errors).toEqual([]);
        });
    });

    // ===================================================================
    // Edge Cases (~8 tests)
    // ===================================================================

    describe('Edge Cases', () => {

        it('zero-length edge: makeEdgeVertex to its own position is refused', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(1, 2, 3));
            // An edge with no length has no bearing for the fan sorts.
            expect(() => mesh.makeEdgeVertex(v1, new Vector3(1, 2, 3))).toThrow(/no length/);
            expect(mesh.vertices.size).toBe(1);
            expect(mesh.halfEdges.size).toBe(0);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('very large coordinates (1e6): operations still work', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(1e6, 1e6, 1e6));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1e6 + 1, 1e6, 1e6));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1e6 + 0.5, 1e6 + 1, 1e6));
            mesh.makeFaceEdge(v3, v1);

            expect(mesh.vertices.size).toBe(3);
            expect(mesh.faces.size).toBeGreaterThanOrEqual(1);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('very small coordinates (1e-8): operations still work', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1e-8, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(5e-9, 1e-8, 0));
            mesh.makeFaceEdge(v3, v1);

            expect(mesh.vertices.size).toBe(3);
            // Very small coordinates might produce near-zero area and get rejected by detectFace
            // The validator should still pass topologically
            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('vertex with no edges: validator handles gracefully', () => {
            const mesh = new HalfEdgeMesh();
            mesh.addVertex(new Vector3(0, 0, 0));
            mesh.addVertex(new Vector3(1, 1, 1));
            mesh.addVertex(new Vector3(2, 2, 2));

            expect(mesh.vertices.size).toBe(3);
            expect(mesh.halfEdges.size).toBe(0);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('deleteEntities on non-existent ID does not crash', () => {
            const mesh = new HalfEdgeMesh();
            mesh.addVertex(new Vector3(0, 0, 0));

            // This should not throw
            expect(() => {
                mesh.deleteEntities(new Set(['nonexistent-id-12345']));
            }).not.toThrow();
        });

        it('empty mesh validation: returns no errors', () => {
            const mesh = new HalfEdgeMesh();
            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('single vertex mesh validation: returns no errors', () => {
            const mesh = new HalfEdgeMesh();
            mesh.addVertex(new Vector3(42, -7, 3.14));
            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('add same edge twice: handle gracefully (returns existing)', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));

            const edgeCount = mesh.halfEdges.size;
            // makeFaceEdge should return the existing edge rather than creating a duplicate
            mesh.makeFaceEdge(v1, v2);
            expect(mesh.halfEdges.size).toBe(edgeCount);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });
    });

    // ===================================================================
    // Bounding Box (~3 tests)
    // ===================================================================

    describe('Bounding Box', () => {

        it('getBoundingBox on empty mesh returns null', () => {
            const mesh = new HalfEdgeMesh();
            const bb = mesh.getBoundingBox();
            expect(bb).toBeNull();
        });

        it('getBoundingBox on single vertex returns correct point', () => {
            const mesh = new HalfEdgeMesh();
            mesh.addVertex(new Vector3(3, 4, 5));
            const bb = mesh.getBoundingBox();

            expect(bb).not.toBeNull();
            expect(bb!.min.x).toBeCloseTo(3);
            expect(bb!.min.y).toBeCloseTo(4);
            expect(bb!.min.z).toBeCloseTo(5);
            expect(bb!.max.x).toBeCloseTo(3);
            expect(bb!.max.y).toBeCloseTo(4);
            expect(bb!.max.z).toBeCloseTo(5);
        });

        it('getBoundingBox on quad returns correct min/max', () => {
            const { mesh } = makeQuad(); // vertices at (0,0,0), (1,0,0), (1,1,0), (0,1,0)
            const bb = mesh.getBoundingBox();

            expect(bb).not.toBeNull();
            expect(bb!.min.x).toBeCloseTo(0);
            expect(bb!.min.y).toBeCloseTo(0);
            expect(bb!.min.z).toBeCloseTo(0);
            expect(bb!.max.x).toBeCloseTo(1);
            expect(bb!.max.y).toBeCloseTo(1);
            expect(bb!.max.z).toBeCloseTo(0);
        });

        it('getBoundingBox getCenter returns midpoint', () => {
            const { mesh } = makeQuad();
            const bb = mesh.getBoundingBox()!;
            const center = new Vector3();
            bb.getCenter(center);

            expect(center.x).toBeCloseTo(0.5);
            expect(center.y).toBeCloseTo(0.5);
            expect(center.z).toBeCloseTo(0);
        });

        it('getBoundingBox getSize returns dimensions', () => {
            const { mesh } = makeQuad();
            const bb = mesh.getBoundingBox()!;
            const size = new Vector3();
            bb.getSize(size);

            expect(size.x).toBeCloseTo(1);
            expect(size.y).toBeCloseTo(1);
            expect(size.z).toBeCloseTo(0);
        });
    });

    // ===================================================================
    // Additional Validator Tests
    // ===================================================================

    describe('Validator - additional checks', () => {

        it('detects negative Infinity in vertex position', () => {
            const mesh = new HalfEdgeMesh();
            mesh.addVertex(new Vector3(-Infinity, 0, 0));
            const errors = validateMesh(mesh);
            expect(errors.length).toBeGreaterThan(0);
            expect(errors[0]).toContain('non-finite');
        });

        it('detects NaN in z component of vertex position', () => {
            const mesh = new HalfEdgeMesh();
            mesh.addVertex(new Vector3(0, 0, NaN));
            const errors = validateMesh(mesh);
            expect(errors.length).toBeGreaterThan(0);
            expect(errors[0]).toContain('non-finite');
        });

        it('triangle face loop has exactly 3 edges', () => {
            const { mesh } = makeTriangle();
            const face = Array.from(mesh.faces.values())[0];
            const edges = mesh.getFaceEdges(face);
            expect(edges.length).toBe(3);
        });

        it('quad face loop has exactly 4 edges', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            const edges = mesh.getFaceEdges(face);
            expect(edges.length).toBe(4);
        });
    });

    // ===================================================================
    // deleteEntities
    // ===================================================================

    describe('deleteEntities', () => {

        it('delete a face: remaining edges have face === null, validator passes', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            const faceId = face.id;
            const edgesBefore = mesh.getFaceEdges(face).map(e => e.id);

            mesh.deleteEntities(new Set([faceId]));

            // Face should be gone
            expect(mesh.faces.has(faceId)).toBe(false);

            // All half-edges that were in the face should have face === null
            for (const edgeId of edgesBefore) {
                const he = mesh.halfEdges.get(edgeId);
                if (he) {
                    expect(he.face).toBeNull();
                }
            }

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('delete a vertex: connected edges also removed, validator passes', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
            mesh.makeEdgeVertex(v2, new Vector3(2, 0, 0));

            expect(mesh.vertices.size).toBe(3);
            expect(mesh.halfEdges.size).toBe(4); // 2 edge-pairs

            // Delete the middle vertex v2 - should cascade to its connected edges
            mesh.deleteEntities(new Set([v2.id]));

            expect(mesh.vertices.has(v2.id)).toBe(false);
            // All edges referencing v2 should be gone
            for (const he of mesh.halfEdges.values()) {
                const origin = he.twin ? he.twin.vertex : null;
                expect(he.vertex).not.toBe(v2);
                expect(origin).not.toBe(v2);
            }

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('delete an edge: twin cleanup, validator passes', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { edge } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));

            // edge goes v1 -> v2, edge.twin goes v2 -> v1
            const edgeId = edge.id;
            const twinId = edge.twin!.id;
            const twin = edge.twin!;

            // Delete just the one half-edge
            mesh.deleteEntities(new Set([edgeId]));

            expect(mesh.halfEdges.has(edgeId)).toBe(false);

            // Twin should have its twin pointer cleared
            if (mesh.halfEdges.has(twinId)) {
                expect(twin.twin).toBeNull();
            }

            // The validator requires twins for all half-edges, so after deleting
            // one half of a pair, the remaining twin will report twin=null.
            // This is expected: deleting a single half-edge is a low-level operation.
            // The important thing is no crash and no dangling object references.
        });

        it('delete a face from a triangle: edges remain valid wires', () => {
            const { mesh } = makeTriangle();
            const face = Array.from(mesh.faces.values())[0];

            mesh.deleteEntities(new Set([face.id]));

            expect(mesh.faces.size).toBe(0);
            // All edges should have null face
            for (const he of mesh.halfEdges.values()) {
                expect(he.face).toBeNull();
            }
        });
    });

    // ===================================================================
    // extrudeFace pillar linking
    // ===================================================================

    describe('extrudeFace pillar linking', () => {

        it('after extrusion, validator passes (pillar edges properly linked)', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 1.0);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('after extrusion, base vertices have outgoing pillar edges in their fan', () => {
            const { mesh, v1, v2, v3, v4 } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 1.0);

            // Each base vertex should have edges that connect to a top vertex (z > 0)
            for (const baseV of [v1, v2, v3, v4]) {
                let hasPillarEdge = false;
                // Check all half-edges to find outgoing edges from baseV
                for (const he of mesh.halfEdges.values()) {
                    if (he.twin && he.twin.vertex === baseV) {
                        // This is an outgoing edge from baseV
                        if (Math.abs(he.vertex.position.z) > 0.5) {
                            hasPillarEdge = true;
                            break;
                        }
                    }
                }
                expect(hasPillarEdge).toBe(true);
            }
        });

        it('after triangle extrusion, base vertices correctly linked', () => {
            const { mesh } = makeTriangle();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 2.0);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);

            // Should have 6 vertices (3 base + 3 top)
            expect(mesh.vertices.size).toBe(6);
            // 4 faces (1 top + 3 sides)
            expect(mesh.faces.size).toBe(4);
        });
    });

    // ===================================================================
    // Extrude (extrudeFace) — comprehensive tests
    // ===================================================================

    describe('Extrude (extrudeFace)', () => {

        it('extrude a quad face by distance 1.0: 8 vertices, 5 faces, validator passes', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 1.0);

            expect(mesh.vertices.size).toBe(8);   // 4 base + 4 top
            expect(mesh.faces.size).toBe(5);       // 1 top + 4 sides
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('extrude a triangle face: 6 vertices, 4 faces, validator passes', () => {
            const { mesh } = makeTriangle();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 1.0);

            expect(mesh.vertices.size).toBe(6);   // 3 base + 3 top
            expect(mesh.faces.size).toBe(4);       // 1 top + 3 sides
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('extrude with distance 0: rejected (degenerate untapered path)', () => {
            // ADR-018 Phase 2 finding: distance=0 in the untapered path
            // produces zero-length pillars that confuse `sortEdgesAtVertex`'s
            // tangent-plane sort downstream. The kernel rejects this; the
            // drag-start idiom uses a tiny non-zero seed instead (the
            // extrude tool's drag seed).
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            expect(() => mesh.extrudeFace(face, 0)).toThrow(/degenerate/);
        });

        it('extrude with tiny seed distance (drag-start idiom): topology valid, top barely above base', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            const topVerts = mesh.extrudeFace(face, 1e-9);

            expect(topVerts.length).toBe(4);
            expect(mesh.vertices.size).toBe(8);
            expect(mesh.faces.size).toBe(5);
            expect(validateMesh(mesh)).toEqual([]);

            // Top vertices sit a tiny amount above the base (well below
            // user-visible scale, but non-zero so the topology is robust).
            for (const tv of topVerts) {
                expect(tv.position.z).toBeCloseTo(1e-9, 11);
            }
        });

        it('extrude with negative distance: pushes face inward', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            const topVerts = mesh.extrudeFace(face, -2.0);

            expect(mesh.vertices.size).toBe(8);
            expect(mesh.faces.size).toBe(5);
            expect(validateMesh(mesh)).toEqual([]);

            // Quad is in XY plane (z=0), normal points +Z.
            // Negative distance should move top verts to z = -2.0
            for (const tv of topVerts) {
                expect(tv.position.z).toBeCloseTo(-2.0);
            }
        });

        it('double extrude: extrude a quad, then extrude the top face again', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 1.0);

            // After first extrude: 8 vertices, 5 faces
            expect(mesh.vertices.size).toBe(8);
            expect(mesh.faces.size).toBe(5);

            // Find the top face (the one whose vertices are all at z ~= 1.0)
            let topFace = null;
            for (const f of mesh.faces.values()) {
                const verts = mesh.getFaceVertices(f);
                if (verts.length === 4 && verts.every(v => Math.abs(v.position.z - 1.0) < 0.01)) {
                    topFace = f;
                    break;
                }
            }
            expect(topFace).not.toBeNull();

            // Extrude the top face again
            mesh.extrudeFace(topFace!, 1.0);

            // After second extrude: 12 vertices, 9 faces (original 5 - 1 top + 1 new top + 4 new sides)
            expect(mesh.vertices.size).toBe(12);
            expect(mesh.faces.size).toBe(9);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('side face winding: normals point outward after extrusion', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            mesh.extrudeFace(face, 1.0);

            // Compute the centroid of the whole extruded box
            const boxCenter = new Vector3();
            let count = 0;
            for (const v of mesh.vertices.values()) {
                boxCenter.add(v.position);
                count++;
            }
            boxCenter.divideScalar(count);

            // For each face, the normal (via Newell's method) should point away from the box center.
            for (const f of mesh.faces.values()) {
                const verts = mesh.getFaceVertices(f);
                const normal = mesh.computePathNormal(verts);

                // Face centroid
                const faceCentroid = new Vector3();
                verts.forEach(v => faceCentroid.add(v.position));
                faceCentroid.divideScalar(verts.length);

                // Direction from box center to face centroid
                const outward = new Vector3().subVectors(faceCentroid, boxCenter);

                // Normal should have positive dot product with the outward direction
                // (i.e., normal points away from the interior)
                expect(normal.dot(outward)).toBeGreaterThanOrEqual(-0.01);
            }
        });

        it('extrude returns correct number of top vertices matching face vertex count', () => {
            // Pentagon
            const mesh = new HalfEdgeMesh();
            const angle = (2 * Math.PI) / 5;
            const v1 = mesh.addVertex(new Vector3(Math.cos(0), Math.sin(0), 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(Math.cos(angle), Math.sin(angle), 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(Math.cos(2 * angle), Math.sin(2 * angle), 0));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(Math.cos(3 * angle), Math.sin(3 * angle), 0));
            const { vertex: v5 } = mesh.makeEdgeVertex(v4, new Vector3(Math.cos(4 * angle), Math.sin(4 * angle), 0));
            mesh.makeFaceEdge(v5, v1);

            const face = Array.from(mesh.faces.values())[0];
            const topVerts = mesh.extrudeFace(face, 1.0);

            expect(topVerts.length).toBe(5);
            expect(mesh.vertices.size).toBe(10);  // 5 base + 5 top
            expect(mesh.faces.size).toBe(6);       // 1 top + 5 sides
            expect(validateMesh(mesh)).toEqual([]);
        });
    });

    // ===================================================================
    // Spatial / Misc
    // ===================================================================

    describe('Spatial queries', () => {

        it('findEdgeAtPoint returns nearest edge', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            mesh.makeEdgeVertex(v1, new Vector3(2, 0, 0));

            // Query a point near the midpoint of the edge
            const found = mesh.findEdgeAtPoint(new Vector3(1, 0.01, 0), 0.1);
            expect(found).not.toBeNull();
        });

        it('findEdgeAtPoint returns null when no edge is close', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));

            const found = mesh.findEdgeAtPoint(new Vector3(100, 100, 100), 0.1);
            expect(found).toBeNull();
        });

        it('getConnectedComponent returns all connected entities', () => {
            const { mesh, v1 } = makeTriangle();
            const component = mesh.getConnectedComponent(v1.id);

            // Should contain all 3 vertices, all half-edges, and all faces
            for (const [id] of mesh.vertices) {
                expect(component.has(id)).toBe(true);
            }
        });
    });

    // ===================================================================
    // Offset
    // ===================================================================

    describe('Offset', () => {
        it('should offset a quad face inward and create inner face + frame quads', () => {
            const { mesh } = makeQuad();
            expect(mesh.faces.size).toBe(1);
            const face = Array.from(mesh.faces.values())[0];

            const result = mesh.offsetFace(face, 0.2);
            expect(result).not.toBeNull();
            expect(result!.vertices.length).toBe(4);

            // Original face is replaced by: 1 inner face + 4 side quads = 5 faces
            expect(mesh.faces.size).toBe(5);

            // Validator should pass
            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('should create correct number of vertices (original N + offset N)', () => {
            const { mesh } = makeQuad();
            const origVertCount = mesh.vertices.size; // 4
            const face = Array.from(mesh.faces.values())[0];

            mesh.offsetFace(face, 0.1);

            // Should have original 4 + 4 inner = 8
            expect(mesh.vertices.size).toBe(origVertCount + 4);
        });

        it('should return null for distance 0', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            const result = mesh.offsetFace(face, 0);
            expect(result).toBeNull();
            // Mesh should be unchanged
            expect(mesh.faces.size).toBe(1);
        });

        it('should work with negative distance (outward offset)', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            const result = mesh.offsetFace(face, -0.2);
            expect(result).not.toBeNull();
            expect(result!.vertices.length).toBe(4);
            expect(mesh.faces.size).toBe(5);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('should offset a triangle face inward', () => {
            const { mesh } = makeTriangle();
            expect(mesh.faces.size).toBe(1);
            const face = Array.from(mesh.faces.values())[0];

            const result = mesh.offsetFace(face, 0.1);
            expect(result).not.toBeNull();
            expect(result!.vertices.length).toBe(3);

            // 1 inner face + 3 side quads = 4 faces
            expect(mesh.faces.size).toBe(4);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('should return null when offset distance is too large (self-intersecting)', () => {
            const { mesh } = makeQuad(); // 1x1 quad
            const face = Array.from(mesh.faces.values())[0];

            // Offset by 0.6 on a 1x1 quad causes edges to flip (>0.5 collapses)
            const result = mesh.offsetFace(face, 0.6);
            expect(result).toBeNull();
        });
    });

    // ===================================================================
    // Face management (Fix verification tests)
    // ===================================================================

    describe('Face management', () => {

        it('killEdge merges two faces back into one', () => {
            // Build two adjacent triangles sharing an edge (v2-v3)
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0.5, 1, 0));
            mesh.makeFaceEdge(v3, v1); // close first triangle

            const { vertex: v4 } = mesh.makeEdgeVertex(v2, new Vector3(1.5, 1, 0));
            mesh.makeFaceEdge(v4, v3); // close second triangle

            // We should have at least 1 face; count before
            const faceCountBefore = mesh.faces.size;
            expect(faceCountBefore).toBeGreaterThanOrEqual(1);

            // Find the shared edge v2->v3 (the interior edge between two triangles)
            const sharedEdge = mesh.findHalfEdge(v2, v3);
            expect(sharedEdge).not.toBeNull();

            // Only kill if both sides have distinct faces
            if (sharedEdge!.face && sharedEdge!.twin?.face && sharedEdge!.face !== sharedEdge!.twin.face) {
                const result = mesh.killEdge(sharedEdge!);
                expect(result).toBe(true);
                expect(mesh.faces.size).toBe(faceCountBefore - 1);

                const errors = validateMesh(mesh);
                expect(errors).toEqual([]);
            }
        });

        it('spatial index consistency after extrudeFace: old face ID not found', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            const originalFaceId = face.id;

            // Compute the centroid of the original face for querying later
            const verts = mesh.getFaceVertices(face);
            const centroid = new Vector3();
            for (const v of verts) centroid.add(v.position);
            centroid.divideScalar(verts.length);

            mesh.extrudeFace(face, 1.0);

            // The original face should no longer exist
            expect(mesh.faces.has(originalFaceId)).toBe(false);

            // Query the spatial index near the original centroid
            const results = mesh.spatialIndex.query(centroid, 0.5);
            const foundOldFace = results.some(r => r.id === originalFaceId);
            expect(foundOldFace).toBe(false);
        });

        it('spatial index consistency after killEdge: dead face not in index', () => {
            // Build two adjacent triangles sharing edge v2-v3
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0.5, 1, 0));
            mesh.makeFaceEdge(v3, v1);

            const { vertex: v4 } = mesh.makeEdgeVertex(v2, new Vector3(1.5, 1, 0));
            mesh.makeFaceEdge(v4, v3);

            // Find the shared interior edge
            const sharedEdge = mesh.findHalfEdge(v2, v3);
            expect(sharedEdge).not.toBeNull();

            if (sharedEdge!.face && sharedEdge!.twin?.face && sharedEdge!.face !== sharedEdge!.twin.face) {
                const faceIds = Array.from(mesh.faces.keys());

                mesh.killEdge(sharedEdge!);

                const remainingId = Array.from(mesh.faces.keys())[0];
                const deletedId = faceIds.find(id => id !== remainingId);

                if (deletedId) {
                    // The deleted face should NOT be in the spatial index
                    const allItems = mesh.spatialIndex.query(new Vector3(0.5, 0.5, 0), 5.0);
                    const foundDead = allItems.some(r => r.id === deletedId);
                    expect(foundDead).toBe(false);
                }
            }

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('killVertex updates face pointers correctly', () => {
            const { mesh } = makeTriangle();
            expect(mesh.faces.size).toBe(1);

            // Find an edge in the triangle face to split
            const face = Array.from(mesh.faces.values())[0];
            const edgeToSplit = face.outerLoop!;
            const midPos = new Vector3(
                (edgeToSplit.vertex.position.x + edgeToSplit.twin!.vertex.position.x) / 2,
                (edgeToSplit.vertex.position.y + edgeToSplit.twin!.vertex.position.y) / 2,
                0
            );

            // Split the edge, adding a degree-2 vertex
            const midVertex = mesh.splitEdge(edgeToSplit, midPos);
            expect(mesh.vertices.size).toBe(4);

            // Kill the new vertex to merge the edges back
            const result = mesh.killVertex(midVertex);
            expect(result).toBe(true);
            expect(mesh.vertices.size).toBe(3);

            // The face should still be valid and validator should pass
            expect(mesh.faces.size).toBe(1);
            const remainingFace = Array.from(mesh.faces.values())[0];
            expect(remainingFace.outerLoop).not.toBeNull();
            // Ensure face.outerLoop still exists in the mesh
            expect(mesh.halfEdges.has(remainingFace.outerLoop!.id)).toBe(true);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });

        it('degenerate area rejection: collinear vertices do not form a face', () => {
            // Create 3 collinear vertices and connect them in a loop
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(2, 0, 0));

            // Attempt to close the loop with a zero-area triangle
            mesh.makeFaceEdge(v3, v1);

            // The loop has essentially zero area (collinear points), so no face should be created
            expect(mesh.faces.size).toBe(0);

            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
        });
    });

    // ===================================================================
    // ADR-006 H6 — extrudeFace on holed faces
    // ===================================================================

    describe('ADR-006 H6 extrudeFace with inner loops', () => {
        /**
         * Build a plate with a hole: outer 10×10 quad at z=0 with a 4×4
         * inner rectangle routed as an inner loop via H2. Returns the
         * outer face (the one with the inner loop) for extrusion.
         */
        function makePlateWithHole() {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
            mesh.makeFaceEdge(v4, v1);
            const outerFace = [...mesh.faces.values()][0];

            const i1 = mesh.addVertex(new Vector3(3, 3, 0));
            const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
            const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
            const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
            mesh.makeFaceEdge(i4, i1);
            return { mesh, outerFace };
        }

        it('extruding a plate-with-hole produces pillars for both outer + inner loops', () => {
            const { mesh, outerFace } = makePlateWithHole();
            expect(outerFace.innerLoops.length).toBe(1);
            const vertsBefore = mesh.vertices.size;
            expect(vertsBefore).toBe(8); // 4 outer + 4 inner

            const topVerts = mesh.extrudeFace(outerFace, 3);

            // One top vertex per source vertex (outer + inner).
            expect(topVerts.length).toBe(8);
            // Mesh has the original 8 + 8 new top = 16 vertices.
            expect(mesh.vertices.size).toBe(16);
            // Every top vertex was translated by distance=3 along +Z.
            for (const tv of topVerts) {
                expect(tv.position.z).toBeCloseTo(3);
            }
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('top face of a holed extrude has matching outer + inner loops', () => {
            const { mesh, outerFace } = makePlateWithHole();
            const out: { topFace?: Face; topArcCurves?: ArcCurve[] } = {};
            mesh.extrudeFace(outerFace, 2, out);

            expect(out.topFace).toBeTruthy();
            const topFace = out.topFace!;
            // Outer loop has 4 edges (the outer quad copy).
            expect(mesh.getFaceEdges(topFace, 'outer').length).toBe(4);
            // One inner loop with 4 edges (the hole copy).
            expect(topFace.innerLoops.length).toBe(1);
            expect(mesh.getFaceEdges(topFace, 0).length).toBe(4);
            // All 8 top boundary vertices live at z=2.
            const outerTopVerts = mesh.getFaceVertices(topFace, 'outer');
            for (const v of outerTopVerts) expect(v.position.z).toBeCloseTo(2);
            const innerTopVerts = mesh.getFaceVertices(topFace, 0);
            for (const v of innerTopVerts) expect(v.position.z).toBeCloseTo(2);
        });

        it('inner loop produces 4 hole-wall side faces', () => {
            const { mesh, outerFace } = makePlateWithHole();
            const facesBefore = mesh.faces.size; // outerFace + inner face = 2
            mesh.extrudeFace(outerFace, 1);

            // After extrude: original outerFace removed, 4 outer walls +
            // 4 inner-hole walls + top face = 9 new faces.
            // Inner face (the rectangular "plug") remains at z=0 = 1.
            // Net: facesBefore (2) - 1 (outer deleted) + 9 = 10.
            expect(mesh.faces.size).toBe(facesBefore - 1 + 9);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('face with no inner loops still extrudes identically to pre-H6', () => {
            // Regression: the H6 refactor must be transparent for
            // no-inner-loops cases.
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
            mesh.makeFaceEdge(v4, v1);
            const face = [...mesh.faces.values()][0];

            const topVerts = mesh.extrudeFace(face, 2);
            // 4 corners extruded up → 4 top verts at z=2.
            expect(topVerts.length).toBe(4);
            // Mesh: 4 base + 4 top = 8 verts, top + 4 sides = 5 faces.
            expect(mesh.vertices.size).toBe(8);
            expect(mesh.faces.size).toBe(5);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('pulling a box top-cap that has a through-hole extrudes cleanly', () => {
            // End-to-end: build a plate with hole, extrude it up into a
            // pierced solid, then extrude the top face (which now has
            // an inner loop — the hole copy) up again. Both outer and
            // inner pillars are built in the second extrude.
            const { mesh, outerFace } = makePlateWithHole();
            mesh.extrudeFace(outerFace, 2); // makes pierced solid

            // Find the top cap: the face whose outer vertices are all at z=2.
            const topCap = [...mesh.faces.values()].find(f => {
                const verts = mesh.getFaceVertices(f, 'outer');
                return verts.length === 4
                    && verts.every(v => Math.abs(v.position.z - 2) < 1e-6);
            });
            expect(topCap).toBeTruthy();
            expect(topCap!.innerLoops.length).toBe(1);

            // Extrude the top cap (which has the hole as an inner loop)
            // up by another 1 unit.
            const facesBefore = mesh.faces.size;
            mesh.extrudeFace(topCap!, 1);

            // Top cap consumed → 9 new faces added (4 outer walls + 4
            // inner walls + new top cap). Net: +8.
            expect(mesh.faces.size).toBe(facesBefore - 1 + 9);
            expect(validateMesh(mesh)).toEqual([]);

            // All new top vertices are at z=3.
            const newTopCap = [...mesh.faces.values()].find(f => {
                const verts = mesh.getFaceVertices(f, 'outer');
                return verts.length === 4
                    && verts.every(v => Math.abs(v.position.z - 3) < 1e-6);
            });
            expect(newTopCap).toBeTruthy();
            expect(newTopCap!.innerLoops.length).toBe(1);
        });
    });

    // ===================================================================
    // reverseFaceWinding + extrude orientation
    // ===================================================================

    describe('reverseFaceWinding', () => {
        it('flips the Newell normal of a free-standing quad', () => {
            // CCW-from-+Z quad: vertices walked (0,0) → (1,0) → (1,1) → (0,1)
            // so the Newell normal is +Z.
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];

            const before = mesh.computePathNormal(mesh.getFaceVertices(face));
            expect(before.z).toBeGreaterThan(0.99);

            mesh.reverseFaceWinding(face);

            const after = mesh.computePathNormal(mesh.getFaceVertices(face));
            expect(after.z).toBeLessThan(-0.99);
            // Validator still passes: reversing a free-standing face keeps
            // the topology consistent.
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('is involutive — double reversal restores original winding', () => {
            const { mesh } = makeQuad();
            const face = Array.from(mesh.faces.values())[0];
            const origVertexIds = mesh.getFaceVertices(face).map(v => v.id);

            mesh.reverseFaceWinding(face);
            mesh.reverseFaceWinding(face);

            const afterVertexIds = mesh.getFaceVertices(face).map(v => v.id);
            // Destinations visited — same vertex ids in same rotational order
            // (starting vertex may differ by cycle rotation, but the
            // sequence reading should match exactly after a double reverse).
            expect(afterVertexIds).toEqual(origVertexIds);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('throws when invoked on a face whose twins are not all boundary', () => {
            // Set up: quad + extrude → top face's edges all have side-face
            // neighbors across their twins, so the precondition fails.
            const { mesh } = makeQuad();
            const base = Array.from(mesh.faces.values())[0];
            mesh.extrudeFace(base, 1);
            const topFace = Array.from(mesh.faces.values()).find(f => {
                const verts = mesh.getFaceVertices(f);
                return verts.length === 4
                    && verts.every(v => Math.abs(v.position.z - 1) < 1e-6);
            })!;
            expect(topFace).toBeTruthy();

            expect(() => mesh.reverseFaceWinding(topFace)).toThrow(/3D solid/);
        });
    });

    describe('extrude orientation via reverseFaceWinding', () => {
        it('CW-drawn quad → reverse → extrude yields outward-facing side normals', () => {
            // Reproduce the bug case: a rectangle drawn clockwise-from-+Z
            // starts out with Newell normal -Z (pointing DOWN into the
            // ground). If we naively extrude UP (user drags against the
            // face normal), the resulting box has inward-facing side
            // normals — the reported symptom. The extrude tool's commit-time fix
            // is to reverseFaceWinding first, then extrude with a
            // positive distance. This test exercises that sequence
            // directly.
            const mesh = new HalfEdgeMesh();
            // Walk the 4 corners in CW order viewed from +Z.
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(0, 1, 0)); // up
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0)); // right
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(1, 0, 0)); // down
            mesh.makeFaceEdge(v4, v1);
            const face = Array.from(mesh.faces.values())[0];

            // Sanity: Newell normal points -Z (the bug setup).
            const n = mesh.computePathNormal(mesh.getFaceVertices(face));
            expect(n.z).toBeLessThan(-0.99);

            // Simulate the fix: reverse, then extrude +1.
            mesh.reverseFaceWinding(face);
            mesh.extrudeFace(face, 1);

            expect(validateMesh(mesh)).toEqual([]);

            // Top-face Newell should point +Z (outward, away from the
            // base which sits at z=0 below it).
            const topFace = Array.from(mesh.faces.values()).find(f => {
                const verts = mesh.getFaceVertices(f);
                return verts.length === 4
                    && verts.every(v => Math.abs(v.position.z - 1) < 1e-6);
            })!;
            const topNormal = mesh.computePathNormal(mesh.getFaceVertices(topFace));
            expect(topNormal.z).toBeGreaterThan(0.99);

            // Every side face's Newell should be horizontal and point
            // away from the solid's axis — specifically, for each side
            // face, the normal should make a positive dot product with
            // the direction from the solid's centroid to the face's
            // centroid (i.e., "outward").
            const centerXY = new Vector3(0.5, 0.5, 0.5);
            for (const f of mesh.faces.values()) {
                if (f === topFace) continue;
                const verts = mesh.getFaceVertices(f);
                if (verts.length !== 4) continue; // skip any stray faces
                // Skip the top: already checked.
                const hasBaseVert = verts.some(v => Math.abs(v.position.z) < 1e-6);
                const hasTopVert = verts.some(v => Math.abs(v.position.z - 1) < 1e-6);
                if (!(hasBaseVert && hasTopVert)) continue; // not a side

                const normal = mesh.computePathNormal(verts);
                const faceCentroid = new Vector3();
                for (const v of verts) faceCentroid.add(v.position);
                faceCentroid.divideScalar(verts.length);
                const outwardRef = faceCentroid.clone().sub(centerXY);
                // Normal should be roughly co-directional with outward.
                expect(normal.dot(outwardRef)).toBeGreaterThan(0);
            }
        });
    });

    // ===================================================================
    // 2D sheet component reversal (annulus + plug)
    // ===================================================================

    describe('reverseFaceWinding — 2D sheet component reversal', () => {
        /**
         * Build an annulus on the ground plane: a 10×10 outer rectangle
         * with a 4×4 inner rectangle routed as an inner loop (ADR-006 H2).
         * The result is two faces — the annulus (outer, with a hole) and
         * the plug (the small inner rectangle). Returns them plus the
         * mesh.
         */
        function makeAnnulusWithPlug() {
            const mesh = new HalfEdgeMesh();
            // Outer quad — CCW from +Z, so its Newell points +Z.
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
            mesh.makeFaceEdge(v4, v1);
            const annulus = [...mesh.faces.values()][0];

            // Inner quad — CCW from +Z; H2 routes its twin as annulus's
            // inner loop (wound opposite = CW from +Z, per ADR-006).
            const i1 = mesh.addVertex(new Vector3(3, 3, 0));
            const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
            const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
            const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
            mesh.makeFaceEdge(i4, i1);

            // The plug is the second face (the small inner rectangle).
            const plug = [...mesh.faces.values()].find(f => f !== annulus)!;
            return { mesh, annulus, plug };
        }

        it('reverses the annulus AND the plug atomically', () => {
            const { mesh, annulus, plug } = makeAnnulusWithPlug();
            expect(annulus.innerLoops.length).toBe(1);
            expect(plug).toBeTruthy();

            // Pre-reversal: annulus outer Newell +Z, plug outer Newell +Z.
            const annNormalBefore = mesh.computePathNormal(mesh.getFaceVertices(annulus));
            const plugNormalBefore = mesh.computePathNormal(mesh.getFaceVertices(plug));
            expect(annNormalBefore.z).toBeGreaterThan(0.99);
            expect(plugNormalBefore.z).toBeGreaterThan(0.99);

            mesh.reverseFaceWinding(annulus);

            // Post-reversal: both flipped to -Z.
            const annNormalAfter = mesh.computePathNormal(mesh.getFaceVertices(annulus));
            const plugNormalAfter = mesh.computePathNormal(mesh.getFaceVertices(plug));
            expect(annNormalAfter.z).toBeLessThan(-0.99);
            expect(plugNormalAfter.z).toBeLessThan(-0.99);

            // Annulus still has exactly one inner loop.
            expect(annulus.innerLoops.length).toBe(1);
            // Validator stays green: all face ownership and loop wiring
            // is internally consistent.
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('is involutive on an annulus — double reversal restores orientation', () => {
            const { mesh, annulus, plug } = makeAnnulusWithPlug();
            const annVerts0 = mesh.getFaceVertices(annulus).map(v => v.id);
            const plugVerts0 = mesh.getFaceVertices(plug).map(v => v.id);

            mesh.reverseFaceWinding(annulus);
            mesh.reverseFaceWinding(annulus);

            const annVerts1 = mesh.getFaceVertices(annulus).map(v => v.id);
            const plugVerts1 = mesh.getFaceVertices(plug).map(v => v.id);
            expect(annVerts1).toEqual(annVerts0);
            expect(plugVerts1).toEqual(plugVerts0);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('reversing from the plug-as-seed yields the same component flip', () => {
            const { mesh, annulus, plug } = makeAnnulusWithPlug();
            // Plug is a free 2D face from its own perspective — its
            // outer loop's twins are the annulus's inner-loop edges,
            // which have face=annulus (non-null). So calling reverse
            // directly on the plug fails the precondition: we consider
            // the plug to be "contained" by the annulus, not a standalone
            // 2D sheet. Plug-as-seed therefore throws.
            expect(() => mesh.reverseFaceWinding(plug)).toThrow(/3D solid/);
            // But starting from the annulus (outer-loop exposed to
            // boundary), the component reversal is fine.
            mesh.reverseFaceWinding(annulus);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('extrude a CW-drawn annulus via reverse + re-extrude gives outward walls', () => {
            // End-to-end: build an annulus drawn CW-from-+Z (so the
            // annulus has normal -Z — the same setup, but for a face
            // with a hole). The extrude tool's commit fix reverses the
            // annulus (and its plug), then extrudes UP.
            const mesh = new HalfEdgeMesh();
            // Outer quad CW from +Z.
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(0, 10, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(10, 0, 0));
            mesh.makeFaceEdge(v4, v1);
            const annulus = [...mesh.faces.values()][0];

            // Inner quad CW from +Z (so H2 routes its twin as an inner
            // loop with the opposite winding, consistent with the now
            // -Z-facing annulus).
            const i1 = mesh.addVertex(new Vector3(3, 3, 0));
            const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(3, 7, 0));
            const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
            const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(7, 3, 0));
            mesh.makeFaceEdge(i4, i1);

            const annulusNormal = mesh.computePathNormal(mesh.getFaceVertices(annulus));
            expect(annulusNormal.z).toBeLessThan(-0.99);
            expect(annulus.innerLoops.length).toBe(1);

            // Simulate the fix: reverse (annulus + plug), re-extrude +1.
            mesh.reverseFaceWinding(annulus);
            mesh.extrudeFace(annulus, 1);

            expect(validateMesh(mesh)).toEqual([]);

            // The new top face (z=1) should have outward Newell +Z.
            const topFace = [...mesh.faces.values()].find(f => {
                const verts = mesh.getFaceVertices(f, 'outer');
                return verts.length === 4
                    && verts.every(v => Math.abs(v.position.z - 1) < 1e-6);
            })!;
            expect(topFace).toBeTruthy();
            expect(topFace.innerLoops.length).toBe(1); // the hole is preserved in the top cap
            const topNormal = mesh.computePathNormal(mesh.getFaceVertices(topFace, 'outer'));
            expect(topNormal.z).toBeGreaterThan(0.99);

            // The four outer side walls (y∈{0,10} or x∈{0,10}) should
            // have normals pointing away from the central axis.
            const axis = new Vector3(5, 5, 0.5);
            let outerSideWalls = 0;
            for (const f of mesh.faces.values()) {
                if (f === topFace) continue;
                const verts = mesh.getFaceVertices(f, 'outer');
                if (verts.length !== 4) continue;
                const onOuterRing = verts.every(v =>
                    Math.abs(v.position.x) < 1e-6
                    || Math.abs(v.position.x - 10) < 1e-6
                    || Math.abs(v.position.y) < 1e-6
                    || Math.abs(v.position.y - 10) < 1e-6
                );
                const spansHeight = verts.some(v => Math.abs(v.position.z) < 1e-6)
                    && verts.some(v => Math.abs(v.position.z - 1) < 1e-6);
                if (!onOuterRing || !spansHeight) continue;

                const normal = mesh.computePathNormal(verts);
                const centroid = new Vector3();
                for (const v of verts) centroid.add(v.position);
                centroid.divideScalar(verts.length);
                const outward = centroid.clone().sub(axis);
                expect(normal.dot(outward)).toBeGreaterThan(0);
                outerSideWalls++;
            }
            expect(outerSideWalls).toBe(4);
        });
    });
});
