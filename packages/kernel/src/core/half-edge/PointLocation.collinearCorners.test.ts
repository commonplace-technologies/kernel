/**
 * A flat face whose corners all lie on one line: an arch standing on its
 * base, the base split where other cuts reached it (ABC 00069286: the
 * outer arch a B-spline wall cuts from a box's side, its base split at the
 * feet of the inner arch). The corners span no plane, so the face was
 * read as containing nothing, and the inner arch was dropped as outside
 * it. The plane is read off the densified boundary.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { newEntityId } from './EntityId';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { ArcCurve, EdgeCurve } from './EdgeCurve';
import { writeRingFromThreading } from './VertexRing';
import { pointInFaceTrimmedTriState, prepareFaceTrimmedTriState } from './PointLocation';

const half = (mesh: HalfEdgeMesh, to: Vertex, curve: EdgeCurve): HalfEdge => {
    const h: HalfEdge = { id: newEntityId(), vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
    mesh.halfEdges.set(h.id, h);
    return h;
};

/** The arch of radius `r` over the x axis in the plane z = 0, its base split at ±r/2. */
function arch(r: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const xs = [r, -r, -r / 2, r / 2];
    const vs = xs.map((x) => mesh.addVertex(new Vector3(x, 0, 0)));
    const top: ArcCurve = {
        type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: r,
        startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    };
    const curves: EdgeCurve[] = [top, { type: 'line' }, { type: 'line' }, { type: 'line' }];
    const loop = curves.map((c, i) => half(mesh, vs[(i + 1) % 4], c));
    const twins = curves.map((c, i) => half(mesh, vs[i], c));
    loop.forEach((h, i) => {
        h.twin = twins[i]; twins[i].twin = h;
        h.next = loop[(i + 1) % 4]; h.prev = loop[(i + 3) % 4];
        twins[i].next = twins[(i + 3) % 4]; twins[i].prev = twins[(i + 1) % 4];
    });
    vs.forEach((v, i) => { v.halfEdge = twins[i].twin; });
    const face: Face = { id: newEntityId(), outerLoop: loop[0], innerLoops: [], surface: { kind: 'planar' } } as Face;
    for (const h of loop) h.face = face;
    mesh.faces.set(face.id, face);
    writeRingFromThreading([...loop, ...twins]);
    return { mesh, face };
}

describe('a flat face whose corners lie on one line', () => {
    for (const k of [1, 1e-2, 50]) {
        it(`scale ${k}: a point under the arch is inside, one above it outside`, () => {
            const { mesh, face } = arch(k);
            const inside = new Vector3(0, 0.5 * k, 0), above = new Vector3(0, 1.5 * k, 0), below = new Vector3(0, -0.5 * k, 0);
            const test = prepareFaceTrimmedTriState(mesh, face);
            expect(test(inside)).toBe('inside');
            expect(test(above)).toBe('outside');
            expect(test(below)).toBe('outside');
            expect(pointInFaceTrimmedTriState(mesh, inside, face)).toBe('inside');
        });
    }
});
