/**
 * `flattenArap`.
 *
 * - Where a piece sits on the page changes nothing. Its convergence test
 *   took the largest seed coordinate for the piece's size, and its solve
 *   carried the seed's position into the right-hand side, so a piece a
 *   million units from the origin stopped after one or two steps, 2e5
 *   times less settled.
 * - Obtuse triangles' negative cotangent weights are kept: each triangle's
 *   weighted energy `Σ cot θₖ |A eₖ|²` is `2·area·|A|²_F`, never negative,
 *   so the system stays positive semi-definite (checked here directly).
 */
import { describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from '../math/linear';
import { flattenArap } from './Arap';

const sliver = [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(1, 0.05, 0), new Vector3(1, -0.05, 0)];
const tris: Array<[number, number, number]> = [[0, 1, 2], [1, 0, 3]];
const seedAt = (o: Vector2) => sliver.map((p, i) => new Vector2(p.x + 0.05 * Math.sin(3 * i), p.y + 0.05 * Math.cos(5 * i)).add(o));

describe('flattenArap', () => {
    it('flattens the same wherever the seed sits', () => {
        const near = flattenArap({ positions: sliver, triangles: tris, seed: seedAt(new Vector2(0, 0)) });
        const far = flattenArap({ positions: sliver, triangles: tris, seed: seedAt(new Vector2(1e6, -3e5)) });
        expect(far.iterations).toBe(near.iterations);
        expect(far.maxStrain).toBeCloseTo(near.maxStrain, 9);
        expect(near.maxStrain).toBeLessThan(1e-4);
    });

    it('an obtuse triangle\'s cotangent energy is never negative', () => {
        // Triangle with a 174° corner; any linear map A of the plane.
        const p = [new Vector2(0, 0), new Vector2(2, 0), new Vector2(1, 0.05)];
        const cot = (a: Vector2, b: Vector2, c: Vector2) => {
            const u = b.clone().sub(a), v = c.clone().sub(a);
            return u.dot(v) / Math.abs(u.x * v.y - u.y * v.x);
        };
        const w = [cot(p[0], p[1], p[2]), cot(p[1], p[2], p[0]), cot(p[2], p[0], p[1])];
        expect(Math.min(...w)).toBeLessThan(0);
        const edges = [p[2].clone().sub(p[1]), p[0].clone().sub(p[2]), p[1].clone().sub(p[0])];
        for (const [a, b, c, d] of [[1, 0, 0, 1], [1, 0, 0, -1], [0, 1, 1, 0], [3, -2, 0.5, 7], [1, 40, 0, 1]]) {
            const energy = edges.reduce((s, e, k) => s + w[k] * ((a * e.x + b * e.y) ** 2 + (c * e.x + d * e.y) ** 2), 0);
            expect(energy).toBeGreaterThanOrEqual(-1e-9 * Math.abs(energy));
        }
    });
});
