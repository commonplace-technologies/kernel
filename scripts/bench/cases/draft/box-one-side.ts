import { transformEntities } from '@commonplace-technologies/kernel';
import { Matrix4 } from '@commonplace-technologies/kernel/math';
import { box } from '../../kit';
import { ok } from '../../refuse';

/** A 20 × 12 × 10 box; its side x = 20 drafted 10° about its bottom edge: the top edge moved in by 10·tan 10°. */
export default async function build() {
    const m = await box([0, 0, 0], [20, 12, 10]);
    const edge = [...m.mesh.halfEdges.values()].find((h) => {
        const a = h.vertex.position, b = h.twin!.vertex.position;
        return Math.abs(a.x - 20) < 1e-9 && Math.abs(b.x - 20) < 1e-9 && Math.abs(a.z - 10) < 1e-9 && Math.abs(b.z - 10) < 1e-9;
    })!;
    ok('draft', await transformEntities(m.ctx, { entityIds: [edge.id], matrix: new Matrix4().makeTranslation(-10 * Math.tan((10 * Math.PI) / 180), 0, 0) }));
    return m.mesh;
}
