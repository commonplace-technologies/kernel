/**
 * An oblique cone frustum standing on a plane that a cylinder lying along
 * y touches from above, the cylinder cut off at y = 1 and y = 1.5 (fuzz
 * hunt d51db0e2ea,
 * https://github.com/commonplace-technologies/kernel/issues/631). The two meet in a lens 4e-5 thick
 * at most, and the cone's wall crosses each end cap's rim at about 9
 * degrees. Three crossings were each read a different way, and the exact
 * Boolean refused:
 * - the wall × cylinder curve was clipped where the loose containment test
 *   stops, up to a band past the rim, which at that angle is 2.9e-5 along
 *   it; the end now lies on the exact crossing with the rim (`onCut`);
 * - the wall's section by each end cap dips inside the cap's rim for a
 *   ninth of the first sample step only, next to the end of the span, and
 *   the sampled sign search stepped over it (`grazes`, ends of the span);
 * - the cut beside the frustum's base rim, within the band of it, was a
 *   seam of the cylinder that no edge of the frustum ended under: the rim
 *   is split there (`splitAlongSeams` on lonely seams).
 * The volume is 9.2325e-4 by a 200 × 800 × 400 sample count of the two
 * solids' implicit forms.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

const fixture = JSON.parse(readFileSync(new URL('./ExactBoolean.grazingCap.fixture.json', import.meta.url), 'utf-8'));

describe('a cone frustum grazing a cylinder end cap rim', () => {
    it('is intersected exactly', () => {
        const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
        meshFromJSON(a, fixture.a);
        meshFromJSON(b, fixture.b);
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, fixture.op));
        expect(r.kind === 'exact' ? 'exact' : `${r.stage} ${r.reason}`).toBe('exact');
        if (r.kind === 'exact') expect(r.volume).toBeCloseTo(9.232e-4, 6);
    }, 120_000);
});
