/**
 * The curve where two surfaces meet, where it winds round many times (ABC
 * 0007 00076995: a push's cap along 57 turns of a screw thread).
 *
 * The chart halved a span only where the three points solved on it were off
 * the curve. On a span of more than one turn the plane square to its chord
 * meets the curve several times: those points were on it, and the edge cut
 * across the turns between them.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadKernel } from '../kernelLoad';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { gridSurfaceEval } from '../math/GridSurface';
import { flatRailPair } from '../math/PlaneRailSection';
import { patchIntersectionAlong } from './Imprint';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { turnsPastHalfCircle } from './SurfaceIntersectionAlong';

beforeAll(async () => { await loadKernel(); }, 60_000);

const PER_TURN = 8;

/** A wall standing on a spiral of `turns` turns in z = 0, its radius growing from 1 by 0.1 a turn. */
function spiralWall(turns: number): NurbsSurfaceBicubic {
    const uCount = turns * PER_TURN + 1, zs = [-1, -1 / 3, 1 / 3, 1];
    const controls = Array.from({ length: uCount }, (_, i) => {
        const a = (2 * Math.PI * i) / PER_TURN, r = 1 + (0.1 * i) / PER_TURN;
        return zs.map((z) => new Vector3(r * Math.cos(a), r * Math.sin(a), z));
    }).flat();
    const spans = uCount - 3, knotsU = [0, 0, 0, ...Array.from({ length: spans + 1 }, (_, i) => i / spans), 1, 1, 1];
    return { degreeU: 3, degreeV: 3, uCount, vCount: 4, controls, weights: controls.map(() => 1), knotsU, knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

describe('Where two surfaces meet along a curve of many turns', () => {
    it.each([3, 20, 60])('the edge follows every one of %d turns', (turns) => {
        const surface = spiralWall(turns), R = 2 + 0.1 * turns;
        const flat = flatRailPair(new Vector3(0, 0, 1), [new Vector3(-R, -R, 0), new Vector3(R, R, 0)], null);
        const grid = { kind: 'nurbs-surface-bicubic' as const, surface }, wall = gridSurfaceEval(grid);
        const at = (s: number) => wall.point(s, 0.5);
        const curve = patchIntersectionAlong(at, { grid }, { rails: flat });
        if (!curve) throw new Error('no edge');
        const length = (pts: readonly Vector3[]) => pts.slice(1).reduce((sum, p, i) => sum + p.distanceTo(pts[i]), 0);
        const ts = Array.from({ length: 64 * turns + 1 }, (_, i) => i / (64 * turns));
        expect(length(patchIntersectionImplOrNull()!.pointsAt(curve, ts)) / length(ts.map(at))).toBeCloseTo(1, 2);
    });

    it('a march that jumps ahead and back again for a moment is jitter, not turns (ABC 00066187)', () => {
        const surface = spiralWall(3), grid = { kind: 'nurbs-surface-bicubic' as const, surface }, wall = gridSurfaceEval(grid);
        const flat = flatRailPair(new Vector3(0, 0, 1), [new Vector3(-3, -3, 0), new Vector3(3, 3, 0)], null);
        // A hundredth of the curve, read for a tenth of one of the chart's spans.
        const at = (s: number) => wall.point(0.1 * (s > 0.5 && s < 0.504 ? s + 0.06 : s), 0.5);
        expect(patchIntersectionAlong(at, { grid }, { rails: flat })).not.toBeNull();
    });
});

describe('turnsPastHalfCircle', () => {
    const arc = (sweep: number) => Array.from({ length: 17 }, (_, i) => new Vector3(Math.cos((sweep * i) / 16), Math.sin((sweep * i) / 16), 0));
    it.each([[0.5, false], [0.95, false], [1.1, true], [2, true], [5, true]])('an arc of %f half turns: %s', (halves, past) => {
        expect(turnsPastHalfCircle(arc(halves * Math.PI))).toBe(past);
    });
});
