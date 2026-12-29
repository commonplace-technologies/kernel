/**
 * The least turn between two directions, near a half turn: it must land
 * on `to`, in the conic's plane (fuzz hunt bucket 34fae581e3, whose arcs
 * re-fitted by the curve reconciler ended off their vertices by the angle
 * the turn fell short).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { leastTurn } from './ConicCarry';

const Y = new Vector3(0, 1, 0);

function landsOn(from: Vector3, to: Vector3): number {
    return from.clone().normalize().applyQuaternion(leastTurn(from, to, Y)).distanceTo(to.clone().normalize());
}

describe('leastTurn near a half turn', () => {
    it('takes the small turn left after the half turn, however small', () => {
        // 3.5e-8 rad short of a half turn: 1 + a·b is under 4 ulps.
        expect(landsOn(new Vector3(-1e-8, 0, 0.4), new Vector3(-1e-8, 0, -1))).toBeLessThan(1e-15);
        expect(landsOn(new Vector3(-1.6e-7, 0, 1), new Vector3(0, 0, -1))).toBeLessThan(1e-15);
    });

    it('turns exactly opposite directions half way about the normal', () => {
        const q = leastTurn(new Vector3(0, 0, 1), new Vector3(0, 0, -1), Y);
        expect(new Vector3(1, 0, 0).applyQuaternion(q).distanceTo(new Vector3(-1, 0, 0))).toBeLessThan(1e-15);
    });
});
