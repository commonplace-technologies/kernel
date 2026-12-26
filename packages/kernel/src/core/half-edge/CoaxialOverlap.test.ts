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
import { addHelicalStrip } from './HelicalStrip.testutil';
import { cylinder } from './RevolvedSolids.testutil';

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

describe('overlapLoopOn: an edge a hair off a curved wall, within its tube', () => {
    // A line up a cylinder's wall 0.02 across (an imported part's size), 2e-7
    // outside it: the wall's own test holds a point to a few 1e-9, the edge's
    // tube (ADR-126) is 5e-7 (ABC 0007 00072680).
    const k = 0.02;
    const up = (tube?: number): ImprintCurve => {
        const r = k + 2e-7, a = 0.7;
        const start = V(r * Math.cos(a), r * Math.sin(a), 0.2 * k), end = V(r * Math.cos(a), r * Math.sin(a), 0.8 * k);
        return { curve: { type: 'line' }, start, end, ...(tube === undefined ? {} : { tube }) } as ImprintCurve;
    };
    const wallOf = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].find((f) => f.surface.kind !== 'planar')!;
    const length = (out: ImprintCurve[]) => out.reduce((s, c) => s + c.start.distanceTo(c.end), 0);

    it('keeps the whole edge, read within its tube', () => {
        const mesh = cylinder(k, k);
        const out = overlapLoopOn(mesh, wallOf(mesh), [up(5e-7)]);
        expect(length(out)).toBeCloseTo(0.6 * k, 12);
        expect(out.every((c) => c.tube === 5e-7)).toBe(true);
    });

    it("keeps an exact edge within the Boolean's band of the wall", () => {
        const mesh = cylinder(k, k);
        expect(length(overlapLoopOn(mesh, wallOf(mesh), [up()], new Map(), 3e-7))).toBeCloseTo(0.6 * k, 12);
    });

    it('leaves out an exact edge as far off', () => {
        const mesh = cylinder(k, k);
        expect(length(overlapLoopOn(mesh, wallOf(mesh), [up()]))).toBeLessThan(0.5 * k);
    });
});

describe("overlapLoopOn: a curved face's own edges, laid on it", () => {
    // The copy of a thread's flank that starts the solid its push sweeps (ABC 0007 00076995): each
    // edge would be clipped point by point, and then dropped for lying along the edge already there.
    const flank = () => {
        const mesh = new HalfEdgeMesh();
        return { mesh, face: addHelicalStrip(mesh, { turns: 1, pitch: 0.25, z0: 0, r0: 1, r1: 1.2, phase: 0 }) };
    };
    const copies = (off: number): ImprintCurve[] => {
        const { mesh, face } = flank();
        const by = V(0, 0, off);
        return mesh.getFaceHalfEdges(face, 'outer').map((h) => ({
            curve: h.curve.type === 'bezier-cubic' ? { ...h.curve, controls: h.curve.controls.map((c) => c.clone().add(by)) } : h.curve,
            start: h.vertex.position.clone().add(by), end: h.twin!.vertex.position.clone().add(by),
        }) as ImprintCurve);
    };

    it('lays none of them, a rounding off or not, walked either way', () => {
        const { mesh, face } = flank();
        for (const off of [0, 1e-15]) {
            const curved = copies(off).filter((c) => c.curve.type === 'bezier-cubic');
            expect(curved.length).toBe(16);
            expect(overlapLoopOn(mesh, face, curved, new Map(), 1e-9)).toEqual([]);
        }
    });
});
