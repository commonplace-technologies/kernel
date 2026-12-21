/**
 * `kernelQuery` on an edge with more than one use (ADR-110).
 *
 * The query names an edge by `edgeOf` (the smallest id over the halves of
 * every use) and reads its faces with `facesAroundEdge`, so on a fin
 * joined to a box edge every reader agrees: one id for the shared edge
 * from any of its halves, three faces on it, and ADR-110 D5's edge count.
 * On an edge with one use nothing changes (`KernelQuery.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { kernelQuery, type Point3 } from './KernelQuery';
import { edgeOf, facesAroundEdge } from './RadialRingCore';
import { RADIAL_FIXTURES, RADIAL_FRAMES } from './RadialFixtures.testutil';

const ids = (hs: readonly { id: string }[]) => new Set(hs.map((x) => x.id));

for (const [frameName, f] of Object.entries(RADIAL_FRAMES)) {
    describe(`kernelQuery on shared edges (${frameName})`, () => {
        for (const [name, build] of Object.entries(RADIAL_FIXTURES)) {
            describe(name, () => {
                it('counts and lists each edge once, under its edgeOf id', () => {
                    const { mesh, expected } = build(f);
                    const q = kernelQuery(mesh)!;
                    const edges = new Set<HalfEdge>();
                    for (const h of mesh.halfEdges.values()) edges.add(edgeOf(h));
                    expect(q.counts().edgeCount).toBe(expected.E);
                    expect(q.counts().edgeCount).toBe(edges.size);
                    expect(new Set(q.edgeIds())).toEqual(ids([...edges]));
                    expect(q.edgeIds()).toHaveLength(edges.size);
                    for (const h of mesh.halfEdges.values()) expect(q.edgeIdOf(h.id)).toBe(edgeOf(h).id);
                });

                it('gives each edge every face around it', () => {
                    const { mesh } = build(f);
                    const q = kernelQuery(mesh)!;
                    for (const h of mesh.halfEdges.values()) {
                        expect(new Set(q.edge(h.id)!.faceIds)).toEqual(ids(facesAroundEdge(h)));
                    }
                });

                it('names edges by the same id from faces, vertices and rings', () => {
                    const { mesh } = build(f);
                    const q = kernelQuery(mesh)!;
                    const all = new Set(q.edgeIds());
                    for (const id of q.faceIds()) for (const e of q.face(id)!.edgeIds) expect(all.has(e)).toBe(true);
                    for (const id of q.vertexIds()) {
                        for (const e of q.vertex(id)!.edgeIds) expect(all.has(e)).toBe(true);
                        for (const m of q.vertexRing(id) ?? []) expect(all.has(m.edgeId)).toBe(true);
                    }
                    for (const body of q.bodies()) for (const e of body.edgeIds) expect(all.has(e)).toBe(true);
                });
            });
        }

        it('a box with a fin: 15 edges, three faces on the upright, one pick id', () => {
            const { mesh, shared } = RADIAL_FIXTURES['a box with a fin on one edge'](f);
            const q = kernelQuery(mesh)!;
            expect(q.counts().edgeCount).toBe(15);
            const h = shared[0];
            const id = edgeOf(h).id;
            const halves = [...mesh.halfEdges.values()].filter((x) => edgeOf(x) === edgeOf(h));
            expect(halves.length).toBe(4);
            for (const x of halves) {
                expect(q.edgeIdOf(x.id)).toBe(id);
                expect(q.edge(x.id)!.faceIds).toHaveLength(3);
            }
            // A level ray through the upright's midpoint, from outside the box
            // and off the fin; inside the box it meets no other edge.
            const lo = h.twin!.vertex.position, hi = h.vertex.position;
            const mid = lo.clone().add(hi).multiplyScalar(0.5);
            const dir = f.u.clone().addScaledVector(f.v, 0.3).normalize();
            const origin = mid.clone().addScaledVector(dir, 10 * f.s);
            const tuple = (v: Vector3): Point3 => [v.x, v.y, v.z];
            const hit = q.pickEdge(tuple(origin), tuple(dir.clone().negate()), 0.01 * f.s);
            expect(hit?.edgeId).toBe(id);
        });
    });
}
