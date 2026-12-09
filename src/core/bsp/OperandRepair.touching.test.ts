/**
 * The BSP Boolean on an operand made of solids pressed face to face
 * (`OperandRepair.ts`; Thingi10K 1017019, a part printed as blocks that
 * touch): the contact faces lie on each other, wound opposite ways, so
 * the engine's assembly is left open. The solids are united first, as
 * overlapping ones are, and the cut made.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { meshDifference } from './MeshBoolean';
import { bspWithOperandRepair, type BspRun } from './OperandRepair';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const boxes = (...bs: [Vector3, Vector3][]) => {
    const m = new HalfEdgeMesh();
    for (const [min, max] of bs) addCuboidShell(m, { min, max });
    return m;
};

describe('BSP Boolean on solids touching face to face', () => {
    it('two blocks sharing part of a wall are cut as their union', () => {
        // Thingi10K 1017019's blocks: 4.5 and 9 long, side by side along y, touching on y = 1 over 4.5 × 3.3.
        const host = boxes([v(0, 0, 0), v(9, 1, 3.3)], [v(0, 1, 0), v(4.5, 2, 3.3)]);
        const r = meshDifference(host, boxes([v(100, 100, 100), v(101, 101, 101)]));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo((9 + 4.5) * 3.3, 9);
    });

    it('a cut through both', () => {
        const host = boxes([v(0, 0, 0), v(9, 1, 3.3)], [v(0, 1, 0), v(4.5, 2, 3.3)]);
        const r = meshDifference(host, boxes([v(2, -1, 1), v(3, 3, 5)]));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo((9 + 4.5) * 3.3 - 2 * 2.3, 9);
    });
});

describe('a numerical failure retried with the trees built in another order', () => {
    it('takes the reversed build when it closes the cut', () => {
        // Thingi10K 110356: the tree built in the mesh's face order reads a pocket under the base inside; built from the polygons reversed it does not.
        const a = boxes([v(0, 0, 0), v(1, 1, 1)]);
        const b = boxes([v(0.5, 0.5, 0.5), v(2, 2, 2)]);
        const calls: (boolean | undefined)[] = [];
        const run: BspRun = (p, q, _op, _asked, _band, reversed) => {
            calls.push(reversed);
            return reversed ? meshDifference(p, q) : { ok: false, reason: 'numerical-failure', detail: 'open' };
        };
        const r = bspWithOperandRepair(a, b, 'difference', run);
        expect(r.ok).toBe(true);
        expect(calls.at(-1)).toBe(true);
    });

    it('keeps the first refusal when no order closes it', () => {
        const a = boxes([v(0, 0, 0), v(1, 1, 1)]);
        const b = boxes([v(0.5, 0.5, 0.5), v(2, 2, 2)]);
        const r = bspWithOperandRepair(a, b, 'difference', () => ({ ok: false, reason: 'numerical-failure', detail: 'first' }));
        expect(r).toMatchObject({ ok: false, reason: 'numerical-failure', detail: 'first' });
    });
});
