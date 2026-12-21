/**
 * ADR-117 D4 — a patch follows its frame: a command that moves a corner of
 * a filled frame regenerates the fill on the frame as the curve pass left
 * it, and a frame that stops being four sides drops the record.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { setEdgeCurve } from './RadialRingCore';
import { validateMesh } from './MeshValidator';
import { fillFrameWithPatch } from './PatchFill';
import type { ArcCurve } from './EdgeCurve';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { rationalBezierBicubicPatchFaceToMathPatch, isRationalBezierBicubicPatchFace } from './FaceSurface';
import { reconcilePatchFills, capturePatchFills } from './PatchFillRecord';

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

/** A unit box whose lid is the fill of four 40° arcs. */
function filledBox(): { mesh: HalfEdgeMesh; frame: HalfEdge[]; face: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const lid = [...mesh.faces.values()].find((f: Face) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;
    const frame = mesh.getFaceHalfEdges(lid, 'outer');
    frame.forEach((h) => setEdgeCurve(h, bowedArc(h.twin!.vertex.position, h.vertex.position, 40 * DEG)));
    for (const h of frame) h.twin!.face!.surface = { kind: 'planar' };
    for (const h of frame) h.face = null;
    mesh.faces.delete(lid.id);
    mesh.spatialIndex.remove(lid.id);
    const r = fillFrameWithPatch(mesh, frame[0]);
    if (typeof r === 'string') throw new Error(r);
    return { mesh, frame, face: r.face };
}

/** The patch's sides lie on the frame's current curves. */
function expectOnFrame(face: Face, frame: HalfEdge[]): void {
    if (!isRationalBezierBicubicPatchFace(face.surface)) throw new Error(`not a patch: ${face.surface.kind}`);
    const patch = rationalBezierBicubicPatchFaceToMathPatch(face.surface);
    const at = [
        (t: number) => pointOnRationalBezierBicubic(patch, t, 0),
        (t: number) => pointOnRationalBezierBicubic(patch, 1, t),
        (t: number) => pointOnRationalBezierBicubic(patch, t, 1),
        (t: number) => pointOnRationalBezierBicubic(patch, 0, t),
    ];
    frame.forEach((h, k) => {
        const arc = h.curve as ArcCurve;
        expect(arc.type).toBe('arc');
        for (let i = 0; i <= 8; i++) {
            const p = at[k](i / 8);
            expect(p.distanceTo(arc.center)).toBeCloseTo(arc.radius, 7);
            expect(p.clone().sub(arc.center).dot(arc.normal)).toBeCloseTo(0, 7);
        }
    });
}

describe('patch fill record (ADR-117 D4)', () => {
    beforeAll(async () => {
        // The reconcile registers when PatchFill loads, which the import above did.
        await import('./PatchFill');
    });

    it('a fill is recorded by its face and the half-edge its net starts on', () => {
        const { mesh, frame, face } = filledBox();
        expect(mesh.records.patchFills.get(face.id)).toEqual({ start: frame[0].id });
    });

    it('moving a corner of the frame refits the patch onto the re-fitted arcs', () => {
        const { mesh, frame, face } = filledBox();
        const before = face.surface;
        const v = frame[0].vertex;
        const cmds = new MeshHistory();
        expect(cmds.execute(new SnapshotCommand(mesh, () => { v.position.z += 0.3; }, 'Move'))).toBe(true);
        expect(face.surface).not.toBe(before);
        expect(face.surface.kind).toBe('rational-bezier-bicubic-patch');
        expectOnFrame(face, frame);
        expect(mesh.records.patchFills.has(face.id)).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);

        cmds.undo();
        const back = mesh.faces.get(face.id)!;
        expect(back.surface).toEqual(before);
        expect(mesh.records.patchFills.has(face.id)).toBe(true);
    });

    it('a command that leaves the frame as it was does not touch the patch', () => {
        const { mesh, face } = filledBox();
        const before = face.surface;
        const baseline = capturePatchFills(mesh);
        expect(reconcilePatchFills(mesh, baseline)).toEqual([]);
        expect(face.surface).toBe(before);
    });

    it('a side split into two drops the record; the face keeps its surface', () => {
        const { mesh, frame, face } = filledBox();
        const before = face.surface;
        const baseline = capturePatchFills(mesh);
        const a = frame[0].twin!.vertex.position, b = frame[0].vertex.position;
        mesh.splitEdge(frame[0], a.clone().add(b).multiplyScalar(0.5));
        expect(reconcilePatchFills(mesh, baseline)).toEqual([{ id: face.id, outcome: 'demoted', reason: 'not-a-frame' }]);
        expect(mesh.records.patchFills.size).toBe(0);
        expect(face.surface).toBe(before);
    });

    it('saves and loads; a record naming nothing loads none', () => {
        const { mesh, face, frame } = filledBox();
        const json = JSON.parse(JSON.stringify(mesh.toJSON()));
        const copy = new HalfEdgeMesh();
        copy.fromJSON(json);
        expect(copy.records.patchFills.get(face.id)).toEqual({ start: frame[0].id });
        const reload = new HalfEdgeMesh();
        reload.fromJSON({ ...json, patchFills: [['nope', 'nope']] });
        expect(reload.records.patchFills.size).toBe(0);
        const plain = new HalfEdgeMesh();
        addCuboidShell(plain, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect('patchFills' in plain.toJSON()).toBe(false);
    });
});
