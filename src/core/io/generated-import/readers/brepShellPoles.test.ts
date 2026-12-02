/**
 * A pole is a side of a surface that is one point, not a side shorter
 * than the file's tolerance: NIST CTC 02 states 0.12 mm, and a small
 * fillet's end is no pole (its faces then would not assemble).
 */
import { describe, expect, it } from 'vitest';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { poleToV } from './brepShellPoles';

/** A bilinear patch from (0, 0, 0)–(0, w, 0) at u = 0 to (10, 0, 1)–(10, 10, 1) at u = 1. */
const patch = (w: number): ImportNurbsSurface => ({
    degreeU: 1, degreeV: 1, countU: 2, countV: 2, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
    controls: [[0, 0, 0], [0, w, 0], [10, 0, 1], [10, 10, 1]] as Vec3[], weights: [1, 1, 1, 1],
});

describe('poleToV', () => {
    it('turns a piece whose u-side is one point, so the pole is a v-side row', () => {
        const t = poleToV(patch(0), 1e-3);
        expect(t).not.toBe(patch(0));
        expect(t.controls[0]).toEqual(t.controls[t.countV]);
    });

    it('leaves a piece whose u-side is short but not a point, though within a loose tolerance', () => {
        const s = patch(1e-4);
        expect(poleToV(s, 0.12)).toBe(s);
    });
});
