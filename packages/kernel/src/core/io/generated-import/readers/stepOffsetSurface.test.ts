/**
 * `offsetNurbs` on an extrusion: fitted within `tol`, then on toward `aim`
 * across the curved direction alone (ABC 74306, a thin wall whose volume
 * moved a part in 10⁵ with a fit only within the cap).
 */
import { describe, expect, it } from 'vitest';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { nurbsSurfacePoint } from '../importNurbs';
import { netSize, nurbsUnitNormal, offsetNurbs } from './stepOffsetSurface';
import { STEP_OFFSET_FIT_REL } from '../../../math/tolerances/io';

const R = 5, H = 10, d = 0.5;
// A circle of radius R round +z (u, rational quadratic), extruded from 0 to H (v, straight): its normal points out.
const sq = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
const controls: Vec3[] = [], weights: number[] = [];
for (const [i, [x, y]] of sq.entries()) for (const z of [0, H]) { controls.push([R * x, R * y, z]); weights.push(i % 2 ? Math.SQRT1_2 : 1); }
const extrusion: ImportNurbsSurface = { degreeU: 2, degreeV: 1, countU: 9, countV: 2, controls, weights, knotsU: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4], knotsV: [0, 0, H, H] };

/** The worst distance of `s` from the cylinder of radius R + d, on a fine grid. */
function off(s: ImportNurbsSurface): number {
    let worst = 0;
    for (let i = 0; i <= 400; i++) for (let j = 0; j <= 4; j++) {
        const p = nurbsSurfacePoint(s, (4 * i) / 400, (H * j) / 4);
        worst = Math.max(worst, Math.abs(Math.hypot(p[0], p[1]) - (R + d)));
    }
    return worst;
}

describe('offsetNurbs', () => {
    it('fits an extrusion\'s offset on toward its aim, refining round it only', () => {
        const tol = 1e-3, aim = 1e-7;
        const loose = offsetNurbs(extrusion, d, tol);
        const tight = offsetNurbs(extrusion, d, tol, aim);
        expect(loose.error).toBeLessThanOrEqual(tol);
        expect(off(loose.surface)).toBeGreaterThan(10 * aim);
        expect(tight.error).toBeLessThanOrEqual(aim);
        expect(off(tight.surface)).toBeLessThan(2 * aim);
        // Straight up it stays the loose fit's: refined round the circle alone.
        expect(tight.surface.countV).toBe(loose.surface.countV);
        expect(tight.surface.countU).toBeGreaterThan(loose.surface.countU);
    });

    it('fits the offset of a one-span sheet that turns tightly, cutting only its curved direction', () => {
        // The Gehry G.7 (Wiggle Side Chair) ribbon as the writer sends it: a cubic path in millimeters,
        // its rulings 350 mm along x, offset 70 mm; the path turns down to a radius of about 97 mm.
        const P: Vec3[] = [];
        for (const [y, z] of [[0, 0], [700, 200], [-500, 600], [-100, 850]]) for (const x of [-175, 175]) P.push([x, y, z]);
        const sheet: ImportNurbsSurface = { degreeU: 3, degreeV: 1, countU: 4, countV: 2, controls: P, weights: P.map(() => 1), knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 1, 1] };
        const tol = STEP_OFFSET_FIT_REL * netSize(sheet);
        for (const offset of [70, -70]) {
            const { surface, error } = offsetNurbs(sheet, offset, tol);
            expect(error).toBeLessThanOrEqual(tol);
            // Along the rulings the offset is a line: one cubic piece.
            expect(surface.countV).toBe(4);
        }
    });

    it('fits the offset of a patch closing to a pole whose controls agree only to the last digit (ABC 0007 00072172)', () => {
        // An eighth of a sphere: a quarter circle in v, from the equator to the pole, turned a quarter round z in u.
        const r = 0.01, c: Vec3 = [0.1, -0.2, 0.3], w = [1, Math.SQRT1_2, 1];
        const arc = [[1, 0], [1, 1], [0, 1]], controls: Vec3[] = [], weights: number[] = [];
        for (const [i, [x, y]] of arc.entries()) for (const [j, [rho, z]] of arc.entries()) {
            const jitter = j === 2 ? (i - 1) * 2 ** -55 : 0;
            controls.push([c[0] + r * rho * x + jitter, c[1] + r * rho * y - jitter, c[2] + r * z]);
            weights.push(w[i] * w[j]);
        }
        const eighth: ImportNurbsSurface = { degreeU: 2, degreeV: 2, countU: 3, countV: 3, controls, weights, knotsU: [0, 0, 0, 1, 1, 1], knotsV: [0, 0, 0, 1, 1, 1] };
        // The rows differ at the pole, by rounding alone.
        expect(controls[2]).not.toEqual(controls[8]);
        // The normal at the pole is the sphere's, whichever way round it is come to.
        for (const u of [0, 0.3, 0.7, 1]) expect(nurbsUnitNormal(eighth, u, 1)[2]).toBeGreaterThan(1 - 1e-6);
        const by = 0.0025, tol = 1e-6;
        const { surface, error } = offsetNurbs(eighth, by, tol);
        expect(error).toBeLessThanOrEqual(tol);
        for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) {
            const p = nurbsSurfacePoint(surface, i / 40, j / 40);
            expect(Math.abs(Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - (r + by))).toBeLessThanOrEqual(2 * tol);
        }
    });
});
