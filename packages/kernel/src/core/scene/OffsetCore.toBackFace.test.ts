/**
 * A push that lands exactly on the part's back deletes the part (decision
 * 2026-12-21, (#911)); a push past the back is still refused
 * `too-far`, and a push short of it carves as before.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from './railSweepLoader';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadRailSweep(), loadCommitImprint()]);
}, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

/** A 10 by 10 plate, 1 thick, and `beside` a box apart from it; the context and the plate's top face id. */
function plate(beside = false): { ctx: MeshHostContext; top: string } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const faces = addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 1) });
    if (beside) addCuboidShell(mesh, { min: new Vector3(20, 0, -5), max: new Vector3(21, 10, 5) });
    const top = faces.find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 1) < 1e-9))!;
    return { ctx, top: top.id };
}

describe('Offset (push) — to the part\'s back face', () => {
    it('pushed in by its whole thickness, the plate is deleted', async () => {
        const { ctx, top } = plate();
        const r = await pushFaceVerb(ctx, { faceId: top, distance: -1 });
        expect(r.ok ? 'ok' : r.error.code).toBe('ok');
        const mesh = activeMesh(ctx);
        expect([mesh.faces.size, mesh.halfEdges.size, mesh.vertices.size]).toEqual([0, 0, 0]);
    }, 60_000);

    it('a box beside the plate stays as it was', async () => {
        const { ctx, top } = plate(true);
        const r = await pushFaceVerb(ctx, { faceId: top, distance: -1 });
        expect(r.ok ? 'ok' : r.error.code).toBe('ok');
        const mesh = activeMesh(ctx);
        expect(mesh.faces.size).toBe(6);
        expect(computeSignedVolume(mesh)).toBeCloseTo(100, 9);
    }, 60_000);

    it('past the back face, the push is refused', async () => {
        const { ctx, top } = plate();
        const r = await pushFaceVerb(ctx, { faceId: top, distance: -1.5 });
        expect(r.ok ? 'ok' : r.error.code).toBe('too-far');
        expect(activeMesh(ctx).faces.size).toBe(6);
    }, 60_000);

    it('short of the back face, the plate is pushed in', async () => {
        const { ctx, top } = plate();
        const r = await pushFaceVerb(ctx, { faceId: top, distance: -0.75 });
        expect(r.ok ? 'ok' : r.error.code).toBe('ok');
        expect(computeSignedVolume(activeMesh(ctx))).toBeCloseTo(25, 9);
    }, 60_000);

    it('a side face pushed across the plate\'s width deletes it too', async () => {
        const { ctx } = plate();
        const mesh = activeMesh(ctx);
        const side = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.x) < 1e-9))!;
        const r = await pushFaceVerb(ctx, { faceId: side.id, distance: -10 });
        expect(r.ok ? 'ok' : r.error.code).toBe('ok');
        expect(activeMesh(ctx).faces.size).toBe(0);
    }, 60_000);

    // The walls lean out under the pushed face, so its outline covers less than the part's back; they hold their planes, and the slide reaches it all.
    it.each([
        ['drafted sides', 6, [[-5, 0], [5, 0], [4.5, 2], [-4.5, 2]]],
        ['its edges chamfered', 8, [[-5, 0], [5, 0], [5, 1.5], [4.5, 2], [-4.5, 2], [-5, 1.5]]],
    ])('a plate with %s: to its back it is deleted, past it refused with the back as the stop', async (_name, faces, outline) => {
        const build = (): { ctx: MeshHostContext; top: string } => {
            const ctx = meshVerbContext(new HalfEdgeMesh());
            const mesh = activeMesh(ctx);
            addPolygonPrismShell(mesh, outline.map(([x, z]) => new Vector3(x, 0, z)), -6);
            return { ctx, top: [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 2))!.id };
        };
        const gone = build();
        expect((await pushFaceVerb(gone.ctx, { faceId: gone.top, distance: -2 })).ok).toBe(true);
        expect(activeMesh(gone.ctx).faces.size).toBe(0);

        const past = build();
        const r = await pushFaceVerb(past.ctx, { faceId: past.top, distance: -2.5 });
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.stops).toEqual([-2]);
        expect(activeMesh(past.ctx).faces.size).toBe(faces);
    }, 60_000);
});
