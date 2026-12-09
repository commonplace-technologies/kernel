import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { isoLinePiece } from './IsoEdgeTighten';
import { gridPoint, type GridSurfaceValue } from '../math/GridSurface';
import { pointOnRationalBezier } from '../math/RationalBezierMath';

// ABC 00069438's rim patch: a rational quarter-circle pair (two Bézier
// pieces in `u`, a break at 1) extruded along x (one cubic piece in `v`).
const W = Math.SQRT1_2 + 0.1;
const ARC: Array<[number, number, number]> = [[0, -1, 1], [0.6, -1, W], [1, -0.6, W], [1, 0, 1], [1, 0.6, W], [0.6, 1, W], [0, 1, 1]];
const patch: GridSurfaceValue = {
    kind: 'nurbs-surface-bicubic',
    surface: {
        degreeU: 3, degreeV: 3, countU: 7, countV: 4,
        knotsU: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
        controls: ARC.flatMap(([y, z]) => [-3, -1, 1, 3].map((x) => new Vector3(x, y, z))),
        weights: ARC.flatMap(([, , w]) => [w, w, w, w]),
    },
} as GridSurfaceValue;

describe('isoLinePiece (ADR-126 D5, iso case)', () => {
    it('cuts a v-line run along one u piece, ends on the patch', () => {
        const curve = isoLinePiece(patch, 'v', 1, 0.2, 0.9)!;
        expect(curve.controls[0].distanceTo(gridPoint(patch, 0.2, 1))).toBeLessThan(1e-12);
        expect(curve.controls[3].distanceTo(gridPoint(patch, 0.9, 1))).toBeLessThan(1e-12);
    });

    it('cuts a u-line, in either direction, up to a break', () => {
        const fwd = isoLinePiece(patch, 'u', 1, 0.25, 0.75)!;
        const back = isoLinePiece(patch, 'u', 1, 0.75, 0.25)!;
        expect(fwd.controls[0].distanceTo(back.controls[3])).toBeLessThan(1e-12);
        expect(fwd.controls[3].distanceTo(gridPoint(patch, 1, 0.75))).toBeLessThan(1e-12);
        expect(isoLinePiece(patch, 'v', 0.5, 1.2, 2)).not.toBeNull();
        expect(isoLinePiece(patch, 'v', 0.5, 0.5, 1)).not.toBeNull();
    });

    it('lies on the patch at every point', () => {
        // Points of the cut, each matched to the line within 1e-12 of its own scale.
        for (const [dir, c, t0, t1] of [['v', 0.3, 0.1, 0.8], ['v', 1, 1.1, 1.9], ['u', 1.5, 0.9, 0.1]] as const) {
            const curve = isoLinePiece(patch, dir, c, t0, t1)!;
            for (let i = 0; i <= 8; i++) {
                const p = pointOnRationalBezier(curve, i / 8);
                // Bisect the line's parameter for the nearest point.
                let lo = Math.min(t0, t1), hi = Math.max(t0, t1);
                const at = (s: number) => (dir === 'u' ? gridPoint(patch, c, s) : gridPoint(patch, s, c));
                for (let k = 0; k < 200; k++) {
                    const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
                    if (at(a).distanceTo(p) < at(b).distanceTo(p)) hi = b; else lo = a;
                }
                expect(at((lo + hi) / 2).distanceTo(p)).toBeLessThan(1e-12);
            }
        }
    });

    it('refuses a run across a break between pieces', () => {
        expect(isoLinePiece(patch, 'v', 0.5, 0.5, 1.5)).toBeNull();
    });
});
