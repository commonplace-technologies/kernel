/**
 * ADR-108 D2 — the general curve × surface solve sizes its leaves from the
 * smaller operand. A ray clipped to a narrow rounded wall (a ruled wall
 * between two quarter circles of radius 0.002, rulings about 0.32 long)
 * is a segment about 0.03 long, and crosses the wall twice, about 0.002
 * apart, at a shallow angle. With leaves sized from the wall, both of the
 * first two resolutions kept the segment whole or nearly so, each found
 * one crossing, and their agreement certified that one; a push that cut
 * along the wall then lost the other crossing and refused the carve. The
 * wall and ray are as read from a model; both crossings are found at
 * three scales.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { bernsteinCurve, genericCurveSurface, railPairSurface } from './CurveSurfaceSolve';
import { TOLERANCES } from './KernelTolerances';

const W = 0.804737854124365;
const RAIL_A = [
    [1.4019999999825017, 0.04862068230590415, 1.3825691415761046],
    [1.4019999999825017, 0.04744910943065034, 1.3825691415761043],
    [1.4011715728650036, 0.046620682305904146, 1.3817407144586062],
    [1.4, 0.046620682305904146, 1.3805691415936028],
];
const RAIL_B = [
    [1.4019999999825017, 0, 1.7019999999825017],
    [1.4019999999825017, -0.0011715728752538096, 1.7019999999825015],
    [1.4011715728650036, -0.0020000000000000018, 1.7011715728650034],
    [1.4, -0.0020000000000000018, 1.7],
];
const ORIGIN = [1.400450103448093, 0.0019486936357505625, 1.6743347691212525];
const DIRECTION = [0.3309536611540891, 0.10753336304935483, 0.9375];
const LENGTH = 0.03178566583908966;
/** The two crossings, as parameters along the segment. */
const EXPECTED_T = [0.024558622, 0.083210698];

describe('ADR-108 D2 — a short line across a narrow wall: leaves from the smaller operand', () => {
    for (const k of [1, 1e-3, 40]) {
        it(`finds both crossings (scale ${k})`, () => {
            const at = (p: number[]) => new Vector3(p[0] * k, p[1] * k, p[2] * k);
            const rail = (pts: number[][]) => ({ type: 'rational-bezier-cubic' as const, controls: pts.map(at) as [Vector3, Vector3, Vector3, Vector3], weights: [1, W, W, 1] as [number, number, number, number] });
            const surf = railPairSurface({ railA: rail(RAIL_A), railB: rail(RAIL_B) }, false);
            const o = at(ORIGIN);
            const curve = bernsteinCurve([o, o.clone().addScaledVector(new Vector3(DIRECTION[0], DIRECTION[1], DIRECTION[2]).normalize(), LENGTH * k)]);
            const tol = TOLERANCES.railSurfaceIncidenceRel * Math.max(curve.scale, surf.scale);
            const r = genericCurveSurface(curve, surf, tol);
            expect(r.overlaps).toEqual([]);
            expect(r.points.map((p) => p.tangent)).toEqual([false, false]);
            const ts = r.points.map((p) => p.t).sort((a, b) => a - b);
            for (let i = 0; i < 2; i++) expect(ts[i]).toBeCloseTo(EXPECTED_T[i], 6);
            for (const p of r.points) expect(p.point.distanceTo(surf.point(p.u, p.v))).toBeLessThanOrEqual(tol);
        });
    }
});
