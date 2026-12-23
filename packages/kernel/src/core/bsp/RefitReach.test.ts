import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { beyondRefit } from './RefitReach';
import { cuboidAround } from './TessellationGateway.hostPatch.testutil';
import { bumpedCylinder } from './BumpWallSolids.testutil';

describe('RefitReach', () => {
    it('a solid of flat faces is within the re-fit\'s reach', () => {
        expect(beyondRefit(cuboidAround(new Vector3(0, 0, 0), 1))).toBe(false);
    });
    it('a solid with a patch wall is past it', () => {
        const c = bumpedCylinder(1, 1);
        expect(beyondRefit(c.mesh)).toBe(true);
    });
});
