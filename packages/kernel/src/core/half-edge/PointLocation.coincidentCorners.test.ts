/**
 * A flat face whose first two corners coincide: the ends of an edge
 * collapsed to a point (ABC 0007 00070634: a side face of a cut, an
 * earlier push's edge left 0 long at its first corner). The plane frame's
 * first axis was the direction from the first corner to the second, and
 * with none the face read every point as outside: the push's cut across
 * it was left as two points, the cut curve beside it hung loose, and the
 * subtract refused `sew:reverse-unsupported`. The axis is read from the
 * first corner to the next one apart from it.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { writeRingFromThreading } from './VertexRing';
import { prepareFaceTrimmedTriState } from './PointLocation';

let nextId = 0;
const newId = (): string => `cc-${nextId++}`;

const half = (mesh: HalfEdgeMesh, to: Vertex, curve: EdgeCurve): HalfEdge => {
    const h: HalfEdge = { id: newId(), vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
    mesh.halfEdges.set(h.id, h);
    return h;
};

/** The square of side `k` in the plane y = 0, its first corner doubled by an edge of no length. */
function squareWithCollapsedEdge(k: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const ps = [[0, 0], [0, 0], [k, 0], [k, k], [0, k]];
    const vs = ps.map(([x, z]) => mesh.addVertex(new Vector3(x, 0, z)));
    const n = vs.length;
    const loop = vs.map((_, i) => half(mesh, vs[(i + 1) % n], { type: 'line' }));
    const twins = vs.map((v) => half(mesh, v, { type: 'line' }));
    loop.forEach((h, i) => {
        h.twin = twins[i]; twins[i].twin = h;
        h.next = loop[(i + 1) % n]; h.prev = loop[(i + n - 1) % n];
        twins[i].next = twins[(i + n - 1) % n]; twins[i].prev = twins[(i + 1) % n];
    });
    vs.forEach((v, i) => { v.halfEdge = twins[i].twin; });
    const face: Face = { id: newId(), outerLoop: loop[n - 1], innerLoops: [], surface: { kind: 'planar' } } as Face;
    for (const h of loop) h.face = face;
    mesh.faces.set(face.id, face);
    writeRingFromThreading([...loop, ...twins]);
    return { mesh, face };
}

describe('a flat face whose first two corners coincide', () => {
    for (const k of [1, 1e-3, 50]) {
        it(`scale ${k}: a point inside the square is inside, one beyond it outside`, () => {
            const { mesh, face } = squareWithCollapsedEdge(k);
            expect(mesh.getFaceVertices(face, 'outer')[0].position.distanceTo(mesh.getFaceVertices(face, 'outer')[1].position)).toBe(0);
            const test = prepareFaceTrimmedTriState(mesh, face);
            expect(test(new Vector3(0.5 * k, 0, 0.5 * k))).toBe('inside');
            expect(test(new Vector3(0.9 * k, 0, 0.1 * k))).toBe('inside');
            expect(test(new Vector3(1.5 * k, 0, 0.5 * k))).toBe('outside');
        });
    }
});
