/**
 * The BSP Boolean on operands that are not one clean solid each
 * (`OperandRepair.ts`; Thingi10K, 2026-11-19): shells that overlap are
 * united and the cut made; a surface that crosses itself is refused with
 * that reason, not as a numerical failure.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadCoincidentFaces } from '../half-edge/CoincidentFacesCore';
import { surfaceCrossesItself } from '../half-edge/SurfaceSelfCrossing';
import { meshDifference } from './MeshBoolean';
import { SELF_CROSSING_DETAIL } from './OperandRepair';

beforeAll(async () => { await loadCoincidentFaces(); }, 30_000);

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const boxes = (...bs: [Vector3, Vector3][]) => {
    const m = new HalfEdgeMesh();
    for (const [min, max] of bs) addCuboidShell(m, { min, max });
    return m;
};

describe('BSP Boolean on overlapping shells', () => {
    it('a box inside another, both solid, is cut as their union', () => {
        const host = boxes([v(0, 0, 0), v(4, 4, 4)], [v(1, 1, 1), v(3, 3, 3)]);
        const r = meshDifference(host, boxes([v(2, -1, -1), v(5, 5, 5)]));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(2 * 4 * 4, 9);
    });

    it('two boxes running into each other are cut as their union', () => {
        const host = boxes([v(0, 0, 0), v(2, 2, 2)], [v(1, 1, 1), v(3, 3, 3)]);
        const r = meshDifference(host, boxes([v(-1, -1, 1.5), v(4, 4, 4)]));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // Below z = 1.5: the first box's 2 × 2 × 1.5, and the second's 2 × 2 × 0.5 less the 1 × 1 × 0.5 they share.
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(6 + 2 - 0.5, 9);
    });
});

describe('surfaceCrossesItself', () => {
    const tri = (...ps: number[][]) => ps.flat();
    it('two triangles passing through each other cross', () => {
        const t = Float64Array.from([
            ...tri([0, 0, 0], [2, 0, 0], [0, 2, 0]),
            ...tri([0.5, 0.5, -1], [0.5, 0.5, 1], [3, 3, 0.2]),
            ...tri([10, 0, 0], [11, 0, 0], [10, 1, 0]),
            ...tri([20, 0, 0], [21, 0, 0], [20, 1, 0]),
        ]);
        expect(surfaceCrossesItself(t, 1e-9)).toBe(true);
    });

    it('triangles that only touch, or share a corner, do not', () => {
        const t = Float64Array.from([
            ...tri([0, 0, 0], [2, 0, 0], [0, 2, 0]),
            ...tri([0, 0, 0], [2, 0, 0], [0, 0, 2]),
            // Touches the first one's plane at its corner (1, 0.5, 0) only.
            ...tri([1, 0.5, 0], [1, 0.5, 1], [1.5, 1, 1]),
            ...tri([20, 0, 0], [21, 0, 0], [20, 1, 0]),
        ]);
        expect(surfaceCrossesItself(t, 1e-9)).toBe(false);
    });

    it('a cube\'s surface does not cross itself', () => {
        const m = boxes([v(0, 0, 0), v(1, 1, 1)]);
        expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
        expect(SELF_CROSSING_DETAIL).toMatch(/passes through or folds onto itself/);
    });
});
