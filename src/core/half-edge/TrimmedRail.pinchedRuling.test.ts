/**
 * A rail-pair face whose rails cross: a sweep that turns back on itself
 * pinches the face between its miters to a point, where the ruling has no
 * length. Read along a loop, that point takes the `v` of the rail the loop
 * arrives along (fuzz hunt bucket 13ba2c012f: an imprint through the pinch
 * split both rails there, and the loop read both new corners on one rail,
 * so the face's outer loop crossed itself in `(u, v)`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loopUV } from './TrimmedRail';
import { projectToRailPair, type RailPairValue } from '../math/RailPairEval';

// Two diagonals of a square: they cross at (1, 1, 0), halfway along each.
const rails: RailPairValue = {
    railA: { type: 'segment', a: new Vector3(0, 0, 0), b: new Vector3(2, 2, 0) },
    railB: { type: 'segment', a: new Vector3(0, 2, 0), b: new Vector3(2, 0, 0) },
};
const at = (u: number, v: number): Vector3 => {
    const a = new Vector3(2 * u, 2 * u, 0), b = new Vector3(2 * u, 2 - 2 * u, 0);
    return a.lerp(b, v);
};

describe('a rail pair pinched where its rails cross', () => {
    it('reads the pinch at the v the walk arrives with', () => {
        const pinch = new Vector3(1, 1, 0);
        expect(projectToRailPair(rails, pinch, { u: 0.45, v: 0 }).v).toBe(0);
        expect(projectToRailPair(rails, pinch, { u: 0.55, v: 1 }).v).toBe(1);
        expect(projectToRailPair(rails, pinch, { u: 0.55, v: 1 }).dist).toBeLessThan(1e-12);
    });

    it('leaves a point off the pinch where it is', () => {
        const p = at(0.3, 0.4);
        const r = projectToRailPair(rails, p, { u: 0.3, v: 1 });
        expect(r.u).toBeCloseTo(0.3, 9);
        expect(r.v).toBeCloseTo(0.4, 9);
    });

    it('walks a loop through the pinch on both rails, from any start (the pinch too), as the domain rectangle', () => {
        // Rail A out to the far end, the ruling up, rail B back, the ruling down: the pinch on each rail.
        const uvs: [number, number][] = [];
        for (let i = 0; i < 10; i++) uvs.push([i / 10, 0]);
        for (let i = 0; i < 10; i++) uvs.push([1, i / 10]);
        for (let i = 10; i > 0; i--) uvs.push([i / 10, 1]);
        for (let i = 10; i > 0; i--) uvs.push([0, i / 10]);
        for (let s = 0; s < uvs.length; s++) {
             // a walk does not start at the pinch: no side to read it on
            const order = [...uvs.slice(s), ...uvs.slice(0, s)];
            const ring = loopUV(rails, order.map(([u, v]) => at(u, v)));
            ring.forEach(([u, v], i) => {
                expect(u).toBeCloseTo(order[i][0], 6);
                expect(v).toBeCloseTo(order[i][1], 6);
            });
        }
    });
});
