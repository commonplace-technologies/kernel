/**
 * The inward push of a flat face with something standing in it, on a part
 * with only flat faces (the composer's carve): the cutter is the sweep of
 * the face's outline with the sweep of every island taken out, so a pin or
 * a boss standing in the face keeps the ground beneath it. The outline's
 * prism alone cut it loose (two shells), the same undercut fixed for
 * the exact carve on curved parts.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { moatAroundIslands } from '../half-edge/IslandMoat';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';

/** The 4 × 4 × 2 block with a 1 × 1 pin from z = `z0` to 3 at (1.5..2.5)². */
function pinnedBlock(z0 = 2): HalfEdgeMesh {
    const block = new HalfEdgeMesh();
    addCuboidShell(block, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
    const pin = new HalfEdgeMesh();
    addCuboidShell(pin, { min: new Vector3(1.5, 1.5, z0), max: new Vector3(2.5, 2.5, 3) });
    const r = exactBoolean(block, pin, 'union');
    if (r.kind !== 'exact') throw new Error(`pinned block: ${r.stage} ${r.reason}`);
    return r.mesh;
}

function verbContext(mesh: HalfEdgeMesh): MeshHostContext {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    activeMesh(ctx).fromJSON(mesh.toJSON());
    return ctx;
}

const top = (mesh: HalfEdgeMesh, z: number): Face => {
    const f = [...mesh.faces.values()].find((g) => !!flatFaceNormal(mesh, g) && g.innerLoops.length > 0 && mesh.getFaceVertices(g).every((v) => Math.abs(v.position.z - z) < 1e-9));
    if (!f) throw new Error(`no holed flat face at z = ${z}`);
    return f;
};

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactCarve()]);
}, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('Offset (push) — a flat face with a pin standing in it, on a flat part', () => {
    it('pushed in: a moat around the pin, the ground under it kept', async () => {
        const ctx = verbContext(pinnedBlock());
        const mesh = activeMesh(ctx);
        const volume = computeSignedVolume(mesh);

        const r = await pushFaceVerb(ctx, { faceId: top(mesh, 2).id, distance: -0.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The ring around the pin went (16 − 1) × 0.5; the pin and the ground under it stayed.
        expect(computeSignedVolume(mesh)).toBeCloseTo(volume - 0.5 * 15, 9);
        expect(top(mesh, 1.5).innerLoops.length).toBe(1);
    }, 60_000);
});

describe('moatAroundIslands — the cutter with the islands taken out', () => {
    it('slanted: each island sweep leans with the cutter, overhanging both ends', () => {
        const slantPerUnit = new Vector3(0.4, 0, 0);
        const outline = [new Vector3(0, 0, 2), new Vector3(4, 0, 2), new Vector3(4, 4, 2), new Vector3(0, 4, 2)];
        const cutter = new HalfEdgeMesh();
        addPolygonPrismShell(cutter, outline, -0.5);
        for (const v of cutter.vertices.values()) if (v.position.z < 1.75) v.position.addScaledVector(slantPerUnit, 0.5);
        const island = [new Vector3(1.5, 1.5, 2), new Vector3(2.5, 1.5, 2), new Vector3(2.5, 2.5, 2), new Vector3(1.5, 2.5, 2)];
        const nn = new Vector3(0, 0, 1);

        const moated = moatAroundIslands(cutter, [island], { nn, sign: -1, length: 0.5, lift: 0, slantPerUnit }, undefined);
        expect(validateMesh(moated, '+1', { expectClosed: true })).toEqual([]);
        // Cavalieri: both oblique prisms keep their square volumes; the island's runs past the cutter's caps.
        expect(Math.abs(computeSignedVolume(moated))).toBeCloseTo(0.5 * 15, 6);
        // The hole leans: at the cutter's far cap it starts 0.2 further along x.
        const far = [...moated.vertices.values()].filter((v) => Math.abs(v.position.z - 1.5) < 1e-6).map((v) => v.position.x);
        expect(far.some((x) => Math.abs(x - 1.7) < 1e-6)).toBe(true);
    });
});

describe('Offset (push) — through the plate under a pin, on a flat part', () => {
    it.each([['exactly to the back', -2], ['past the back', -2.5]])('pushed %s: the pin is left, with the ground under it', async (_name, distance) => {
        const ctx = verbContext(pinnedBlock());
        const mesh = activeMesh(ctx);

        const r = await pushFaceVerb(ctx, { faceId: top(mesh, 2).id, distance });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The 1 × 1 pin, from the block's bottom at z = 0 to its top at z = 3.
        expect(computeSignedVolume(mesh)).toBeCloseTo(3, 9);
        expect(mesh.faces.size).toBe(6);
    }, 60_000);

    it('a square hole in the face is not an island: the push carves as before', async () => {
        const block = new HalfEdgeMesh();
        addCuboidShell(block, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
        const hole = new HalfEdgeMesh();
        addCuboidShell(hole, { min: new Vector3(1.5, 1.5, 1), max: new Vector3(2.5, 2.5, 3) });
        const r0 = exactBoolean(block, hole, 'difference');
        if (r0.kind !== 'exact') throw new Error('holed block');
        const ctx = verbContext(r0.mesh);
        const mesh = activeMesh(ctx);
        const volume = computeSignedVolume(mesh);

        const r = await pushFaceVerb(ctx, { faceId: top(mesh, 2).id, distance: -0.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(volume - 0.5 * 15, 9);
    }, 60_000);
});

describe('Offset (push) — a flat part pushed past its far side', () => {
    it('nothing would be left: refused as too far, the box unchanged (plan 101 Q8)', async () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
        const ctx = verbContext(box);
        const mesh = activeMesh(ctx);
        const before = JSON.stringify(mesh.toJSON());
        const face = [...mesh.faces.values()].find((g) => mesh.getFaceVertices(g).every((v) => v.position.z === 2))!;

        const r = await pushFaceVerb(ctx, { faceId: face.id, distance: -2.5 });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.message).toBe('Too far: that push would remove the whole solid.');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }, 60_000);
});
