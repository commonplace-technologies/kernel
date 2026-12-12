import { draw } from '@commonplace-technologies/kernel';
import { model, turnPlusXHalf } from '../../kit';
import { ok } from '../../refuse';

/** The ellipse x²/36 + z²/9 ≤ 1 of the xz plane, split along the z axis, its half with x ≥ 0 turned about z. */
export default async function build() {
    const m = model();
    ok('ellipse', await draw.ellipse(m.ctx, { center: [0, 0, 0], axis: [6, 0, 0], secondRadius: 3, normal: [0, 1, 0] }));
    ok('the axis across it', await draw.line(m.ctx, { points: [[0, 0, -3], [0, 0, 3]] }));
    return (await turnPlusXHalf(m)).mesh;
}
