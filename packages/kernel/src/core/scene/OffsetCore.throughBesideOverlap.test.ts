/**
 * A push through a plate that other solids overlap (a soup's parts, as an
 * STL holds them: Thingi10K 36092, a plate with two walls standing through
 * its edges). The walls catch the push past the plate's back at its
 * edges, so only part of the face comes out the back and the push keeps
 * going, carving the walls where the plate's sweep crosses them (decision
 * 2026-12-24: a push stops at a back only when the whole face would come
 * out); pushed exactly to the back, the carve cuts the walls where they run
 * through the plate and leaves them. A
 * solid the carve leaves as it was is still not read: the box beside the
 * plate, which the cut never reaches, does not keep a push that empties the
 * plate from being refused `too-far`.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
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

const box = (mesh: HalfEdgeMesh, min: [number, number, number], max: [number, number, number]) =>
    addCuboidShell(mesh, { min: new Vector3(...min), max: new Vector3(...max) });

/** The plate (10 by 10, 1 thick) with `others` beside it; returns the context and the plate's top face id. */
function plateWith(others: (mesh: HalfEdgeMesh) => void): { ctx: MeshHostContext; top: string } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const plate = box(mesh, [0, 0, 0], [10, 10, 1]);
    others(mesh);
    const top = plate.find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 1) < 1e-9))!;
    return { ctx, top: top.id };
}

describe('Offset (push) — through a plate, other solids in the model', () => {
    it('walls running through the plate catch a push past its back, which keeps going', async () => {
        const walls = (mesh: HalfEdgeMesh) => {
            box(mesh, [-0.5, -0.5, -3], [0.5, 10.5, 5]);
            box(mesh, [9.5, -0.5, -3], [10.5, 10.5, 5]);
        };
        const past = plateWith(walls);
        const r = await pushFaceVerb(past.ctx, { faceId: past.top, distance: -3 });
        expect(r.error?.code ?? 'ok').toBe('ok');
        // Pushed exactly to its back: the plate between the walls is cut away, and the walls left.
        const exact = plateWith(walls);
        const e = await pushFaceVerb(exact.ctx, { faceId: exact.top, distance: -1 });
        expect(e.error?.code ?? 'ok').toBe('ok');
    }, 60_000);

    it('past the bottom of the plate and the walls, the push is refused too far', async () => {
        const { ctx, top } = plateWith((mesh) => {
            box(mesh, [-0.5, -0.5, -0.5], [0.5, 10.5, 5]);
            box(mesh, [9.5, -0.5, -0.5], [10.5, 10.5, 5]);
        });
        const r = await pushFaceVerb(ctx, { faceId: top, distance: -3 });
        expect(r.error?.code ?? 'ok').toBe('too-far');
    }, 60_000);

    it('a box the cut never reaches does not count: the push is refused', async () => {
        const { ctx, top } = plateWith((mesh) => { box(mesh, [20, 0, -5], [21, 10, 5]); });
        const r = await pushFaceVerb(ctx, { faceId: top, distance: -3 });
        expect(r.error?.code ?? 'ok').toBe('too-far');
    }, 60_000);
});
