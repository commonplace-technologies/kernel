/**
 * ADR-117 Phase 1 — the Patch fill verb: four edges of an opening, one
 * patch face on them, one undo step through the W13 gate.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { isRationalBezierBicubicPatchFace } from '../half-edge/FaceSurface';
import { type HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { validateMesh } from '../half-edge/MeshValidator';
import { patchFill, patchFillParams } from './patchFillVerb';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

/** A box with its lid removed: the frame is the lid's four edges. */
function openBox(): { ctx: MeshHostContext; mesh: HalfEdgeMesh; frame: HalfEdge[] } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
    const lid = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 1))!;
    const frame = mesh.getFaceHalfEdges(lid, 'outer');
    for (const h of frame) h.face = null;
    mesh.faces.delete(lid.id);
    mesh.spatialIndex.remove(lid.id);
    return { ctx, mesh, frame };
}

/** Bow edge `h` up into an arc of `sweep` in its wall's vertical plane, and make that wall flat. */
function bow(h: HalfEdge, sweep: number): void {
    const a = h.twin!.vertex.position, b = h.vertex.position, half = sweep / 2;
    const r = a.distanceTo(b) / (2 * Math.sin(half));
    const center = a.clone().add(b).multiplyScalar(0.5).add(new Vector3(0, 0, -r * Math.cos(half)));
    const ref = a.clone().sub(center).divideScalar(r);
    const bin = b.clone().sub(center).divideScalar(r).addScaledVector(ref, -Math.cos(sweep)).divideScalar(Math.sin(sweep));
    const arc: ArcCurve = { type: 'arc', center, normal: ref.clone().cross(bin).normalize(), radius: r, startAngle: 0, sweepAngle: sweep, refAxis: ref };
    setEdgeCurve(h, arc);
    h.twin!.face!.surface = { kind: 'planar' };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('patch fill verb', () => {
    it('closes a flat opening with one planar face, from either half of each edge, in one undo step', async () => {
        const { ctx, mesh, frame } = openBox();
        const before = json(mesh);
        // The edges in any order, two of them named by their face-bound half.
        const ids = [frame[2].twin!.id, frame[0].id, frame[3].id, frame[1].twin!.id];
        const r = await patchFill(ctx, patchFillParams.parse({ kind: 'frame', edgeIds: ids }));
        expect(r.ok).toBe(true);
        expect(r.value?.fill).toBe('planar');
        expect(r.value?.build).toBe('planar');
        expect(r.created.faces).toEqual([r.value!.faceId]);
        const face = mesh.faces.get(r.value!.faceId)!;
        expect(isRationalBezierBicubicPatchFace(face.surface)).toBe(false);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Patch']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('a doubly curved frame: a patch, with the gores it takes to build', async () => {
        const { ctx, mesh, frame } = openBox();
        [60, 40, 30, 50].forEach((deg, k) => bow(frame[k], (deg * Math.PI) / 180));
        const r = await patchFill(ctx, patchFillParams.parse({ kind: 'frame', edgeIds: frame.map((h) => h.id) }));
        expect(r.ok).toBe(true);
        expect(r.value?.fill).toBe('doubly-curved');
        expect(r.value?.build).toBe('doubly-curved');
        expect(isRationalBezierBicubicPatchFace(mesh.faces.get(r.value!.faceId)!.surface)).toBe(true);
        expect(r.value?.gores?.count).toBeGreaterThan(0);
        expect(r.value?.gores?.withinTolerance).toBe(true);
    });

    it('refuses edges that are not the whole boundary of one opening, and an unknown id', async () => {
        const { ctx, mesh, frame } = openBox();
        const before = json(mesh);
        const wall = frame[0].twin!.face!;
        const wallEdges = mesh.getFaceHalfEdges(wall, 'outer').map((h) => h.id);
        const r = await patchFill(ctx, patchFillParams.parse({ kind: 'frame', edgeIds: wallEdges }));
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('not-a-frame');
        const twice = await patchFill(ctx, patchFillParams.parse({ kind: 'frame', edgeIds: [frame[0].id, frame[0].twin!.id, frame[1].id, frame[2].id] }));
        expect(twice.error?.code).toBe('not-a-frame');
        const unknown = await patchFill(ctx, patchFillParams.parse({ kind: 'frame', edgeIds: ['nope', frame[1].id, frame[2].id, frame[3].id] }));
        expect(unknown.error?.code).toBe('unknown-edge');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('a frame too deep for one patch is refused, or with `divide` filled in two along an arc, in one undo step', async () => {
        const { ctx, mesh, frame } = openBox();
        [160, 150, 140, 165].forEach((deg, k) => bow(frame[k], (deg * Math.PI) / 180));
        const before = json(mesh);
        const edgeIds = frame.map((h) => h.id);
        const refused = await patchFill(ctx, patchFillParams.parse({ kind: 'frame', edgeIds }));
        expect(refused.error?.code).toBe('weight-not-positive');
        expect(json(mesh)).toBe(before);

        const r = await patchFill(ctx, patchFillParams.parse({ kind: 'frame', edgeIds, divide: true }));
        expect(r.ok).toBe(true);
        expect(r.value?.pieces?.map((p) => p.fill)).toEqual(['doubly-curved', 'doubly-curved']);
        expect(r.value?.faceId).toBe(r.value?.pieces?.[0].faceId);
        expect([...r.created.faces].sort()).toEqual(r.value!.pieces!.map((p) => p.faceId).sort());
        for (const p of r.value!.pieces!) expect(p.gores?.withinTolerance).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Patch']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('`nudge` straightens two nearly straight sides and fills a ruled face, in one undo step; a frame near no better row is refused', async () => {
        const { ctx, mesh, frame } = openBox();
        const slight = 4 * Math.atan(0.02);
        [60 * Math.PI / 180, slight, 30 * Math.PI / 180, slight * 0.7].forEach((sweep, k) => bow(frame[k], sweep));
        const before = json(mesh);
        const edgeIds = frame.map((h) => h.id);
        const r = await patchFill(ctx, patchFillParams.parse({ kind: 'frame', edgeIds, nudge: true }));
        expect(r.ok).toBe(true);
        expect(r.value?.fill).toBe('ruled');
        expect(r.value?.nudged).toEqual({ row: 'ruled', edgeIds: [frame[1].id, frame[3].id] });
        expect(frame[1].curve.type).toBe('line');
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Patch']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);

        const far = openBox();
        [60, 40, 30, 50].forEach((deg, k) => bow(far.frame[k], (deg * Math.PI) / 180));
        const farBefore = json(far.mesh);
        const refused = await patchFill(far.ctx, patchFillParams.parse({ kind: 'frame', edgeIds: far.frame.map((h) => h.id), nudge: true }));
        expect(refused.error?.code).toBe('no-nudge');
        expect(json(far.mesh)).toBe(farBefore);
    });

    it('`divide` on a frame that fills as one patch fills it as one', async () => {
        const { ctx, frame } = openBox();
        [60, 40, 30, 50].forEach((deg, k) => bow(frame[k], (deg * Math.PI) / 180));
        const r = await patchFill(ctx, patchFillParams.parse({ kind: 'frame', edgeIds: frame.map((h) => h.id), divide: true }));
        expect(r.value?.fill).toBe('doubly-curved');
        expect(r.value?.pieces).toBeUndefined();
    });
});

