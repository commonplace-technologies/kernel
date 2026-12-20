import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { chordHasNoBearing } from './DegeneracyErrors';
import { Vector3 } from '../math/linear';

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** A finite float suitable for 3D coordinates (no NaN, no Infinity). */
const coord = fc.float({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true });

/** A random Vector3 with finite components. */
const arbVector3 = fc.tuple(coord, coord, coord).map(([x, y, z]) => new Vector3(x, y, z));

// ---------------------------------------------------------------------------
// Property-based tests
// ---------------------------------------------------------------------------

describe('HalfEdgeMesh property-based tests', () => {

    // =======================================================================
    // 1. Euler invariant after random vertex + edge operations
    // =======================================================================
    describe('Euler invariant after random vertex+edge operations', () => {
        it('mesh remains valid after any sequence of addVertex + makeEdgeVertex', () => {
            fc.assert(
                fc.property(
                    fc.integer({ min: 1, max: 20 }),
                    fc.array(arbVector3, { minLength: 1, maxLength: 20 }),
                    (opCount, positions) => {
                        const mesh = new HalfEdgeMesh();

                        // Start with a root vertex
                        const rootVertex = mesh.addVertex(positions[0].clone());
                        let errors = validateMesh(mesh);
                        expect(errors).toEqual([]);

                        // Build a chain: each new operation either adds an
                        // isolated vertex or extends from an existing one.
                        const vertices = [rootVertex];

                        for (let i = 1; i < Math.min(opCount, positions.length); i++) {
                            const pos = positions[i].clone();
                            // Alternate between addVertex and makeEdgeVertex
                            if (i % 2 === 0) {
                                const v = mesh.addVertex(pos);
                                vertices.push(v);
                            } else {
                                // Pick an existing vertex to extend from
                                const base = vertices[Math.floor((i - 1) * vertices.length / opCount) % vertices.length];
                                // A zero-length straight edge is refused (ZeroLengthEdge): not a valid operation.
                                fc.pre(!chordHasNoBearing(base.position, pos));
                                const { vertex: v } = mesh.makeEdgeVertex(base, pos);
                                vertices.push(v);
                            }

                            errors = validateMesh(mesh);
                            expect(errors).toEqual([]);
                        }
                    }
                ),
                { numRuns: 50 }
            );
        });
    });

    // =======================================================================
    // 2. Serialization round-trip identity
    // =======================================================================
    describe('serialization round-trip identity', () => {
        it('toJSON/fromJSON preserves vertex, edge, and face counts', () => {
            fc.assert(
                fc.property(
                    fc.integer({ min: 2, max: 10 }),
                    fc.array(arbVector3, { minLength: 10, maxLength: 20 }),
                    (chainLen, positions) => {
                        const mesh = new HalfEdgeMesh();
                        const root = mesh.addVertex(positions[0].clone());
                        let prev = root;

                        // Build a chain of connected vertices
                        for (let i = 1; i < Math.min(chainLen, positions.length); i++) {
                            fc.pre(!chordHasNoBearing(prev.position, positions[i]));
                            const { vertex } = mesh.makeEdgeVertex(prev, positions[i].clone());
                            prev = vertex;
                        }

                        const json = mesh.toJSON();

                        const restored = new HalfEdgeMesh();
                        restored.fromJSON(json);

                        const json2 = restored.toJSON();

                        expect(json2.vertices.length).toBe(json.vertices.length);
                        expect(json2.halfEdges.length).toBe(json.halfEdges.length);
                        expect(json2.faces.length).toBe(json.faces.length);
                    }
                ),
                { numRuns: 50 }
            );
        });
    });

    // =======================================================================
    // 3. splitEdge always increases vertex count by 1
    // =======================================================================
    describe('splitEdge increases vertex count by 1', () => {
        it('splitting any edge adds exactly one vertex and mesh stays valid', () => {
            fc.assert(
                fc.property(
                    arbVector3,
                    arbVector3,
                    arbVector3,
                    (p1, p2, splitPos) => {
                        const mesh = new HalfEdgeMesh();
                        const v1 = mesh.addVertex(p1.clone());
                        fc.pre(!chordHasNoBearing(v1.position, p2));
                        // Splitting at either end would make a zero-length edge (rule 40).
                        fc.pre(!chordHasNoBearing(p1, splitPos) && !chordHasNoBearing(p2, splitPos));
                        const { edge } = mesh.makeEdgeVertex(v1, p2.clone());

                        const vertsBefore = mesh.vertices.size;

                        // edge points v1 -> v2; split it
                        mesh.splitEdge(edge, splitPos.clone());

                        expect(mesh.vertices.size).toBe(vertsBefore + 1);

                        const errors = validateMesh(mesh);
                        expect(errors).toEqual([]);
                    }
                ),
                { numRuns: 50 }
            );
        });
    });

    // =======================================================================
    // 4. Vertex positions preserved through serialization
    // =======================================================================
    describe('vertex positions preserved through serialization', () => {
        it('every vertex position matches after toJSON/fromJSON round-trip', () => {
            fc.assert(
                fc.property(
                    fc.array(arbVector3, { minLength: 1, maxLength: 15 }),
                    (positions) => {
                        const mesh = new HalfEdgeMesh();

                        // Add vertices and optionally connect them
                        const root = mesh.addVertex(positions[0].clone());
                        let prev = root;
                        for (let i = 1; i < positions.length; i++) {
                            fc.pre(!chordHasNoBearing(prev.position, positions[i]));
                            const { vertex } = mesh.makeEdgeVertex(prev, positions[i].clone());
                            prev = vertex;
                        }

                        // Collect original positions keyed by ID
                        const originalPositions = new Map<string, [number, number, number]>();
                        for (const [id, v] of mesh.vertices) {
                            originalPositions.set(id, [v.position.x, v.position.y, v.position.z]);
                        }

                        // Round-trip
                        const json = mesh.toJSON();
                        const restored = new HalfEdgeMesh();
                        restored.fromJSON(json);

                        // Check every vertex position
                        for (const [id, [ox, oy, oz]] of originalPositions) {
                            const rv = restored.vertices.get(id);
                            expect(rv).toBeDefined();
                            expect(rv!.position.x).toBe(ox);
                            expect(rv!.position.y).toBe(oy);
                            expect(rv!.position.z).toBe(oz);
                        }
                    }
                ),
                { numRuns: 50 }
            );
        });
    });

    // =======================================================================
    // 5. addVertex is idempotent on mesh validity
    // =======================================================================
    describe('addVertex is idempotent on mesh validity', () => {
        it('adding any number of random vertices to a valid mesh keeps it valid', () => {
            fc.assert(
                fc.property(
                    fc.array(arbVector3, { minLength: 1, maxLength: 20 }),
                    (positions) => {
                        const mesh = new HalfEdgeMesh();

                        for (const pos of positions) {
                            mesh.addVertex(pos.clone());
                            const errors = validateMesh(mesh);
                            expect(errors).toEqual([]);
                        }

                        // Final check: vertex count matches
                        expect(mesh.vertices.size).toBe(positions.length);
                    }
                ),
                { numRuns: 50 }
            );
        });
    });
});
