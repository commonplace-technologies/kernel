import { transformEntities } from '@commonplace-technologies/kernel';
import { Matrix4 } from '@commonplace-technologies/kernel/math';
import { box, faceAt } from '../../kit';
import { ok } from '../../refuse';

/** A 20 × 12 × 10 box, its four sides drafted 5° about z = 5: the top drawn in and the floor let out by 5·tan 5° a side. */
export default async function build() {
    const m = await box([0, 0, 0], [20, 12, 10]);
    const d = 5 * Math.tan((5 * Math.PI) / 180);
    const scaleAbout = (z: number, s: number) => new Matrix4().makeTranslation(10, 6, z)
        .multiply(new Matrix4().makeScale((20 + 2 * s) / 20, (12 + 2 * s) / 12, 1))
        .multiply(new Matrix4().makeTranslation(-10, -6, -z));
    ok('draft the top', await transformEntities(m.ctx, { entityIds: [faceAt(m, [10, 6, 10])], matrix: scaleAbout(10, -d) }));
    ok('draft the floor', await transformEntities(m.ctx, { entityIds: [faceAt(m, [10, 6, 0])], matrix: scaleAbout(0, d) }));
    return m.mesh;
}
