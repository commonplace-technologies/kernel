import { draw } from '@commonplace-technologies/kernel';
import { model } from '../../kit';
import { ok } from '../../refuse';

/** Radius 5, from z = 0 to 10: a whole disc raised 10. */
export default async function build() {
    const { mesh, ctx } = model();
    ok('cuboid', await draw.cuboid(ctx, { base: { kind: 'sector', center: [0, 0, 0], rim: [5, 0, 0], normal: [0, 0, 1], sweepDegrees: 360 }, height: 10 }));
    return mesh;
}
