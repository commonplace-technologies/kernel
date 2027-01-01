/**
 * Properties of the exact geometric predicates (Shewchuk's adaptive
 * orient2d and orient3d): each sign equals the sign of the determinant
 * computed exactly in BigInt, including on nearly degenerate input.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { orient2d, orient3d, planeSide } from './ExactPredicates';
import { Vector3 } from './linear';
import { exactOrient2d, exactOrient3d } from './exactOracle.testutil';

const RUNS = { numRuns: 300 };
const coord = fc.double({ min: -1e3, max: 1e3, noNaN: true, noDefaultInfinity: true });
const p2 = fc.tuple(coord, coord);
const p3 = fc.tuple(coord, coord, coord);
/** A point rounded from exactly on the line through a and b: the cases a plain determinant gets wrong. */
const nearLine = fc.tuple(p2, p2, fc.double({ min: -2, max: 3, noNaN: true })).map(([a, b, t]) => [a, b, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])] as [number, number]] as const);
/** A point rounded from exactly on the plane through a, b, c. */
const nearPlane = fc.tuple(p3, p3, p3, fc.double({ min: -1, max: 2, noNaN: true }), fc.double({ min: -1, max: 2, noNaN: true }))
    .map(([a, b, c, s, t]) => [a, b, c, a.map((v, i) => v + s * (b[i] - v) + t * (c[i] - v))] as const);

const xy = (p: readonly [number, number]) => ({ x: p[0], y: p[1] });
/** The sign as -1, 0 or 1, with no negative zero. */
const sgn = (x: number): -1 | 0 | 1 => (x > 0 ? 1 : x < 0 ? -1 : 0);
const v3 = (p: readonly number[]) => new Vector3(p[0], p[1], p[2]);

describe('orient2d', () => {
    it('has the sign of the exact determinant on random points', () => {
        fc.assert(fc.property(p2, p2, p2, (a, b, c) => {
            expect(sgn(orient2d(xy(a), xy(b), xy(c)))).toBe(exactOrient2d(a, b, c));
        }), RUNS);
    });

    it('has the sign of the exact determinant on points rounded from collinear', () => {
        fc.assert(fc.property(nearLine, ([a, b, c]) => {
            expect(sgn(orient2d(xy(a), xy(b), xy(c)))).toBe(exactOrient2d(a, b, c));
        }), RUNS);
    });

    it('flips sign when two points swap, and keeps it under a cyclic shift', () => {
        fc.assert(fc.property(nearLine, ([a, b, c]) => {
            const s = sgn(orient2d(xy(a), xy(b), xy(c)));
            expect(sgn(orient2d(xy(b), xy(a), xy(c)))).toBe(sgn(-s));
            expect(sgn(orient2d(xy(b), xy(c), xy(a)))).toBe(s);
        }), RUNS);
    });
});

describe('orient3d', () => {
    it('has the sign of the exact determinant (negated, d above abc when abc is counterclockwise from d) on random points', () => {
        fc.assert(fc.property(p3, p3, p3, p3, (a, b, c, d) => {
            expect(sgn(orient3d(v3(a), v3(b), v3(c), v3(d)))).toBe(sgn(-exactOrient3d(a, b, c, d)));
        }), RUNS);
    });

    it('has the sign of the exact determinant on points rounded from coplanar', () => {
        fc.assert(fc.property(nearPlane, ([a, b, c, d]) => {
            expect(sgn(orient3d(v3(a), v3(b), v3(c), v3(d)))).toBe(sgn(-exactOrient3d(a, b, c, d)));
        }), RUNS);
    });

    it('is zero when a point repeats', () => {
        fc.assert(fc.property(p3, p3, p3, (a, b, c) => {
            expect(sgn(orient3d(v3(a), v3(b), v3(c), v3(a)))).toBe(0);
        }), RUNS);
    });
});

describe('planeSide', () => {
    it('is −1, 0 or 1 and flips with the normal', () => {
        fc.assert(fc.property(p3, p3, p3, (p, anchor, n) => {
            const normal = { x: n[0], y: n[1], z: n[2] };
            const s = planeSide({ x: p[0], y: p[1], z: p[2] }, { x: anchor[0], y: anchor[1], z: anchor[2] }, normal);
            expect([-1, 0, 1]).toContain(s);
            expect(planeSide({ x: p[0], y: p[1], z: p[2] }, { x: anchor[0], y: anchor[1], z: anchor[2] }, { x: -n[0], y: -n[1], z: -n[2] })).toBe(sgn(-s));
        }), RUNS);
    });
});
