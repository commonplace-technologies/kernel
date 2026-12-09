/**
 * A flat annulus whose outer loop is one whole circle reads that circle's
 * sense off its hole (`EdgeTessellation.wallPropagatedSense`). Once the
 * hole is cut into arcs (ABC 00060961: a gear's disc cut by a box, its
 * bore in seven arcs) the hole is no whole conic, and its winding is read
 * off its corners and its arcs' midpoints.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { newEntityId } from './EntityId';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { ArcCurve, EdgeCurve } from './EdgeCurve';
import { selfLoopArcForward } from './EdgeTessellation';
import { loopWindingVector } from './LoopWinding';

const half = (mesh: HalfEdgeMesh, to: Vertex, curve: EdgeCurve): HalfEdge => {
    const h: HalfEdge = { id: newEntityId(), vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
    mesh.halfEdges.set(h.id, h);
    return h;
};

const arc = (r: number, start: number, sweep: number): ArcCurve => ({
    type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0), radius: r, startAngle: start, sweepAngle: sweep,
});

/** A disc of radius 2k in z = 0 with a bore of radius k in three arcs, the bore walked clockwise (`cw`) or not. */
function annulus(k: number, cw: boolean): { outer: HalfEdge; hole: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    const rim = mesh.addVertex(new Vector3(2 * k, 0, 0));
    const outer = half(mesh, rim, arc(2 * k, 0, 2 * Math.PI));
    outer.next = outer; outer.prev = outer;
    const angles = [0, 1, 2].map((i) => (2 * Math.PI * i) / 3);
    const vs = angles.map((a) => mesh.addVertex(new Vector3(k * Math.cos(a), k * Math.sin(a), 0)));
    const order = cw ? [0, 2, 1] : [0, 1, 2];
    const loop = order.map((i, j) => {
        const to = order[(j + 1) % 3];
        // The arc between the two corners, the short way (a third of a turn), whichever way the loop walks it.
        const lo = cw ? angles[to] : angles[i];
        return half(mesh, vs[to], arc(k, lo, (2 * Math.PI) / 3));
    });
    loop.forEach((h, j) => { h.next = loop[(j + 1) % 3]; h.prev = loop[(j + 2) % 3]; });
    const face: Face = { id: newEntityId(), outerLoop: outer, innerLoops: [loop[0]], surface: { kind: 'planar' } } as Face;
    for (const h of [outer, ...loop]) h.face = face;
    const outerTwin = half(mesh, rim, outer.curve);
    outer.twin = outerTwin; outerTwin.twin = outer; outerTwin.next = outerTwin; outerTwin.prev = outerTwin;
    mesh.faces.set(face.id, face);
    return { outer, hole: loop[0] };
}

describe('a whole-circle rim read off a hole cut into arcs', () => {
    for (const k of [1, 1e-3, 100]) {
        it(`scale ${k}: the rim winds against the bore`, () => {
            for (const cw of [true, false]) {
                const { outer, hole } = annulus(k, cw);
                const w = loopWindingVector(hole);
                expect(w).not.toBeNull();
                expect(Math.sign(w!.z)).toBe(cw ? -1 : 1);
                expect(selfLoopArcForward(outer)).toBe(cw);
            }
        });
    }
});
