/**
 * `surfaceIntersectionAlong`: a curve crossing a closed band's seam at a
 * chart sample holds the seam at that sample (ABC 00066670).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { surfaceIntersectionAlong, CHART_SAMPLES } from './SurfaceIntersectionAlong';
import { railPairPoint, type RailPairValue } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { railPairScale } from '../math/RailPairScale';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);

describe('surfaceIntersectionAlong: a seam crossed at a chart sample', () => {
    for (const k of [1, 1e-2, 100]) {
        it(`puts every seam node on both surfaces to rounding (scale ${k})`, () => {
            const ring = (z: number) => ({
                type: 'arc' as const, center: v3(0, 0, z), radius: k,
                normal: v3(0, 0, 1), refAxis: v3(1, 0, 0), startAngle: 0, sweepAngle: 2 * Math.PI,
            });
            const cyl: RailPairValue = { railA: ring(0), railB: ring(2 * k) };
            const flat: RailPairValue = {
                railA: { type: 'segment', a: v3(-2 * k, -2 * k, 0.5 * k), b: v3(2 * k, -2 * k, 0.9 * k) },
                railB: { type: 'segment', a: v3(-2 * k, 2 * k, 0.5 * k), b: v3(2 * k, 2 * k, 0.9 * k) },
            };
            // Half a turn either side of the seam (angle 0): sample 12 of 24 is on it.
            expect(CHART_SAMPLES % 2).toBe(0);
            const point = (s: number): Vector3 => {
                const t = 2 * Math.PI * (s - 0.5) * 0.9;
                return v3(k * Math.cos(t), k * Math.sin(t), k * (0.7 + 0.1 * Math.cos(t)));
            };
            const curve = surfaceIntersectionAlong(point, cyl, flat);
            expect(curve).not.toBeNull();
            const band = TOLERANCES.railSurfaceIncidenceRel * Math.max(railPairScale(cyl), railPairScale(flat));
            const { nodes, hold } = curve!;
            const seams = hold.flatMap((h, i) => (h === 'seam' ? [i] : []));
            expect(seams.length).toBe(1);
            for (const i of [seams[0], seams[0] + 1]) {
                const [u, v, s, t] = nodes[i];
                expect(railPairPoint(cyl, u, v).distanceTo(railPairPoint(flat, s, t))).toBeLessThan(1e-3 * band);
            }
            // No stretch of next to no length before the seam.
            const [u0, v0] = nodes[seams[0] - 1], [u1, v1] = nodes[seams[0]];
            expect(railPairPoint(cyl, u0, v0).distanceTo(railPairPoint(cyl, u1, v1))).toBeGreaterThan(1e-3 * k);
        });
    }
});
