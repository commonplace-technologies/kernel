/**
 * `overlapLoopOn` on a flat face: the other face's arcs, a hair off this
 * face's plane, are put on it (ABC 0007 00073076).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import type { ImprintCurve } from './Imprint';
import { overlapLoopOn } from './CoaxialOverlap';
import { pointOnArc } from '../math/ArcMath';

const V = (x: number, y: number, z = 0) => new Vector3(x, y, z);

function square(k: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const pts = [V(0, 0), V(k, 0), V(k, k), V(0, k)];
    const vs = [mesh.addVertex(pts[0])];
    for (let i = 1; i < pts.length; i++) vs.push(mesh.makeEdgeVertex(vs[i - 1], pts[i]).vertex);
    mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
    return mesh;
}

/** A quarter circle about the square's middle, its plane tilted by `tilt` rad about x and lifted by `lift`. */
function arc(k: number, tilt: number, lift: number): ImprintCurve {
    const normal = V(0, -Math.sin(tilt), Math.cos(tilt));
    const curve: ArcCurve = { type: 'arc', center: V(0.5 * k, 0.5 * k, lift), normal, radius: 0.25 * k, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: V(1, 0, 0) };
    return { curve, start: pointOnArc(curve, 0), end: pointOnArc(curve, 1) };
}

describe('overlapLoopOn: an arc a hair off a flat face', () => {
    for (const k of [1, 1e-2, 100]) {
        it(`is put on the face's plane (scale ${k})`, () => {
            const mesh = square(k);
            const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).length === 4)!;
            const z = face.outerLoop!.vertex.position.z;
            const [out] = overlapLoopOn(mesh, face, [arc(k, 3e-8, 5e-10 * k)]);
            const a = out.curve as ArcCurve;
            expect(Math.abs(a.normal.z)).toBe(1);
            expect(a.center.z).toBe(z);
            expect(a.refAxis.dot(a.normal)).toBe(0);
            for (const t of [0, 0.5, 1]) expect(Math.abs(pointOnArc(a, t).z - z)).toBeLessThan(1e-15 * k);
            expect(out.start.z).toBe(z);
            expect(out.end.z).toBe(z);
        });
    }

    it('leaves an arc tilted by more than a hair', () => {
        const mesh = square(1);
        const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).length === 4)!;
        const ic = arc(1, 1e-3, 0);
        expect(overlapLoopOn(mesh, face, [ic])[0]).toBe(ic);
    });

    it('leaves an arc already on the plane', () => {
        const mesh = square(1);
        const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).length === 4)!;
        const ic = arc(1, 0, 0);
        expect(overlapLoopOn(mesh, face, [ic])[0]).toBe(ic);
    });
});
