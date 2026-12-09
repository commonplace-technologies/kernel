/**
 * On a closed band a solve's `u`
 * runs freely past the seam (`newtonCurveSurface`). The sampled surfaces'
 * u-derivative clamped its difference to the domain: just past the end it
 * differenced backwards over the whole overshoot, and at `1 + h` it read
 * 0/0. It now differences across the seam.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { sampledRailPairSurface, sampledSurface } from './CurveSurfaceSolve';

const TAU = 2 * Math.PI;
const cylinder = (u: number, v: number) => new Vector3(Math.cos(TAU * u), Math.sin(TAU * u), v);
const exactSu = (u: number) => new Vector3(-TAU * Math.sin(TAU * u), TAU * Math.cos(TAU * u), 0);

describe('closed-band u-derivative across the seam', () => {
    const surfaces = {
        sampledSurface: sampledSurface(cylinder, { u0: 0, u1: 1, v0: 0, v1: 1 }, { closedU: true }),
        sampledRailPairSurface: sampledRailPairSurface((u) => cylinder(u, 0), (u) => cylinder(u, 1), true),
    };
    for (const [name, s] of Object.entries(surfaces)) {
        it(`${name}: S_u is the cylinder's at, near and past the seam`, () => {
            for (const u of [0, 1e-7, 0.3, 1 - 1e-7, 1, 1 + Math.cbrt(Number.EPSILON), 1 + 1e-6, 1.3, -0.2]) {
                const su = s.partials(u, 0.5).su;
                expect(su.distanceTo(exactSu(u)), `u = ${u}`).toBeLessThan(1e-6);
            }
        });
    }
});
