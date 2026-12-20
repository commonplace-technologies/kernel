// Regression for docs/limitations/retired/what-the-placement-sweep-left-three-assembly-and-merge-defe.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { validateMesh, computeEulerPoincareCounts } from '../MeshValidator';
import { assembleBrep } from '../../bsp/AssembleBrep';
import { cylinderWall } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { loadHostPatchImpl } from '../HostPatchCore';
import { decalPlacement, differencesToCleanSolid, recombinedDifference } from './shared.testutil';

describe('regression: the coplanar merge read a thin fragment\'s normal — a Boolean assembled closed and merged invalid — CLOSED 2026-10-02', () => {
    beforeAll(async () => { await loadHostPatchImpl(); });

    /** The tilted, off-origin monogon cylinder; the cutter sunk into the wall across the rim. */
    const TILT_CENTER = new Vector3(13.7, -4.2, 6.9);
    const TILT_AXIS = new Vector3(0.31, -0.52, 0.79).normalize();
    const thin = () => decalPlacement(
        cylinderWall('t', 5, 8, TILT_CENTER, TILT_AXIS), 0.3 + 32 * 0.00137, -0.3, 0.7, TILT_AXIS, TILT_CENTER,
    );

    // Previously `it.fails`: the merged face's loop crossed itself.
    it('differences to a clean closed solid', () => {
        expect(differencesToCleanSolid(thin())).toBe(true);
    });

    it('the merged assembly is valid and has the reference assembly\'s topology', () => {
        const tris = recombinedDifference(thin());
        const plain = assembleBrep(tris);
        const merged = assembleBrep(tris, { retagSurfaces: true });
        // The reference is held as `MeshBoolean` holds it: rule 34 off (a
        // triangle of no area where a folded patch is triangulated again
        // round a corner in line; the merge takes it in), rule 20 on.
        expect(validateMesh(plain, '+1', { expectClosed: true, checkZeroArea: false, checkCoplanarFold: true })).toEqual([]);
        expect(validateMesh(merged, '+1', { expectClosed: true })).toEqual([]);
        const a = computeEulerPoincareCounts(plain);
        const b = computeEulerPoincareCounts(merged);
        expect({ C: b.C, G: b.G, chi: b.V - b.E + b.F - b.H }).toEqual({ C: a.C, G: a.G, chi: a.V - a.E + a.F - a.H });
    });
});