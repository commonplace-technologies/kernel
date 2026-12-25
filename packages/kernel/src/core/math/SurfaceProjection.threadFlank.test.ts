/**
 * Points projected onto a thread's flank: one bicubic patch winding 28
 * turns (ABC 00068663). With no seed, the last search refines from the
 * nodes of the turn grid nearest the point. Those cells bound how far the
 * surface turns, not how long they are, so the nearest few nodes can all
 * lie on the turns beside the point's own: 47 of 200 points on the flank
 * found no foot from the 8 nearest. Every point on the flank must find
 * its foot.
 *
 * The fixture (gzipped JSON, in base64) is the flank's patch.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { gridSurfaceEval, type GridSurfaceValue } from './GridSurface';
import { gridSurfaceFromJSON } from '../half-edge/GridSurfaceJSON';
import { projectToSurface } from './SurfaceProjection';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

describe('projecting onto a thread flank winding many turns', () => {
    it('finds the foot of every point on the flank, unseeded', () => {
        const patch = JSON.parse(gunzipSync(Buffer.from(readFileSync(new URL('./SurfaceProjection.threadFlank.fixture.b64', import.meta.url), 'utf-8'), 'base64')).toString('utf-8'));
        const S = gridSurfaceEval(gridSurfaceFromJSON(patch) as GridSurfaceValue);
        let seed = 12345;
        const next = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        const missed: Array<[number, number, number]> = [];
        for (let k = 0; k < 200; k++) {
            const u = S.u0 + next() * (S.u1 - S.u0), v = S.v0 + next() * (S.v1 - S.v0);
            const r = projectToSurface(S, S.point(u, v).clone());
            if (!(r.dist <= 1e-9 * S.scale)) missed.push([u, v, r.dist]);
        }
        expect(missed).toEqual([]);
    }, 120_000);
});
