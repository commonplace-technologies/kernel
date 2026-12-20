/**
 * The projection's Gauss–Newton stops halving a step once the move it
 * predicts is below the rounding of the point's coordinates:
 * halving on until `(u, v)` stopped changing in its last bit read the
 * surface many more times for no nearer foot.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { patchSurface, type SurfaceEval } from './CurveSurfaceSolve';
import { refineProjection } from './SurfaceProjectionRefine';
import { FLOAT64_EPSILON } from './tolerances/basis';

/** A rational bicubic dome far from the origin, its point reads counted. */
function dome(count: { n: number }, offset: number): SurfaceEval {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            const x = i - 1.5, y = j - 1.5;
            controls.push(new Vector3(offset + x, offset + y, 2 - 0.4 * (x * x + y * y) + 0.1 * x * y));
            weights.push(1 + 0.2 * ((i + j) % 2));
        }
    }
    const s = patchSurface([{ controls, weights, u0: 0, u1: 1, v0: 0, v1: 1 }]);
    return {
        ...s,
        point: (u, v) => { count.n++; return s.point(u, v); },
        partials: (u, v) => s.partials(u, v),
        pointInto: undefined,
        partialsInto: undefined,
    };
}

/** The same Gauss–Newton halving to the last bit, as it was before. */
function toLastBit(surf: SurfaceEval, p: Vector3, u: number, v: number): { u: number; v: number; dist: number } {
    let at = surf.point(u, v);
    let d = at.distanceTo(p);
    for (let it = 0; it < 60; it++) {
        const { su, sv } = surf.partials(u, v);
        const r = at.clone().sub(p);
        const a11 = su.dot(su), a12 = su.dot(sv), a22 = sv.dot(sv);
        const b1 = -su.dot(r), b2 = -sv.dot(r);
        const det = a11 * a22 - a12 * a12;
        const du = (b1 * a22 - b2 * a12) / det, dv = (a11 * b2 - a12 * b1) / det;
        let step = 1, moved = false;
        for (let k = 0; k < 30; k++) {
            const nu = Math.min(1, Math.max(0, u + step * du)), nv = Math.min(1, Math.max(0, v + step * dv));
            if (k > 0 && nu === u && nv === v) break;
            const q = surf.point(nu, nv);
            const nd = q.distanceTo(p);
            if (nd < d) { moved = true; u = nu; v = nv; d = nd; at = q; break; }
            step *= 0.5;
        }
        if (!moved) break;
    }
    return { u, v, dist: d };
}

describe('refineProjection stops at the rounding of the point', () => {
    for (const offset of [0, 1e4]) {
        it(`finds the same foot in fewer reads (surface ${offset} from the origin)`, () => {
            const now = { n: 0 }, before = { n: 0 };
            let readsNow = 0, readsBefore = 0;
            const sNow = dome(now, offset), sBefore = dome(before, offset);
            let seed = 12345;
            const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
            for (let k = 0; k < 400; k++) {
                const u = rand(), v = rand();
                const foot = sNow.point(u, v);
                const { su, sv } = sNow.partials(u, v);
                // On the surface, off it along the normal (a tolerant edge), and inside a corner.
                const off = (k % 3) * 0.01;
                const p = foot.clone().addScaledVector(su.clone().cross(sv).normalize(), off);
                const s0 = { u: Math.min(1, u + 0.05 * (rand() - 0.5)), v: Math.min(1, v + 0.05 * (rand() - 0.5)) };
                const n0 = now.n, b0 = before.n;
                const a = refineProjection(sNow, p, Math.max(0, s0.u), Math.max(0, s0.v));
                const b = toLastBit(sBefore, p, Math.max(0, s0.u), Math.max(0, s0.v));
                readsNow += now.n - n0; readsBefore += before.n - b0;
                // The two feet are as near as the coordinates' rounding allows.
                const scale = Math.max(Math.abs(foot.x), Math.abs(foot.y), Math.abs(foot.z), 1);
                expect(Math.abs(a.dist - b.dist)).toBeLessThanOrEqual(64 * FLOAT64_EPSILON * scale);
                expect(sNow.point(a.u, a.v).distanceTo(sNow.point(b.u, b.v))).toBeLessThanOrEqual(1e-7 * scale);
            }
            expect(readsNow).toBeLessThan(0.7 * readsBefore);
        });
    }
});
