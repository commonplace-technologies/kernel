/**
 * Circle and Ellipse as core verbs: Node, no store,
 * the W13 gate on. Each draw is one undo step (the imprint on commit
 * folded in), and each refusal is typed with the mesh unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { isSurfaceTrim } from '../half-edge/EdgeCurve';
import { hasRails } from '../half-edge/FaceSurface';
import { type Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { drawCircle, drawEllipse } from './circleVerb';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

/** A box 4 × 4 × 2 on the ground; its top face (z = 2). */
function boxTop(mesh: HalfEdgeMesh): Face {
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 2) < 1e-9));
    if (!top) throw new Error('no top face');
    return top;
}

/** A closed cylinder of radius 2, height 4 about +Z; its curved wall. */
function cylinderWall(mesh: HalfEdgeMesh): Face {
    const { face: disk } = mesh.makeCircleEdge(new Vector3(), 2, new Vector3(0, 0, 1));
    const bottom = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 4);
    closeBottomFromNullFaceLoop(mesh, bottom);
    const wall = [...mesh.faces.values()].find((f) => hasRails(f.surface));
    if (!wall) throw new Error('no wall');
    return wall;
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('drawCircle', () => {
    it('draws a loose circle on the ground: one monogon and its disc, in one undo step', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawCircle(ctx, { center: [1, 2, 0], radius: 1.5 });
        expect(r.ok).toBe(true);
        expect(r.value?.shape).toBe('circle');
        expect(r.value?.edgeIds).toHaveLength(1);
        const rim = mesh.halfEdges.get(r.value!.edgeIds[0])!;
        expect(rim.curve.type).toBe('arc');
        expect(rim.curve.type === 'arc' && rim.curve.radius).toBeCloseTo(1.5, 12);
        expect(rim.curve.type === 'arc' && rim.curve.center.distanceTo(new Vector3(1, 2, 0))).toBeLessThan(1e-12);
        expect(mesh.faces.size).toBe(1);
        expect(r.created.faces).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.getRecentHistory(10)).toEqual(['Create circle']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('on a planar host face it imprints: the top gains a hole and the disc is its own face', async () => {
        const { ctx, mesh } = doc();
        const top = boxTop(mesh);
        const before = json(mesh);
        const r = await drawCircle(ctx, { center: [2, 2, 2], radius: 1, hostFaceId: top.id });
        expect(r.ok).toBe(true);
        expect(top.innerLoops).toHaveLength(1);
        expect(mesh.faces.size).toBe(7);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.getRecentHistory(10)).toEqual(['Create circle']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('on a curved wall it draws the exact on-surface circle', async () => {
        const { ctx, mesh } = doc();
        const wall = cylinderWall(mesh);
        const before = json(mesh);
        const r = await drawCircle(ctx, { center: [2, 0, 2], radius: 0.5, hostFaceId: wall.id });
        expect(r.ok).toBe(true);
        expect(r.value?.onCurvedWall).toBe(true);
        const rim = mesh.halfEdges.get(r.value!.edgeIds[0])!;
        expect(isSurfaceTrim(rim.curve)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.getRecentHistory(10)).toEqual(['Create circle']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('a center off the host face: refused `center-off-host`, nothing changed', async () => {
        const { ctx, mesh } = doc();
        const top = boxTop(mesh);
        const before = json(mesh);
        const r = await drawCircle(ctx, { center: [2, 2, 3], radius: 1, hostFaceId: top.id });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('center-off-host');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('typed refusals: too small, an unknown face, a center off the curved wall', async () => {
        const { ctx, mesh } = doc();
        const wall = cylinderWall(mesh);
        const before = json(mesh);
        expect((await drawCircle(ctx, { center: [0, 0, 0], radius: 0 })).error?.code).toBe('radius-too-small');
        expect((await drawCircle(ctx, { center: [0, 0, 0], radius: 1, hostFaceId: 'nope' })).error?.code).toBe('unknown-face');
        expect((await drawCircle(ctx, { center: [9, 0, 2], radius: 0.5, hostFaceId: wall.id })).error?.code).toBe('exits-host-face');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});

describe('drawEllipse', () => {
    it('draws a loose ellipse: one elliptic monogon, in one undo step', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawEllipse(ctx, { center: [0, 0, 0], axis: [3, 0, 0], secondRadius: 1 });
        expect(r.ok).toBe(true);
        expect(r.value?.shape).toBe('ellipse');
        const rim = mesh.halfEdges.get(r.value!.edgeIds[0])!;
        expect(rim.curve.type).toBe('ellipse');
        if (rim.curve.type === 'ellipse') {
            const lengths = [rim.curve.axisU.length(), rim.curve.axisV.length()].sort((a, b) => a - b);
            expect(lengths[0]).toBeCloseTo(1, 12);
            expect(lengths[1]).toBeCloseTo(3, 12);
        }
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.getRecentHistory(10)).toEqual(['Create ellipse']);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('equal semi-axes make the circle it is, under the circle\'s name', async () => {
        const { ctx, mesh } = doc();
        const r = await drawEllipse(ctx, { center: [0, 0, 0], axis: [0, 2, 0], secondRadius: 2 });
        expect(r.ok).toBe(true);
        expect(r.value?.shape).toBe('circle');
        expect(mesh.halfEdges.get(r.value!.edgeIds[0])!.curve.type).toBe('arc');
        expect(ctx.commandManager.getRecentHistory(10)).toEqual(['Create circle']);
    });

    it('on a curved wall: refused `ellipse-on-curved-wall`, nothing changed', async () => {
        const { ctx, mesh } = doc();
        const wall = cylinderWall(mesh);
        const before = json(mesh);
        const r = await drawEllipse(ctx, { center: [2, 0, 2], axis: [0, 1, 0], secondRadius: 0.5, hostFaceId: wall.id });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('ellipse-on-curved-wall');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('an axis along the normal has no length in the plane: refused `radius-too-small`', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawEllipse(ctx, { center: [0, 0, 0], axis: [0, 0, 2], secondRadius: 1 });
        expect(r.error?.code).toBe('radius-too-small');
        expect(json(mesh)).toBe(before);
    });
});
