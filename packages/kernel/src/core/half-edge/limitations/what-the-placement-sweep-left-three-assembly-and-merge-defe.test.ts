// Regression for docs/limitations/retired/what-the-placement-sweep-left-three-assembly-and-merge-defe.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { validateMesh } from '../MeshValidator';
import { assembleBrep } from '../../bsp/AssembleBrep';
import { digonBand } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { loadHostPatchImpl } from '../HostPatchCore';
import { decalPlacement, differencesToCleanSolid, recombinedDifference } from './shared.testutil';

describe('regression: two fragments each emitted the same triangle, back to back, and the weld could not twin it — CLOSED 2026-10-02', () => {
    beforeAll(async () => { await loadHostPatchImpl(); });

    /** The digon band; the cutter through the decal's rim. */
    const fin = () => decalPlacement(
        digonBand(5, 8), 0.5 + 22 * 0.00137, 0.3, 0.6, new Vector3(0, 0, 1), new Vector3(),
    );

    // Previously `it.fails`: the reference assembly had half-edges without a twin.
    it('differences to a clean closed solid', () => {
        expect(differencesToCleanSolid(fin())).toBe(true);
    });

    it('the soup assembles closed', () => {
        expect(validateMesh(assembleBrep(recombinedDifference(fin())), '+1', { expectClosed: true })).toEqual([]);
    });
});