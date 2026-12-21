import { transformEntities } from '@commonplace-technologies/kernel';
import { Matrix4 } from '@commonplace-technologies/kernel/math';
import { box, faceAt } from '../../kit';
import { ok } from '../../refuse';

/** A 20 × 12 × 10 box, its four sides drafted 5° outward (a negative draft) about the floor: the top scaled about its center so each side moves in by 10·tan 5°. */
export default async function build() {
    const m = await box([0, 0, 0], [20, 12, 10]);
    const d = 10 * Math.tan((5 * Math.PI) / 180);
    const about = new Matrix4().makeTranslation(10, 6, 10).multiply(new Matrix4().makeScale((20 + 2 * d) / 20, (12 + 2 * d) / 12, 1)).multiply(new Matrix4().makeTranslation(-10, -6, -10));
    ok('draft', await transformEntities(m.ctx, { entityIds: [faceAt(m, [10, 6, 10])], matrix: about }));
    return m.mesh;
}
