/**
 * A seeded projection whose seed does not land on the surface falls back
 * to the coarse grid; when the seed is the grid's own best node (a face's
 * domain seed reads the same grid: `FaceFaceIntersection`'s overlap
 * tracks, ABC 00069438's carve) that start's refinement is the seed's,
 * and is not read twice. Same answer as the unseeded projection, in the
 * same surface reads.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { patchSurface, projectFromCoarseSeed, projectToSurface, type SurfaceEval } from './CurveSurfaceSolve';

/** A bicubic saddle over [0, 3]², its evaluations counted. */
function saddle(count: { n: number }): SurfaceEval {
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(i, j, 0.3 * (i - 1.5) * (j - 1.5)));
    const s = patchSurface([{ controls, weights: new Array(16).fill(1), u0: 0, u1: 1, v0: 0, v1: 1 }]);
    // Only `point` and `partials`: every read goes through the count.
    return {
        u0: s.u0, u1: s.u1, v0: s.v0, v1: s.v1, closedU: s.closedU, scale: s.scale, nodes: s.nodes,
        point: (u, v) => { count.n++; return s.point(u, v); },
        partials: (u, v) => { count.n++; return s.partials(u, v); },
    };
}

/** The coarse grid's nearest node to `p` (17 × 17, as `projectToSurface` reads it). */
function coarseBest(s: SurfaceEval, p: Vector3): { u: number; v: number } {
    let best = { u: s.u0, v: s.v0 }, bd = Infinity;
    for (let i = 0; i <= 16; i++) {
        for (let j = 0; j <= 16; j++) {
            const u = s.u0 + ((s.u1 - s.u0) * i) / 16, v = s.v0 + ((s.v1 - s.v0) * j) / 16;
            const d = s.point(u, v).distanceToSquared(p);
            if (d < bd) { bd = d; best = { u, v }; }
        }
    }
    return best;
}

describe('projectToSurface — seeded at the coarse grid best node', () => {
    it('answers as the unseeded projection, without refining that node twice', () => {
        const count = { n: 0 };
        const s = saddle(count);
        // Reads the coarse grid and the surface's extent once.
        projectToSurface(s, new Vector3(0, 0, 5), { u: 0.5, v: 0.5 });
        for (let i = 0; i < 25; i++) {
            // Points well off the surface: the seed's foot is not on it.
            const p = new Vector3(0.3 + 0.1 * i, 2.7 - 0.09 * i, 0.5 + 0.04 * i);
            const seed = coarseBest(s, p);
            count.n = 0;
            const seeded = projectToSurface(s, p, seed);
            const seededReads = count.n;
            count.n = 0;
            const plain = projectToSurface(s, p);
            expect(seeded.dist).toBeGreaterThan(0.1);
            expect(seeded).toEqual(plain);
            expect(seededReads).toBe(count.n);
        }
    });

    it('projectFromCoarseSeed answers as the projection seeded there, on the surface and off it', () => {
        const count = { n: 0 };
        const s = saddle(count);
        projectToSurface(s, new Vector3(0, 0, 5), { u: 0.5, v: 0.5 });
        for (let i = 0; i < 25; i++) {
            const u = 0.03 + 0.037 * i, v = 0.97 - 0.031 * i;
            for (const p of [s.point(u, v), s.point(u, v).add(new Vector3(0.1, -0.2, 0.6))]) {
                const want = projectToSurface(s, p, coarseBest(s, p));
                expect(projectFromCoarseSeed(s, p)).toEqual(want);
            }
        }
    });
});
