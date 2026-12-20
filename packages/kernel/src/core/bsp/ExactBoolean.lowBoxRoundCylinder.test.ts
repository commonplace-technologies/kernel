/**
 * A box lower than the cylinder it stands round, minus the cylinder (OCCT
 * `boptuc_simple` V5, X1, Z1; a review, 2026-11-24). The box's sides
 * touch the cylinder along lines that end on the circle its top cuts. On
 * the cylinder those lines were cut before that circle, so each stayed a
 * wire with a loose end, the cylinder could not be turned inside out
 * (`sew:reverse-unsupported`), and the BSP fallback returned the corner
 * pieces as one body pinched along the lines, its faceted wall touching
 * the box's sides in their middles. A curve is now cut after the curves
 * it ends inside (`curvesInCutOrder`), and the pieces come out separate.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadKernel } from '../kernelLoad';
import { meshDifference } from './MeshBoolean';

const box = (min: [number, number, number], max: [number, number, number]) => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
};

beforeAll(async () => {
    await loadKernel();
}, 120_000);

describe('a box lower than the cylinder it stands round, minus the cylinder', () => {
    // Shells and volume as OpenCASCADE has them for the same operands.
    it.each([
        ['V5: the box round the cylinder', [-1, -1, 0], [1, 1, 1], 4, 0.8584073464102099],
        ['X1: a corner of the box inside the cylinder', [-0.8, -0.8, 0], [1, 1, 1], 4, 0.4254095639966958],
        ['Z1: the box across half the cylinder', [-1.1, -1, 0], [1.1, 0, 1], 2, 0.6292036732051048],
    ] as const)('%s', (_, min, max, shells, volume) => {
        const r = meshDifference(box([...min], [...max]), buildMonogonSolid({ radius: 1, height: 2 }).mesh, { exactFirst: true });
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(r.engine).toMatchObject({ used: 'exact' });
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const mp = computeMassProperties(r.mesh);
        expect(mp.shells.length).toBe(shells);
        expect(mp.shells.every((s) => s.closed)).toBe(true);
        expect((mp.volume ?? NaN) / volume).toBeCloseTo(1, 9);
    }, 120_000);
});
