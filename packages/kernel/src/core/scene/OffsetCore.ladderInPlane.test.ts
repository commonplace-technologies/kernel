/**
 * Plan 041 P3 (class 7 D4): the Offset tool's in-plane test on a ladder
 * edge is a sine, so it follows the user's angular setting
 * (`toleranceContext.angular`, default 1e-4 rad) instead of a constant.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { DEFAULT_TOLERANCES, toleranceContext } from '../ToleranceContext';
import { ladderOffsetInPlane, type LadderEdgePlan } from './OffsetCore';

describe('ladder in-plane test follows toleranceContext.angular', () => {
    afterEach(() => {
        toleranceContext.update({ angularTolerance: DEFAULT_TOLERANCES.angularTolerance });
    });

    it('a tilt of 5e-4 is off the plane at the default, and in it once the setting is 1e-3', () => {
        const plan: LadderEdgePlan = { hostNormal: new Vector3(0, 0, 1), arcPlan: null };
        // A unit drag tilted out of the host plane by a sine of 5e-4.
        const offset = new Vector3(1, 0, 5e-4);
        expect(toleranceContext.angular).toBe(1e-4);
        expect(ladderOffsetInPlane(plan, offset)).toBe(false);

        toleranceContext.update({ angularTolerance: 1e-3 });
        expect(ladderOffsetInPlane(plan, offset)).toBe(true);

        // And a tighter setting refuses a tilt the default accepts.
        toleranceContext.update({ angularTolerance: DEFAULT_TOLERANCES.angularTolerance });
        expect(ladderOffsetInPlane(plan, new Vector3(1, 0, 5e-5))).toBe(true);
        toleranceContext.update({ angularTolerance: 1e-5 });
        expect(ladderOffsetInPlane(plan, new Vector3(1, 0, 5e-5))).toBe(false);
    });
});
