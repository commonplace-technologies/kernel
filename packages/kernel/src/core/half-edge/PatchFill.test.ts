/**
 * ADR-117 D3 — a frame of four existing edges filled with its Coons patch,
 * on those edges: the box with its lid taken off and its four top edges
 * bowed up into arcs closes again under one curved face.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { setEdgeCurve } from './RadialRingCore';
import { validateMesh } from './MeshValidator';
import { fillFrameDivided, fillFrameWithPatch, planFrameDivision, type PatchFillResult } from './PatchFill';
import { pointOnArc } from '../math/ArcMath';
import type { ArcCurve } from './EdgeCurve';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { rationalBezierBicubicPatchFaceToMathPatch, isRationalBezierBicubicPatchFace } from './FaceSurface';

const UP = new Vector3(0, 0, 1);

/** The arc of `sweep` from `a` to `b` in their vertical plane, bowed up. */
function bowedArc(a: Vector3, b: Vector3, sweep: number): ArcCurve {
    const half = sweep / 2;
    const r = a.distanceTo(b) / (2 * Math.sin(half));
    const center = a.clone().add(b).multiplyScalar(0.5).addScaledVector(UP, -r * Math.cos(half));
    const ref = a.clone().sub(center).divideScalar(r);
    const toB = b.clone().sub(center).divideScalar(r);
    const bin = toB.addScaledVector(ref, -Math.cos(sweep)).divideScalar(Math.sin(sweep));
    return { type: 'arc', center, normal: ref.clone().cross(bin).normalize(), radius: r, startAngle: 0, sweepAngle: sweep, refAxis: ref };
}

/**
 * A unit box with its lid removed, the lid's edges bowed up into arcs:
 * `sweep[k]` for the k-th edge of the lid's loop (0 keeps it straight).
 */
function openBox(sweep: number | readonly number[]): { mesh: HalfEdgeMesh; frame: HalfEdge[] } {
    const sweeps = typeof sweep === 'number' ? [sweep, sweep, sweep, sweep] : sweep;
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const lid = [...mesh.faces.values()].find((f: Face) =>
        mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;
    const frame = mesh.getFaceHalfEdges(lid, 'outer');
    frame.forEach((h, k) => {
        if (sweeps[k] > 0) setEdgeCurve(h, bowedArc(h.twin!.vertex.position, h.vertex.position, sweeps[k]));
    });
    // The walls stay flat: each arc lies in its wall's plane.
    for (const h of frame) h.twin!.face!.surface = { kind: 'planar' };
    for (const h of frame) h.face = null;
    mesh.faces.delete(lid.id);
    mesh.spatialIndex.remove(lid.id);
    return { mesh, frame };
}

const DEG = Math.PI / 180;

function filled(mesh: HalfEdgeMesh, frame: HalfEdge[]): PatchFillResult {
    const r = fillFrameWithPatch(mesh, frame[0]);
    if (typeof r === 'string') throw new Error(r);
    expect(mesh.faces.size).toBe(6);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return r;
}

/** The patch's four sides lie on the frame's arcs; its middle bows up. */
function expectOnArcs(face: Face, frame: HalfEdge[]): void {
    if (!face.surface || !isRationalBezierBicubicPatchFace(face.surface)) throw new Error('not a patch');
    const patch = rationalBezierBicubicPatchFaceToMathPatch(face.surface);
    const sides: [HalfEdge, (t: number) => Vector3][] = [
        [frame[0], (t) => pointOnRationalBezierBicubic(patch, t, 0)],
        [frame[1], (t) => pointOnRationalBezierBicubic(patch, 1, t)],
        [frame[2], (t) => pointOnRationalBezierBicubic(patch, t, 1)],
        [frame[3], (t) => pointOnRationalBezierBicubic(patch, 0, t)],
    ];
    for (const [h, at] of sides) {
        const arc = h.curve as ArcCurve;
        for (let k = 0; k <= 8; k++) {
            const p = at(k / 8);
            expect(p.distanceTo(arc.center)).toBeCloseTo(arc.radius, 9);
            expect(p.clone().sub(arc.center).dot(arc.normal)).toBeCloseTo(0, 9);
        }
    }
    expect(pointOnRationalBezierBicubic(patch, 0.5, 0.5).z).toBeGreaterThan(1);
}

describe('fillFrameWithPatch (ADR-117 D3, D6)', () => {
    it('opposite arcs translates of each other: the translation surface, on the arcs exactly', () => {
        const { mesh, frame } = openBox(60 * DEG);
        const { face, fill } = filled(mesh, frame);
        expect(fill).toBe('translation');
        expectOnArcs(face, frame);
        // a(u) + b(v) − a(0): the middle is lifted by both arcs' sags.
        const sag = 0.5 * Math.tan(15 * DEG);
        if (!isRationalBezierBicubicPatchFace(face.surface)) return;
        const mid = pointOnRationalBezierBicubic(rationalBezierBicubicPatchFaceToMathPatch(face.surface), 0.5, 0.5);
        expect(mid.z).toBeCloseTo(1 + 2 * sag, 9);
    });

    it('opposite arcs of different turns: the Coons patch, on the arcs exactly', () => {
        const { mesh, frame } = openBox([60 * DEG, 40 * DEG, 30 * DEG, 50 * DEG]);
        const { face, fill } = filled(mesh, frame);
        expect(fill).toBe('doubly-curved');
        expectOnArcs(face, frame);
    });

    it('two straight opposite sides: the ruled face between the arcs', () => {
        const { mesh, frame } = openBox([60 * DEG, 0, 30 * DEG, 0]);
        const { face, fill } = filled(mesh, frame);
        expect(fill).toBe('ruled');
        expect(face.surface?.kind).toBe('ruled');
    });

    it('a flat frame: a planar face', () => {
        const { mesh, frame } = openBox(0);
        const { face, fill } = filled(mesh, frame);
        expect(fill).toBe('planar');
        expect(face.surface?.kind ?? 'planar').toBe('planar');
    });

    it('a doubly curved frame whose net has a weight that is not positive is refused, and the mesh left as it was', () => {
        const { mesh, frame } = openBox([160 * DEG, 150 * DEG, 140 * DEG, 165 * DEG]);
        expect(fillFrameWithPatch(mesh, frame[0])).toBe('weight-not-positive');
        expect(mesh.faces.size).toBe(5);
        expect(frame.every((h) => h.face === null)).toBe(true);
    });

    it('the same wide arcs as translates are filled: the translation net has no such limit', () => {
        const { mesh, frame } = openBox(160 * DEG);
        expect(filled(mesh, frame).fill).toBe('translation');
    });

    it('refuses a loop that is not four faceless half-edges', () => {
        const { mesh, frame } = openBox(Math.PI / 3);
        expect(fillFrameWithPatch(mesh, frame[0].twin!)).toBe('not-a-frame');
        const mesh2 = new HalfEdgeMesh();
        addCuboidShell(mesh2, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const anyFace = [...mesh2.faces.values()][0];
        expect(fillFrameWithPatch(mesh2, anyFace.outerLoop!)).toBe('not-a-frame');
        expect(mesh.faces.size).toBe(5);
    });

    describe('a frame too deep for one patch, divided (D2, option A)', () => {
        const deep = [160 * DEG, 150 * DEG, 140 * DEG, 165 * DEG];

        it('is planned as two doubly curved pieces with one arc divider, the mesh untouched', () => {
            const { mesh, frame } = openBox(deep);
            const plan = planFrameDivision(frame[0]);
            if (typeof plan === 'string') throw new Error(plan);
            expect(plan.pieces.map((p) => p.fill)).toEqual(['doubly-curved', 'doubly-curved']);
            expect(plan.dividers).toHaveLength(1);
            expect(plan.dividers[0].curve.type).toBe('arc');
            expect(mesh.faces.size).toBe(5);
            expect(frame.every((h) => h.face === null)).toBe(true);
        });

        it('fills as two patches joined along the divider, closed and valid', () => {
            const { mesh, frame } = openBox(deep);
            const plan = planFrameDivision(frame[0]);
            if (typeof plan === 'string') throw new Error(plan);
            const r = fillFrameDivided(mesh, frame[0]);
            if (typeof r === 'string') throw new Error(r);
            expect(r.pieces.map((p) => p.fill)).toEqual(['doubly-curved', 'doubly-curved']);
            expect(mesh.faces.size).toBe(7);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            for (const p of r.pieces) expect(mesh.records.patchFills.has(p.face.id)).toBe(true);
            // The divider is an arc edge through the plan's ends, shared by both patches.
            const divider = mesh.getFaceHalfEdges(r.pieces[0].face, 'outer').find((h) => h.twin!.face === r.pieces[1].face)!;
            expect(divider.curve.type).toBe('arc');
            const arc = divider.curve as ArcCurve;
            for (const k of [0, 0.5, 1]) {
                const p = pointOnArc(arc, k);
                expect(p.distanceTo(arc.center)).toBeCloseTo(arc.radius, 12);
            }
            // Each patch's boundary is its four edges exactly: every edge's points lie on the patch.
            for (const { face } of r.pieces) {
                if (!isRationalBezierBicubicPatchFace(face.surface)) throw new Error('not a patch');
                const patch = rationalBezierBicubicPatchFaceToMathPatch(face.surface);
                const edges = [
                    (t: number) => pointOnRationalBezierBicubic(patch, t, 0),
                    (t: number) => pointOnRationalBezierBicubic(patch, 1, t),
                    (t: number) => pointOnRationalBezierBicubic(patch, t, 1),
                    (t: number) => pointOnRationalBezierBicubic(patch, 0, t),
                ];
                const loop = mesh.getFaceHalfEdges(face, 'outer');
                expect(loop).toHaveLength(4);
                for (let s = 0; s < 4; s++) {
                    const h = loop.find((e) => e.curve.type === 'arc'
                        && [0, 0.5, 1].every((k) => {
                            const a = e.curve as ArcCurve;
                            return Math.abs(edges[s](k).distanceTo(a.center) - a.radius) < 1e-9
                                && Math.abs(edges[s](k).clone().sub(a.center).dot(a.normal)) < 1e-9;
                        }));
                    expect(h, `side ${s} of the patch is on one of its edges`).toBeTruthy();
                }
            }
        });

        it('a frame that fills as one piece is not divided', () => {
            const { mesh, frame } = openBox([60 * DEG, 40 * DEG, 30 * DEG, 50 * DEG]);
            expect(planFrameDivision(frame[0])).toBe('not-divisible');
            expect(fillFrameDivided(mesh, frame[0])).toBe('not-divisible');
            expect(mesh.faces.size).toBe(5);
        });

        it('near half-circles on every side still divide into two', () => {
            const { mesh, frame } = openBox([175 * DEG, 176 * DEG, 177 * DEG, 178 * DEG]);
            const r = fillFrameDivided(mesh, frame[0]);
            if (typeof r === 'string') throw new Error(r);
            expect(r.pieces).toHaveLength(2);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        });
    });
});
