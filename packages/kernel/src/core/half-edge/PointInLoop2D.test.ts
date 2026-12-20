import { describe, it, expect } from 'vitest';
import { pointInLoop2D, pointInLoopDropAxis, type Point2D } from './PointInLoop2D';
import { big, rng } from '../math/ExactOracle.testutil';

describe('pointInLoop2D', () => {
    const unitSquare: Point2D[] = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
    ];

    it('reports a point clearly inside a square as inside', () => {
        expect(pointInLoop2D(0.5, 0.5, unitSquare)).toBe(true);
    });

    it('reports a point clearly outside a square as outside', () => {
        expect(pointInLoop2D(2, 0.5, unitSquare)).toBe(false);
        expect(pointInLoop2D(-1, 0.5, unitSquare)).toBe(false);
        expect(pointInLoop2D(0.5, 5, unitSquare)).toBe(false);
        expect(pointInLoop2D(0.5, -1, unitSquare)).toBe(false);
    });

    it('returns false for degenerate polygons (< 3 points)', () => {
        expect(pointInLoop2D(0, 0, [])).toBe(false);
        expect(pointInLoop2D(0, 0, [[0, 0]])).toBe(false);
        expect(pointInLoop2D(0, 0, [[0, 0], [1, 0]])).toBe(false);
    });

    it('handles concave polygons correctly (L-shape)', () => {
        // L-shaped polygon: cut out the top-right quadrant of a 2x2 square.
        //   (0,2)──(1,2)
        //     │      │
        //     │    (1,1)──(2,1)
        //     │              │
        //   (0,0)──────────(2,0)
        const lShape: Point2D[] = [
            [0, 0],
            [2, 0],
            [2, 1],
            [1, 1],
            [1, 2],
            [0, 2],
        ];
        // Inside the bottom strip
        expect(pointInLoop2D(1.5, 0.5, lShape)).toBe(true);
        // Inside the left column
        expect(pointInLoop2D(0.5, 1.5, lShape)).toBe(true);
        // In the cut-out corner — NOT inside
        expect(pointInLoop2D(1.5, 1.5, lShape)).toBe(false);
    });

    it('classifies points near an outward arc bulge correctly', () => {
        // Simulates a planar face: straight chord on one side, a
        // semi-circular arc bulging outward on the other. Densify the
        // arc to a fine polyline (matching what HalfEdgeMesh does
        // before calling this utility).
        //
        //  chord from (-1, 0) to (1, 0); arc from (1, 0) over (0, 1)
        //  to (-1, 0), i.e., upper semicircle.
        const arcSamples: Point2D[] = [];
        const N = 64;
        for (let i = 0; i <= N; i++) {
            const theta = Math.PI * (i / N); // 0..π, traveling (1,0)→(-1,0)
            arcSamples.push([Math.cos(theta), Math.sin(theta)]);
        }
        // Loop: chord from (-1, 0) to (1, 0), then arc samples
        // (1,0)→(0,1)→(-1,0). Skip duplicates at endpoints.
        const loop: Point2D[] = [
            [-1, 0],
            ...arcSamples.slice(1, arcSamples.length - 1),
            // The arc's samples go (1,0) first — but we've already got
            // (-1,0). We'll prepend (1,0) at the right spot:
        ];
        // Rebuild more carefully: walk the boundary CCW.
        //   [-1,0] → chord → [1,0] → arc → [-1,0] (back to start)
        const ccw: Point2D[] = [[-1, 0], [1, 0]];
        for (let i = 1; i < arcSamples.length - 1; i++) {
            ccw.push(arcSamples[i]);
        }
        // Point inside the bulge region (above the chord, below the arc apex)
        expect(pointInLoop2D(0, 0.5, ccw)).toBe(true);
        // Point outside the arc (above its apex)
        expect(pointInLoop2D(0, 1.5, ccw)).toBe(false);
        // Point below the chord — outside
        expect(pointInLoop2D(0, -0.5, ccw)).toBe(false);
        // Point outside radially (beyond the arc)
        expect(pointInLoop2D(1.5, 0.5, ccw)).toBe(false);

        // Silence the unused `loop` in case linter complains.
        void loop;
    });

    it('classifies points near an inward arc bite correctly', () => {
        // Square with a semi-circular bite removed from the top edge.
        // Outer loop walks: bottom-left, bottom-right, up right side,
        // then follows the inward arc across the top from right to
        // left (dipping down), then down the left side.
        //
        //  (0,2)                 (2,2)
        //    │   ┌─ bite ─┐         │
        //    │    \     /           │
        //    │     \___/            │
        //    │                      │
        //  (0,0)────────────(2,0)
        //
        // Bite: semi-circle of radius 0.5 centered at (1, 2), dipping
        // down to y=1.5 at its apex, spanning from (0.5, 2) to (1.5, 2).
        const loop: Point2D[] = [
            [0, 0],
            [2, 0],
            [2, 2],
            [1.5, 2],
        ];
        // Arc samples (inward-bulging, center (1,2), radius 0.5,
        // going from (1.5, 2) down through (1, 1.5) to (0.5, 2)):
        const N = 64;
        for (let i = 1; i < N; i++) {
            const t = i / N;
            const theta = Math.PI * t; // 0..π
            // Parametrize from (1.5, 2) at θ=0 to (0.5, 2) at θ=π,
            // dipping DOWN (negative y from center).
            loop.push([1 + 0.5 * Math.cos(theta), 2 - 0.5 * Math.sin(theta)]);
        }
        loop.push([0.5, 2]);
        loop.push([0, 2]);

        // A point in the bitten-out region — NOT inside.
        expect(pointInLoop2D(1, 1.8, loop)).toBe(false);
        // A point below the bite (inside the bulk of the square).
        expect(pointInLoop2D(1, 1.0, loop)).toBe(true);
        // A point elsewhere in the square bulk.
        expect(pointInLoop2D(0.25, 1, loop)).toBe(true);
        // A point outside the square.
        expect(pointInLoop2D(3, 1, loop)).toBe(false);
    });
});

/**
 * The crossing test is an exact sign, not a
 * rounded abscissa. The oracle is the same even-odd cast with each
 * edge's orientation computed in BigInt (`ExactOracle.testutil.ts`).
 */
describe('pointInLoop2D is exact near an edge', () => {
    function exactInside(px: number, py: number, poly: ReadonlyArray<Point2D>): boolean {
        let inside = false;
        const X = big(px), Y = big(py);
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const [xi, yi] = poly[i], [xj, yj] = poly[j];
            if ((yi > py) === (yj > py)) continue;
            const o = (big(xj) - big(xi)) * (Y - big(yi)) - (big(yj) - big(yi)) * (X - big(xi));
            if (o !== 0n && (o > 0n) === (yj > py)) inside = !inside;
        }
        return inside;
    }

    it('classifies a point an ulp off an edge as the BigInt oracle does (the float division did not)', () => {
        // Found by sweeping points interpolated onto a triangle's edge: the
        // rounded crossing abscissa put this point outside; it is inside.
        const poly: Point2D[] = [
            [2.3878083983436227, 9.134932646993548],
            [26.12491666339338, 9.26981459138915],
            [20.493411752395332, 28.557835568208247],
        ];
        const px = 24.092026983744734, py = 16.232503855505055;
        expect(exactInside(px, py, poly)).toBe(true);
        expect(pointInLoop2D(px, py, poly)).toBe(true);
    });

    it('agrees with the oracle on points rounded onto random edges, at every scale', () => {
        const next = rng(20261125);
        const wrong: string[] = [];
        for (let t = 0; t < 20000; t++) {
            const s = 2 ** Math.floor(next() * 40 - 20);
            const o = (next() - 0.5) * s * 1e4;
            const poly: Point2D[] = [
                [o + next() * s, o + next() * s],
                [o + (next() + 2) * s, o + next() * s],
                [o + (next() + 2) * s, o + (next() + 2) * s],
                [o + next() * s, o + (next() + 2) * s],
            ];
            const k = Math.floor(next() * 4);
            const a = poly[k], b = poly[(k + 1) % 4], f = next();
            const px = a[0] + f * (b[0] - a[0]), py = a[1] + f * (b[1] - a[1]);
            if (pointInLoop2D(px, py, poly) !== exactInside(px, py, poly)) wrong.push(`2D ${t}`);
            const pts = poly.map(([x, y]) => ({ x: 7, y: x, z: y }));
            if (pointInLoopDropAxis(px, py, pts, 0) !== exactInside(px, py, poly)) wrong.push(`dropAxis ${t}`);
        }
        expect(wrong).toEqual([]);
    });
});
