/**
 * The writer's reading of which way a face's outer loop turns in `(u, v)`:
 * openNURBS wants it counterclockwise, and the writer turns the loop over
 * (and the face with it) when the kernel's walk runs the other way.
 */
import { describe, expect, it } from 'vitest';
import type { Nurbs } from '@commonplace-technologies/kernel/internal';
import { Vector3 } from '../../kernel/src/core/math/linear';
import { signedArea } from './threeDmWrite';

/** A straight trim from `a` to `b` in `(u, v)`. */
function line(a: readonly [number, number], b: readonly [number, number]): { curve: Nurbs } {
    return { curve: { degree: 1, knots: [0, 0, 1, 1], controls: [new Vector3(a[0], a[1], 0), new Vector3(b[0], b[1], 0)], weights: null } };
}

describe('signedArea', () => {
    it('counts the run across a pole, where no trim is written, in the way a loop turns', () => {
        // A surface over [21.8, 43.6] × [16.2, 28] whose side v = 28 is one point: its loop has no trim there.
        // Away from the origin, the three trims alone sum to a negative area for a loop that turns counterclockwise.
        const [u0, u1, v0, v1] = [21.8, 43.6, 16.2, 28];
        const loop = [line([u0, v0], [u1, v0]), line([u1, v0], [u1, v1]), line([u0, v1], [u0, v0])];
        expect(signedArea(loop)).toBeCloseTo(2 * (u1 - u0) * (v1 - v0), 9);
        expect(signedArea([...loop].reverse().map((t) => line(
            [t.curve.controls[1].x, t.curve.controls[1].y], [t.curve.controls[0].x, t.curve.controls[0].y],
        )))).toBeCloseTo(-2 * (u1 - u0) * (v1 - v0), 9);
    });
});
