/**
 * ADR-083 Phase 2, Wave 2 — `aabbOverlap`'s default slack is
 * `CLASSIFIER_REL · L` (`L` the larger box diagonal), the absolute `1e-9`
 * it was at unit extent.
 *
 * Before: two 2 mm boxes 1e-11 apart (5e-9 of their size) overlapped, and
 * two 100 m boxes 5e-8 apart (float drift there) did not.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { aabbOverlap, type AABB } from './VolumeClassifier';

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('aabbOverlap at %s scale behaves as at unit scale', (_label, s) => {
    const o = new Vector3(7, -3, 2).multiplyScalar(s);
    const box = (x0: number): AABB => ({
        min: new Vector3(x0, 0, 0).multiplyScalar(s).add(o),
        max: new Vector3(x0 + 1, 1, 1).multiplyScalar(s).add(o),
    });

    it('boxes 5e-10 of their size apart touch', () => {
        expect(aabbOverlap(box(0), box(1 + 5e-10))).toBe(true);
    });

    it('boxes 5e-9 of their size apart do not', () => {
        expect(aabbOverlap(box(0), box(1 + 5e-9))).toBe(false);
    });
});
