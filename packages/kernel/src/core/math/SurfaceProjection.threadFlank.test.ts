/**
 * Points projected onto a thread's flank: one bicubic patch winding 28
 * turns (ABC 00068663). With no seed, the last search refines from the
 * turn grid nearest the point. Those cells bound how far the
 * surface turns, not how long they are, so the nearest few nodes can all
 * lie on the turns beside the point's own: 47 of 200 points on the flank
 * found no foot from the 8 nearest. Every point on the flank must find
 * its foot, and a point off it, which tries every start, must not try many.
 *
 * The fixture (gzipped JSON, in base64) is the flank's patch.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { gridSurfaceEval, type GridSurfaceValue } from './GridSurface';
import { gridSurfaceFromJSON } from '../half-edge/GridSurfaceJSON';
import type { SurfaceEval } from './CurveSurfaceSolve';
import { projectToSurface } from './SurfaceProjection';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

describe('projecting onto a thread flank winding many turns', () => {
    const flank = (): SurfaceEval => {
        const patch = JSON.parse(gunzipSync(Buffer.from(readFileSync(new URL('./SurfaceProjection.threadFlank.fixture.b64', import.meta.url), 'utf-8'), 'base64')).toString('utf-8'));
        return gridSurfaceEval(gridSurfaceFromJSON(patch) as GridSurfaceValue);
    };
    /** 200 parameters spread over `S`, the same on every run. */
    const spread = (S: SurfaceEval): Array<[number, number]> => {
        let seed = 12345;
        const next = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        return Array.from({ length: 200 }, () => [S.u0 + next() * (S.u1 - S.u0), S.v0 + next() * (S.v1 - S.v0)]);
    };

    it('finds the foot of every point on the flank, unseeded', () => {
        const S = flank();
        const missed: Array<[number, number, number]> = [];
        for (const [u, v] of spread(S)) {
            const r = projectToSurface(S, S.point(u, v).clone());
            if (!(r.dist <= 1e-9 * S.scale)) missed.push([u, v, r.dist]);
        }
        expect(missed).toEqual([]);
    }, 120_000);

    it('finds the foot of a point just off the flank without trying many starts', () => {
        const S = flank();
        let evaluations = 0;
        const counted: SurfaceEval = {
            ...S,
            point: (u, v) => { evaluations++; return S.point(u, v); },
            partials: (u, v) => { evaluations++; return S.partials(u, v); },
            pointInto: undefined,
            partialsInto: undefined,
        };
        const off = 1e-3 * S.scale;
        const points = spread(S).map(([u, v]) => {
            const { su, sv } = S.partials(u, v);
            const normal = su.clone().cross(sv).normalize();
            return S.point(u, v).clone().addScaledVector(normal, off);
        });
        projectToSurface(counted, points[0]); // builds the grids, once for the surface
        evaluations = 0;
        for (const p of points) expect(projectToSurface(counted, p).dist).toBeLessThanOrEqual(off * (1 + 1e-6));
        // About 2,200 a point, most of them in the searches before the last;
        // refining from the 64 nearest nodes took 4,700.
        expect(evaluations / points.length).toBeLessThan(3000);
    }, 120_000);
});
