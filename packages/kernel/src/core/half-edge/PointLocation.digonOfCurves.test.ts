/**
 * A flat face bounded by two curves that are not conics: the island a
 * box's flat side cuts round a boss, its two section curves meeting at two
 * points (ABC 00069950 subtract). With fewer than three corners and no arc
 * to give the plane, the face read as containing nothing, so the hole the
 * boss's bore left inside it stayed in the host face, nested inside the
 * island's hole (rule 8f). The plane is read off the densified boundary.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { newEntityId } from './EntityId';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { writeRingFromThreading } from './VertexRing';
import { pointInFaceTrimmedTriState, prepareFaceTrimmedTriState } from './PointLocation';

const half = (mesh: HalfEdgeMesh, to: Vertex, curve: EdgeCurve): HalfEdge => {
    const h: HalfEdge = { id: newEntityId(), vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
    mesh.halfEdges.set(h.id, h);
    return h;
};

/** A cubic Bézier bulging by `bulge` (along y) from `a` to `b`, in the plane z = 0. */
const bow = (a: Vector3, b: Vector3, bulge: number): EdgeCurve => ({
    type: 'rational-bezier-cubic',
    controls: [a.clone(), a.clone().lerp(b, 1 / 3).setY(bulge), a.clone().lerp(b, 2 / 3).setY(bulge), b.clone()],
    weights: [1, 1, 1, 1],
});

/** A lens of half-width `r` along x: two Bézier edges between (±r, 0, 0), bulging up and down. */
function lens(r: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const p = mesh.addVertex(new Vector3(r, 0, 0));
    const q = mesh.addVertex(new Vector3(-r, 0, 0));
    // p → q over the top, q → p under the bottom: counter-clockwise about +z.
    const curves = [bow(p.position, q.position, r), bow(q.position, p.position, -r)];
    const ends = [q, p];
    const loop = curves.map((c, i) => half(mesh, ends[i], c));
    const twins = curves.map((c, i) => half(mesh, ends[1 - i], c));
    loop.forEach((h, i) => {
        h.twin = twins[i]; twins[i].twin = h;
        h.next = loop[1 - i]; h.prev = loop[1 - i];
        twins[i].next = twins[1 - i]; twins[i].prev = twins[1 - i];
    });
    p.halfEdge = loop[0]; q.halfEdge = loop[1];
    const face: Face = { id: newEntityId(), outerLoop: loop[0], innerLoops: [], surface: { kind: 'planar' } } as Face;
    for (const h of loop) h.face = face;
    mesh.faces.set(face.id, face);
    writeRingFromThreading([...loop, ...twins]);
    return { mesh, face };
}

describe('a flat face bounded by two non-conic curves', () => {
    for (const k of [1, 1e-3, 50]) {
        it(`scale ${k}: a point inside the lens is inside, points beyond it outside`, () => {
            const { mesh, face } = lens(k);
            const test = prepareFaceTrimmedTriState(mesh, face);
            expect(test(new Vector3(0, 0.3 * k, 0))).toBe('inside');
            expect(test(new Vector3(0.5 * k, -0.2 * k, 0))).toBe('inside');
            expect(test(new Vector3(0, 1.2 * k, 0))).toBe('outside');
            expect(test(new Vector3(1.5 * k, 0, 0))).toBe('outside');
            expect(test(new Vector3(0, 0.3 * k, 0.1 * k))).toBe('outside');
            expect(pointInFaceTrimmedTriState(mesh, new Vector3(0, -0.3 * k, 0), face)).toBe('inside');
        });
    }
});
