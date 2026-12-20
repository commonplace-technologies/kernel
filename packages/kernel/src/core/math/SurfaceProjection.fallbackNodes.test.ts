/**
 * An unseeded projection whose nearest grid nodes all lie in
 * other basins stopped at a local minimum. On a surface whose waves are
 * under two coarse-grid cells long, a point on the surface read 0.027 off
 * with four fallback nodes; eight find its own crest.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { sampledSurface } from './CurveSurfaceSolve';
import { projectToSurface } from './SurfaceProjection';

function lcg(seed: number): () => number {
    return () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
}

describe('projectToSurface — a point on a short-waved surface lands on it', () => {
    for (const k of [60, 90]) {
        it(`sin(${k}u)·cos(${0.7 * k}v): 400 points on the surface project onto it`, () => {
            const surf = sampledSurface(
                (u, v) => new Vector3(u, v, 0.08 * Math.sin(k * u) * Math.cos(0.7 * k * v)),
                { u0: 0, u1: 1, v0: 0, v1: 1 },
            );
            const r = lcg(7);
            let worst = 0;
            for (let n = 0; n < 400; n++) {
                const p = surf.point(r(), r());
                worst = Math.max(worst, projectToSurface(surf, p).dist);
            }
            expect(worst).toBeLessThan(1e-9);
        });
    }
});
