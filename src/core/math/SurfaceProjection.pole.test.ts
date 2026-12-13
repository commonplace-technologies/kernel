/**
 * How far a surface turns is read along its sides, the angles between
 * successive chords summed ({@link turnGrid}). A ball's patch has a side
 * at its pole that is one point: its samples differ only by rounding, and
 * those chords' directions are noise, read as hundreds of radians of turn.
 * Each such patch kept a 1,025-row lookup grid, one per evaluator, and the
 * golf ball's 62 exact ball cuts (brep-bench `boolean/golf-ball`) peaked
 * near 5 GB. Chords no longer than the coordinates' resolution are not read.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { SurfaceEval } from './CurveSurfaceSolve';
import { turnGrid } from './SurfaceProjection';

/** A quarter of a ball of radius 10, `v` from its pole to its equator; the pole's samples carry rounding noise. */
function ballQuarter(noise: number): SurfaceEval {
    const point = (u: number, v: number): Vector3 => {
        const th = (Math.PI / 2) * u, ph = (Math.PI / 2) * v;
        const p = new Vector3(10 * Math.sin(ph) * Math.cos(th), 10 * Math.sin(ph) * Math.sin(th), 10 * Math.cos(ph));
        if (v === 0) p.add(new Vector3(Math.sin(1e3 * u), Math.cos(7e3 * u), Math.sin(3e3 * u)).multiplyScalar(noise));
        return p;
    };
    return {
        u0: 0, u1: 1, v0: 0, v1: 1, closedU: false, scale: 10 * Math.SQRT2 * 1.4,
        point,
        partials: () => ({ su: new Vector3(), sv: new Vector3() }),
        nodes: () => [],
    };
}

describe('the turn of a ball patch with its pole on a side', () => {
    it('is the patch\'s own, not the pole\'s rounding', () => {
        // The true turn is a quarter turn each way: the coarse grid follows it.
        expect(turnGrid(ballQuarter(0))).toBeNull();
        expect(turnGrid(ballQuarter(2e-15))).toBeNull();
    });
});
