/**
 * A line that crosses a long narrow curved wall twice, close together: the
 * two crossings are two at any length of the wall (ABC 00066093, a frame's
 * bar edge pushed 323 mm past the upright beside it).
 */
import { describe, expect, it } from 'vitest';
import { bernsteinCurve, genericCurveSurface, railPairSurface } from './CurveSurfaceSolve';
import { TOLERANCES } from './KernelTolerances';
import { Vector3 } from './linear';

/** A quarter of a circle of radius 2 in the plane z = 0, from (2, 0) to (0, 2), as an exact rational cubic. */
const w = (1 + Math.SQRT2) / 3, k = 2 * (1 - 1 / (1 + Math.SQRT2));
const quarter = (to: Vector3) => ({
    type: 'rational-bezier-cubic' as const,
    controls: [new Vector3(2, 0, 0), new Vector3(2, k, 0), new Vector3(k, 2, 0), new Vector3(0, 2, 0)].map((p) => p.add(to)) as [Vector3, Vector3, Vector3, Vector3],
    weights: [1, w, w, 1] as [number, number, number, number],
});

describe('a line across a long narrow round wall', () => {
    it.each([10, 30, 100, 300, 1000])('crosses it twice, %s long', (long) => {
        // The wall runs along z, leaning; the line cuts a corner off its section.
        const lean = 0.15, wall = railPairSurface({ railA: quarter(new Vector3()), railB: quarter(new Vector3(0, -lean * long, long)) } as never, false);
        const from = new Vector3(2.5, 0.2 - lean, 1), to = new Vector3(0.2, 2.5 - 4 * lean, 4);
        const dir = to.clone().sub(from).normalize();
        const line = bernsteinCurve([from, from.clone().addScaledVector(dir, long)]);
        const r = genericCurveSurface(line, wall, TOLERANCES.railSurfaceIncidenceRel * long);
        expect(r.certified).toBe(true);
        expect(r.points.map((p) => p.tangent)).toEqual([false, false]);
        for (const { point: p } of r.points) expect(Math.hypot(p.x, p.y + lean * p.z)).toBeCloseTo(2, 6);
    });
});
