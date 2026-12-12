import { draw } from '@commonplace-technologies/kernel';
import { model } from '../../kit';
import { ok } from '../../refuse';

/** A 10 × 20 × 30 block from the origin: a rectangle raised 30. */
export default async function build() {
    const { mesh, ctx } = model();
    ok('cuboid', await draw.cuboid(ctx, { base: { shape: 'rectangle', corners: [[0, 0, 0], [10, 0, 0], [10, 20, 0], [0, 20, 0]] }, height: 30 }));
    return mesh;
}
