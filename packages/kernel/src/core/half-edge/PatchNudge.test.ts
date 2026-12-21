/**
 * ADR-117 D6 "Nudge toward a buildable frame": a frame close to a more
 * buildable row is offered the edge edit that makes it exact. The fixture
 * is the box with its lid off and the lid's edges bowed into arcs, as in
 * `PatchFill.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { setEdgeCurve } from './RadialRingCore';
import { validateMesh } from './MeshValidator';
import { frameSurface } from './PatchFill';
import { nudgeFrameAndFill, planFrameNudge, PATCH_NUDGE_REL } from './PatchNudge';
import type { ArcCurve } from './EdgeCurve';

const UP = new Vector3(0, 0, 1);
const DEG = Math.PI / 180;

function bowedArc(a: Vector3, b: Vector3, sweep: number): ArcCurve {
    const half = sweep / 2;
    const r = a.distanceTo(b) / (2 * Math.sin(half));
    const center = a.clone().add(b).multiplyScalar(0.5).addScaledVector(UP, -r * Math.cos(half));
    const ref = a.clone().sub(center).divideScalar(r);
    const toB = b.clone().sub(center).divideScalar(r);
    const bin = toB.addScaledVector(ref, -Math.cos(sweep)).divideScalar(Math.sin(sweep));
    return { type: 'arc', center, normal: ref.clone().cross(bin).normalize(), radius: r, startAngle: 0, sweepAngle: sweep, refAxis: ref };
}

function openBox(sweeps: readonly number[]): { mesh: HalfEdgeMesh; frame: HalfEdge[] } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const lid = [...mesh.faces.values()].find((f: Face) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;
    const frame = mesh.getFaceHalfEdges(lid, 'outer');
    frame.forEach((h, k) => {
        if (sweeps[k] > 0) setEdgeCurve(h, bowedArc(h.twin!.vertex.position, h.vertex.position, sweeps[k]));
    });
    for (const h of frame) h.twin!.face!.surface = { kind: 'planar' };
    for (const h of frame) h.face = null;
    mesh.faces.delete(lid.id);
    mesh.spatialIndex.remove(lid.id);
    return { mesh, frame };
}

const fillOf = (frame: HalfEdge[]) => {
    const r = frameSurface(frame);
    return typeof r === 'string' ? r : r.fill;
};

/** An arc whose sagitta is `rel` of its chord: sweep 4·atan(2·rel). */
const sweepForSag = (rel: number) => 4 * Math.atan(2 * rel);

describe('nudge toward a buildable frame (ADR-117 D6)', () => {
    it('two nearly straight opposite sides: straightened, and the frame fills as a ruled face', () => {
        const slight = sweepForSag(0.01);
        const { mesh, frame } = openBox([60 * DEG, slight, 30 * DEG, slight * 0.7]);
        expect(fillOf(frame)).toBe('doubly-curved');
        const plan = planFrameNudge(mesh, frame[0]);
        expect(plan?.row).toBe('ruled');
        expect(plan?.fill).toBe('ruled');
        expect(plan?.edits.map((e) => e.edge)).toEqual([frame[1], frame[3]]);
        expect(plan!.moves).toBeCloseTo(0.01, 4);
        // Planning changes nothing.
        expect(frame[1].curve.type).toBe('arc');
        expect(mesh.faces.size).toBe(5);

        const r = nudgeFrameAndFill(mesh, frame[0]);
        if (!r || typeof r === 'string') throw new Error(String(r));
        expect(r.fill).toBe('ruled');
        expect(frame[1].curve.type).toBe('line');
        expect(frame[3].curve.type).toBe('line');
        expect(frame[0].curve.type).toBe('arc');
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('sides past the threshold are not offered', () => {
        const { mesh, frame } = openBox([60 * DEG, sweepForSag(3 * PATCH_NUDGE_REL), 30 * DEG, sweepForSag(0.01)]);
        expect(planFrameNudge(mesh, frame[0])).toBeNull();
        expect(nudgeFrameAndFill(mesh, frame[0])).toBeNull();
    });

    it('opposite sides nearly translates: the far side of each pair made the exact translate, a translation surface', () => {
        const { mesh, frame } = openBox([60 * DEG, 40 * DEG, 61 * DEG, 40.5 * DEG]);
        expect(fillOf(frame)).toBe('doubly-curved');
        const plan = planFrameNudge(mesh, frame[0]);
        expect(plan?.row).toBe('translation');
        expect(plan?.edits.map((e) => e.edge)).toEqual([frame[2], frame[1]]);
        const r = nudgeFrameAndFill(mesh, frame[0]);
        if (!r || typeof r === 'string') throw new Error(String(r));
        expect(r.fill).toBe('translation');
        const near = frame[0].curve as ArcCurve, far = frame[2].curve as ArcCurve;
        expect(far.radius).toBeCloseTo(near.radius, 12);
        expect(far.sweepAngle).toBeCloseTo(near.sweepAngle, 12);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a frame already in its best row, or far from a better one, is not offered', () => {
        const ruled = openBox([60 * DEG, 0, 30 * DEG, 0]);
        expect(fillOf(ruled.frame)).toBe('ruled');
        expect(planFrameNudge(ruled.mesh, ruled.frame[0])).toBeNull();
        const far = openBox([60 * DEG, 40 * DEG, 30 * DEG, 50 * DEG]);
        expect(planFrameNudge(far.mesh, far.frame[0])).toBeNull();
    });

    it('a neighbor that is not flat keeps its edge: no nudge is offered across it', () => {
        const slight = sweepForSag(0.01);
        const { mesh, frame } = openBox([60 * DEG, slight, 30 * DEG, slight]);
        // Pretend the wall under side 1 is curved.
        frame[1].twin!.face!.surface = { kind: 'ruled' } as never;
        expect(planFrameNudge(mesh, frame[0])).toBeNull();
    });
});
