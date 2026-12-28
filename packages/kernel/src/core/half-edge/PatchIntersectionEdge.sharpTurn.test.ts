/**
 * The curve where two surfaces meet, where it turns back on itself within
 * one of its spans (ABC 00062647: a box's flat top cuts a strip 0.25 mm wide
 * at a shallow angle).
 *
 * A span is solved in the plane square to its chord. Beside a sharp turn
 * that plane meets the curve on both sides of the turn, and the solve
 * landed on the wrong one: the edge doubled back across itself, and the cut
 * was refused.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadKernel } from '../kernelLoad';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { flatRailPair } from '../math/PlaneRailSection';
import { patchIntersectionAlong } from './Imprint';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';

beforeAll(async () => { await loadKernel(); }, 60_000);

/** z = (y / width)² - x over `[-1, 9] × [-width·3, width·3]`: cut at a height, a parabola that turns within a few `width²`. */
function valley(width: number): NurbsSurfaceBicubic {
    const xs = [-1, 7 / 3, 17 / 3, 9], ys = [-3, -1, 1, 3], squares = [9, -3, -3, 9]; // y² on [-3, 3], as a cubic's controls
    const controls = xs.flatMap((x) => ys.map((y, j) => new Vector3(x, y * width, squares[j] - x)));
    const knots = [0, 0, 0, 0, 1, 1, 1, 1];
    return { degreeU: 3, degreeV: 3, uCount: 4, vCount: 4, controls, weights: controls.map(() => 1), knotsU: knots, knotsV: knots };
}

describe('Where two surfaces meet along a curve that turns sharply', () => {
    it.each([0.3, 0.1, 0.06])('the edge follows it round the turn, never the other side (width %d)', (width) => {
        const grid = { kind: 'nurbs-surface-bicubic' as const, surface: valley(width) };
        const flat = flatRailPair(new Vector3(0, 0, 1), [new Vector3(-1, -1, 0), new Vector3(9, 1, 0)], null);
        // Along the parabola x = (y / width)², at the distance t from its turn (x² + y² = t²), which falls between two of the chart's points.
        const at = (s: number) => {
            const t = 2.6 * (2 * s - 0.9), square = width * width;
            const x = (Math.sqrt(square * square + 4 * t * t) - square) / 2;
            return new Vector3(x, Math.sign(t) * Math.sqrt(x) * width, 0);
        };
        const curve = patchIntersectionAlong(at, { grid }, { rails: flat });
        if (!curve) throw new Error('no edge');
        const steps = 2048;
        const points = patchIntersectionImplOrNull()!.pointsAt(curve, Array.from({ length: steps + 1 }, (_, i) => i / steps));
        for (const p of points) expect(Math.abs(p.x - (p.y / width) ** 2)).toBeLessThan(1e-6);
        const back = points.slice(1).filter((p, i) => p.y < points[i].y - 1e-9 * width);
        expect(back).toEqual([]);
    });
});
