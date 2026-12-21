/**
 * Plan 041 P3 (class 7 D2): `canOffsetRhombically` probes off a face by a
 * share of its diagonal, with no absolute floor, so the same faces at k×
 * the size give the same answer. Below 1e-3× the old floor (1e-6) bound;
 * it gave the same answers (the plan kinds the probe can reach are all
 * accepted or all refused alike), so this pins invariance, not a fix.
 */
import '../kernel';
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { canOffsetRhombically } from './OffsetCore';

/** A 1 × 1 × 0.5 cuboid off the origin, at k× the size: whether each of its faces may slant. */
function rhombicAt(k: number): boolean[] {
    const mesh = new HalfEdgeMesh();
    const faces = addCuboidShell(mesh, { min: new Vector3(k, k, k), max: new Vector3(2 * k, 2 * k, 1.5 * k) });
    return faces.map((f) => canOffsetRhombically(mesh, f));
}

describe('canOffsetRhombically at any size', () => {
    const unit = rhombicAt(1);

    it('every face of a cuboid may slant at unit size', () => {
        expect(unit.every(Boolean)).toBe(true);
    });

    it.each([1e-7, 1e-6, 1e-4, 1e-3, 1, 1e3])('gives the same answer at %s× the size', (k) => {
        expect(rhombicAt(k)).toEqual(unit);
    });
});
