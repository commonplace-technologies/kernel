/**
 * An inward push through a square prism that holds a sheet inside it: a
 * skin from one top edge to the opposite bottom edge, so the sheet's four
 * edges lie on the prism's boundary and two of the prism's sides are split
 * into triangles along its slanted edges. One of those triangles pushed
 * past the far side is a through-cut. The carve takes the closed shells
 * and carried the sheet back whole: its piece in the cutter kept its edges
 * along the removed triangle with nothing to join, the mesh was left open,
 * and the push was refused `cannot-build` (nightly verb soak,
 * seed 22). The sheet is now cut by the cutter, as a Boolean difference
 * cuts it. Model: the soak's mesh before the push
 * (`OffsetCore.sheetInside.fixture.testutil.ts`). The soak pushed 1.5,
 * past the far side; that is now refused `too-far` (decision 2026-12-23),
 * so the cut is pushed exactly to the far side, 0.5.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from './railSweepLoader';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { SHEET_INSIDE_MODEL } from './OffsetCore.sheetInside.fixture.testutil';
import { activeMesh } from '../verbs/VerbCore';

const fixture = SHEET_INSIDE_MODEL as unknown as {
    faceId: string; distance: number; mesh: ReturnType<HalfEdgeMesh['toJSON']>;
};

beforeAll(async () => {
    await Promise.all([loadKernel(), loadRailSweep(), loadCommitImprint()]);
}, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('Offset (push) — through a solid with a sheet inside it', () => {
    it('cuts the sheet with the solid: the result is closed and loses the cutter\'s volume', async () => {
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        activeMesh(ctx).fromJSON(fixture.mesh);
        const before = computeSignedVolume(activeMesh(ctx));
        const r = await pushFaceVerb(ctx, { faceId: fixture.faceId, distance: -0.5 });
        expect(r.ok).toBe(true);
        const after = activeMesh(ctx);
        expect(validateMesh(after, '+1', { expectClosed: true })).toEqual([]);
        // The pushed triangle (legs 3 and 0.5, area 0.75) swept through the prism's 0.5 depth.
        expect(before - computeSignedVolume(after)).toBeCloseTo(0.375, 9);
    }, 60_000);

    it('pushed past the far side, as the soak did, the triangle is refused too far', async () => {
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        activeMesh(ctx).fromJSON(fixture.mesh);
        const r = await pushFaceVerb(ctx, { faceId: fixture.faceId, distance: fixture.distance });
        expect(r.error?.code ?? 'ok').toBe('too-far');
    }, 60_000);

    // A whole side pushed through empties the prism: refused, as on the prism's other side. The
    // box beside the prism, behind that side's plane, is not something the push left (`nothingBehind`).
    it('a whole side pushed through the prism is refused, whichever side', async () => {
        for (const side of ['z06k04g1_b4r', 'z06k04g1_b4t']) {
            const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
            activeMesh(ctx).fromJSON(fixture.mesh);
            const r = await pushFaceVerb(ctx, { faceId: side, distance: -1.5 });
            expect(r.error?.code ?? 'ok').toBe('too-far');
        }
    }, 60_000);
});
