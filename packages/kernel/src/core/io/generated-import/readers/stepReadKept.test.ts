/**
 * The work a STEP read keeps across a body's re-reads (a body whose strict
 * read stops is read a face at a time and then whole again): surface
 * inversions (`withInversions`) and offset-surface fits
 * (`keptOffsetNurbs`). Each kept answer is the one fresh work gives, and
 * no caller's copy is another's.
 */
import { describe, expect, it } from 'vitest';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { invertOn, withInversions } from './stepTrimChains';
import { keptOffsetNurbs, offsetNurbs } from './stepOffsetSurface';

const R = 5, H = 10;
// A circle of radius R round +z (u, rational quadratic), extruded from 0 to H (v).
const sq = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
function extrusion(): ImportNurbsSurface {
    const controls: Vec3[] = [], weights: number[] = [];
    for (const [i, [x, y]] of sq.entries()) for (const z of [0, H]) { controls.push([R * x, R * y, z]); weights.push(i % 2 ? Math.SQRT1_2 : 1); }
    return { degreeU: 2, degreeV: 1, countU: 9, countV: 2, controls, weights, knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4], knotsV: [0, 0, H, H] };
}

describe('inversions kept while a file is read', () => {
    const points: Vec3[] = [[6, 1, 3], [-2, 5.5, 7], [0.3, -4.9, 1]];

    it('give what a fresh inversion gives, on each copy of a surface', () => {
        const fresh = points.map((p) => invertOn(extrusion(), p));
        const kept = withInversions(() => {
            const a = extrusion(), b = extrusion();
            // Each point twice, on two copies of one surface: the second is a kept one.
            return points.map((p) => [invertOn(a, p), invertOn(b, p)]);
        });
        for (const [k, [first, again]] of kept.entries()) {
            expect(first).toEqual(fresh[k]);
            expect(again).toEqual(fresh[k]);
            expect(again.uv).not.toBe(first.uv);
        }
    });

    it('are kept by start and cap too', () => {
        withInversions(() => {
            const s = extrusion(), p: Vec3 = [6, 1, 3];
            const from = invertOn(s, p, [0.5, 2]), capped = invertOn(s, p, undefined, undefined, 1e-9);
            expect(from).toEqual(invertOn(extrusion(), p, [0.5, 2]));
            expect(capped).toEqual(invertOn(extrusion(), p, undefined, undefined, 1e-9));
        });
    });
});

describe('offset fits kept for a read', () => {
    it('give the fresh fit, a copy for each caller', () => {
        const owner = {}, tol = 1e-3;
        const fresh = offsetNurbs(extrusion(), 0.5, tol);
        const a = keptOffsetNurbs(owner, 7, extrusion(), 0.5, tol, tol);
        const b = keptOffsetNurbs(owner, 7, extrusion(), 0.5, tol, tol);
        expect(a).toEqual(fresh);
        expect(b).toEqual(fresh);
        a.surface.controls[0][0] += 1;
        expect(b.surface.controls[0][0]).toBe(fresh.surface.controls[0][0]);
        expect(keptOffsetNurbs(owner, 7, extrusion(), 0.5, tol, tol)).toEqual(fresh);
    });

    it('are kept apart by entity, distance and base', () => {
        const owner = {}, tol = 1e-3;
        const near = keptOffsetNurbs(owner, 7, extrusion(), 0.5, tol, tol);
        expect(keptOffsetNurbs(owner, 8, extrusion(), 0.25, tol, tol)).toEqual(offsetNurbs(extrusion(), 0.25, tol));
        const taller = extrusion();
        taller.knotsV = [0, 0, 2 * H, 2 * H];
        for (let i = 1; i < taller.controls.length; i += 2) taller.controls[i] = [taller.controls[i][0], taller.controls[i][1], 2 * H];
        expect(keptOffsetNurbs(owner, 7, taller, 0.5, tol, tol)).toEqual(offsetNurbs(taller, 0.5, tol));
        expect(keptOffsetNurbs(owner, 7, extrusion(), 0.5, tol, tol)).toEqual(near);
    });
});
