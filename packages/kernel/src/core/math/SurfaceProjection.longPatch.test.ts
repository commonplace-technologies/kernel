/**
 * A point's foot on a long patch that winds many times round (a thread's
 * flank, ABC 00066670: one trimmed patch for every turn of the thread).
 * The coarse grid's 16 cells along it each span more than half a turn, so
 * every node near a point can lie on the wrong turn, and the point read
 * as off the surface by a pitch.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { projectToSurface, type SurfaceEval } from './CurveSurfaceSolve';

/** A helicoid strip: `turns` turns round z, radius 1 to 1.2 across `v`, rising `pitch` a turn. */
function thread(turns: number, pitch: number): SurfaceEval {
    const w = 2 * Math.PI * turns;
    const point = (u: number, v: number) => new Vector3((1 + 0.2 * v) * Math.cos(w * u), (1 + 0.2 * v) * Math.sin(w * u), pitch * turns * u + 0.05 * v);
    return {
        u0: 0, u1: 1, v0: 0, v1: 1, closedU: false, scale: 2 * Math.hypot(1.2, pitch * turns),
        point,
        partials: (u, v) => ({
            su: new Vector3(-w * (1 + 0.2 * v) * Math.sin(w * u), w * (1 + 0.2 * v) * Math.cos(w * u), pitch * turns),
            sv: new Vector3(0.2 * Math.cos(w * u), 0.2 * Math.sin(w * u), 0.05),
        }),
        nodes: () => [],
    };
}

describe('projectToSurface on a patch that winds many turns', () => {
    it('finds the foot of every point on the surface, on its own turn', () => {
        const s = thread(24, 0.1);
        for (let k = 0; k < 40; k++) {
            const u = (k + 0.37) / 40, v = ((k * 7) % 40 + 0.5) / 40;
            const r = projectToSurface(s, s.point(u, v));
            expect(r.dist).toBeLessThan(1e-9);
            expect(Math.abs(r.u - u)).toBeLessThan(1e-9);
        }
    });
});
