/**
 * A window pushed through a wall with no WASM composer anywhere: what the
 * kernel package does on its own (decision 2026-11-24: a window pushed through a wall is common in
 * architectural work). Every committed push composes with the kernel's own Boolean
 * (`bsp/BooleanComposer.ts`), so the cut is the same with or without the
 * host's `manifold-3d` composer registered.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { liveComposerOrNull, registerLiveComposer } from '../half-edge/LiveComposer';
import { drawRectangle } from './rectangleVerb';
import { pushFaceVerb } from './offsetVerb';
import { activeMesh } from './VerbCore';

const host = liveComposerOrNull();
beforeAll(() => { registerLiveComposer(null); });
afterEach(() => { registerLiveComposer(null); });
afterAll(() => { registerLiveComposer(host); });

/** A 6 wide, 0.3 thick, 3 high wall, a 1.2 × 1.5 window drawn on its front face (y = 0). */
async function wallWithWindow() {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(6, 0.3, 3) });
    expect((await drawRectangle(ctx, { corners: [[2, 0, 1], [3.2, 0, 1], [3.2, 0, 2.5], [2, 0, 2.5]] })).error).toBeUndefined();
    const window = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).length === 4
        && mesh.getFaceVertices(f).every((v) => Math.abs(v.position.y) < 1e-9 && v.position.x > 1.9 && v.position.x < 3.3))!;
    expect(window).toBeDefined();
    return { ctx, mesh, window };
}

describe('a window pushed through a wall, no WASM composer registered', () => {
    it('cuts a clean opening through the full thickness', async () => {
        expect(liveComposerOrNull()).toBeNull();
        const { ctx, mesh, window } = await wallWithWindow();
        const r = await pushFaceVerb(ctx, { faceId: window.id, distance: -0.3 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 1 });
        // Every face flat: the reveal's four walls keep the cutter's tag (a flat quad is tagged `ruled`, CuboidBuilder).
        expect([...mesh.faces.values()].every((f) => flatFaceNormal(mesh, f) !== null)).toBe(true);
        expect(computeSignedVolume(mesh)).toBeCloseTo(6 * 0.3 * 3 - 1.2 * 1.5 * 0.3, 9);
    });

    it('a recess short of the far side stays a recess', async () => {
        const { ctx, mesh, window } = await wallWithWindow();
        expect((await pushFaceVerb(ctx, { faceId: window.id, distance: -0.1 })).error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 0 });
        expect(computeSignedVolume(mesh)).toBeCloseTo(6 * 0.3 * 3 - 1.2 * 1.5 * 0.1, 9);
    });
});
