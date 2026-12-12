/**
 * ADR-108 D2 — the general curve × surface solve seeds Newton's method at
 * each leaf's center, so a leaf holding two points found only one: Newton
 * left the leaf for the nearer point and the other was never seeded. A
 * ray up through a 6 mm fillet at the foot of a wall (a ruled wall between
 * two quarter ellipses, rulings about 0.32 long) leaves it and re-enters it
 * 2.4e-3 further on, inside one leaf at both resolutions, which then agreed
 * on one point. The point-in-solid ray count read a piece of a cut inside the
 * part as outside it, and a push into NIST CTC 02 refused its carve. The
 * wall and ray are as read from that model; both points are found at three
 * scales.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { bernsteinCurve, genericCurveSurface, railPairSurface } from './CurveSurfaceSolve';
import { TOLERANCES } from './KernelTolerances';

const RAIL_A = {
    center: [0.264, 0.3615914979062129, 0.006000000000000006],
    axisU: [0.005744097232839188, -0.0011050946821050517, -0.0017335936604895778],
    axisV: [0.0017335936604895648, 6.245004513516501e-19, 0.005744097232839145],
    startAngle: 0.2931113588270904, sweepAngle: -1.5707963267949019,
};
const RAIL_B = {
    center: [0.264, 0.038408502093786906, 0.006],
    axisU: [-0.005744097232839141, -0.0011050946821050205, 0.0017335936604896084],
    axisV: [0.001733593660489607, 2.498001805406602e-19, 0.005744097232839138],
    startAngle: 2.848481294762697, sweepAngle: 1.5707963267948948,
};
const START = [0.1607504, 0.0605926, -0.3041295];
const END = [0.2799569638767706, 0.09932516052380887, 0.033549657996804316];

describe('ADR-108 D2 — a line in and out of a narrow fillet: two points in one leaf', () => {
    for (const k of [1, 1e-3, 40]) {
        it(`finds both points (scale ${k})`, () => {
            const at = (p: number[]) => new Vector3(p[0] * k, p[1] * k, p[2] * k);
            const rail = (e: typeof RAIL_A) => ({
                type: 'ellipse' as const, center: at(e.center), axisU: at(e.axisU), axisV: at(e.axisV),
                startAngle: e.startAngle, sweepAngle: e.sweepAngle,
            });
            const surf = railPairSurface({ railA: rail(RAIL_A), railB: rail(RAIL_B) }, false);
            const curve = bernsteinCurve([at(START), at(END)]);
            const tol = TOLERANCES.railSurfaceIncidenceRel * Math.max(curve.scale, surf.scale);
            const r = genericCurveSurface(curve, surf, tol);
            expect(r.overlaps).toEqual([]);
            expect(r.points.map((p) => p.tangent)).toEqual([false, false]);
            const [p, q] = r.points.slice().sort((a, b) => a.t - b.t);
            // Out of the fillet a third of the way round it, back in near its top, 2.4e-3 further on.
            expect(p.point.distanceTo(q.point) / k).toBeCloseTo(2.44e-3, 4);
            for (const x of [p, q]) {
                expect(x.point.distanceTo(surf.point(x.u, x.v))).toBeLessThanOrEqual(tol);
                expect(x.u).toBeGreaterThan(0);
                expect(x.u).toBeLessThan(1);
            }
        });
    }
});
