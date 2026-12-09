/**
 * Loft with curved profile edges.
 *
 * `loftFaceToProfile` lofts a profile whose edges are arcs (a disc, a
 * square with a bowed side) to a target given with its own edge curves:
 * each side strip is ruled between the source edge and the target edge,
 * and the top loop carries the target's curves. Ground truth: the frustum
 * and prism volumes in closed form, and every top edge on the target
 * curve it was given.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve, EdgeCurve } from './EdgeCurve';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { loftFaceToProfile } from './Loft';

const Z = new Vector3(0, 0, 1);

function circle(center: Vector3, radius: number, refAxis = new Vector3(1, 0, 0)): ArcCurve {
    return { type: 'arc', center, normal: Z.clone(), radius, startAngle: 0, sweepAngle: 2 * Math.PI, refAxis };
}

/** The unit square at height `z` with its +x side bowed out to the arc through all four corners. */
function bowed(mesh: HalfEdgeMesh, z: number): Face {
    const v0 = mesh.addVertex(new Vector3(-1, -1, z));
    const v1 = mesh.makeEdgeVertex(v0, new Vector3(1, -1, z)).vertex;
    const v2 = mesh.addVertex(new Vector3(1, 1, z));
    mesh.makeArcEdge(v1, v2, bowArc(z));
    const v3 = mesh.makeEdgeVertex(v2, new Vector3(-1, 1, z)).vertex;
    return mesh.makeFaceEdge(v3, v0).face!;
}

function bowArc(z: number): ArcCurve {
    return {
        type: 'arc', center: new Vector3(0, 0, z), normal: Z.clone(), radius: Math.SQRT2,
        startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, -1, 0).normalize(),
    };
}

/** Area of the bowed square: the square plus the circular segment beyond x = 1, r²(θ − sin θ)/2 = π/2 − 1. */
const BOWED_AREA = 3 + Math.PI / 2;

describe('Loft with curved profile edges', () => {
    it('a disc to a larger disc above it: a frustum of one ruled wall and two discs, the top on the target circle', () => {
        const mesh = new HalfEdgeMesh();
        const disc = mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, Z.clone()).face;
        const ring = mesh.getFaceVertices(disc);
        expect(ring).toHaveLength(1);
        const top = circle(new Vector3(0, 0, 3), 2);
        const start = ring[0].position.clone().setLength(2).setZ(3);
        const r = loftFaceToProfile(mesh, disc, [start], { targetCurves: [top] });
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(3);
        expect(r.sideFaces).toHaveLength(1);
        expect(r.sideFaces[0].surface.kind).toBe('ruled');
        const [h] = mesh.getFaceHalfEdges(r.topFace, 'outer');
        expect(h.curve.type).toBe('arc');
        expect((h.curve as ArcCurve).radius).toBe(2);
        expect((h.curve as ArcCurve).center.z).toBe(3);
        // A frustum: πh/3 (R² + Rr + r²) = 7π, to the tessellation.
        expect(Math.abs(computeSignedVolume(mesh)) / (7 * Math.PI)).toBeCloseTo(1, 2);
    });

    it('a bowed square moved straight up keeps its arc, moved with it (no target curves needed)', () => {
        const mesh = new HalfEdgeMesh();
        const src = bowed(mesh, 0);
        const top = mesh.getFaceVertices(src).map((v) => v.position.clone().add(new Vector3(0.5, 0, 3)));
        const r = loftFaceToProfile(mesh, src, top);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const arcs = mesh.getFaceHalfEdges(r.topFace, 'outer').filter((h) => h.curve.type === 'arc');
        expect(arcs).toHaveLength(1);
        const c = arcs[0].curve as ArcCurve;
        expect(c.center.distanceTo(new Vector3(0.5, 0, 3))).toBeLessThan(1e-12);
        for (const v of [arcs[0].vertex, arcs[0].twin!.vertex]) {
            expect(Math.abs(v.position.distanceTo(c.center) - c.radius)).toBeLessThan(1e-12);
        }
        expect(Math.abs(computeSignedVolume(mesh)) / (BOWED_AREA * 3)).toBeCloseTo(1, 2);
    });

    it('a bowed square to a plain square, given the square\'s lines: the bowed side is ruled arc to line', () => {
        const mesh = new HalfEdgeMesh();
        const src = bowed(mesh, 0);
        const top = mesh.getFaceVertices(src).map((v) => v.position.clone().setZ(3));
        const lines: EdgeCurve[] = top.map(() => ({ type: 'line' }));
        const r = loftFaceToProfile(mesh, src, top, { targetCurves: lines });
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.getFaceHalfEdges(r.topFace, 'outer').every((h) => h.curve.type === 'line')).toBe(true);
        expect(r.sideFaces.every((f) => f.surface.kind === 'ruled')).toBe(true);
        // Half the segment survives on average along a linear blend: (4 + seg/2)·3.
        const seg = BOWED_AREA - 4;
        expect(Math.abs(computeSignedVolume(mesh)) / ((4 + seg / 2) * 3)).toBeCloseTo(1, 2);
    });

    it('a curved source with no target curves and targets that are not a translate is refused, the mesh untouched', () => {
        const mesh = new HalfEdgeMesh();
        const src = bowed(mesh, 0);
        const top = mesh.getFaceVertices(src).map((v) => v.position.clone().multiplyScalar(2).setZ(3));
        const before = JSON.stringify(mesh.toJSON());
        expect(() => loftFaceToProfile(mesh, src, top)).toThrow(/give the target's edge curve/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
