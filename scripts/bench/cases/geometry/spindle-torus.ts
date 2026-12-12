import { draw } from '@commonplace-technologies/kernel';
import { model, turnPlusXHalf } from '../../kit';
import { ok } from '../../refuse';

/**
 * Middle circle 3, tube 5, counted once: the tube's disk in the xz plane,
 * split by the z axis, and its part with x ≥ 0 turned about z.
 */
export default async function build() {
    const m = model();
    ok('circle', await draw.circle(m.ctx, { center: [3, 0, 0], radius: 5, normal: [0, 1, 0] }));
    ok('the axis across it', await draw.line(m.ctx, { points: [[0, 0, -4], [0, 0, 4]] }));
    return (await turnPlusXHalf(m)).mesh;
}
