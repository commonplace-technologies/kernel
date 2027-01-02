/** A loop that bounds nothing, told from one whose vector area only cancels (`FaceRegion.ts`, step 4). */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { liesOnItself, vectorArea2 } from './FaceRegionLoop';

const TOL = 1e-9;

/** Out along a helix of radius 1 for `turns` turns, and back along one `up` above it. */
function strip(turns: number, up: number): Vector3[] {
    const n = 48 * turns, at = (k: number, z: number) => new Vector3(Math.cos((2 * Math.PI * k) / 48), Math.sin((2 * Math.PI * k) / 48), z + k / 100);
    const out = Array.from({ length: n + 1 }, (_, k) => at(k, 0));
    return [...out, ...out.map((_, k) => at(n - k, up))];
}

describe('liesOnItself', () => {
    it('is true of a run out and back along itself', () => {
        expect(liesOnItself(strip(2, 0), TOL)).toBe(true);
    });

    it('is false of a strip of whole turns, whose vector area cancels', () => {
        const points = strip(2, 0.1);
        expect(vectorArea2(points).length()).toBeLessThan(TOL);
        expect(liesOnItself(points, TOL)).toBe(false);
    });

    it('is false of a thin strip, and of a loop that runs back on part of its way', () => {
        expect(liesOnItself(strip(1, 10 * TOL), TOL)).toBe(false);
        expect(liesOnItself([new Vector3(), new Vector3(2, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, 0)], TOL)).toBe(false);
    });
});
