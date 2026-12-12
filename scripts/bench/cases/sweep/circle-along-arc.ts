import { draw } from '@commonplace-technologies/kernel';
import { circleFace, sweepAlong } from '../../kit';
import { ok } from '../../refuse';

/** A circle of radius 2 swept along a quarter of the circle of radius 10 about z, square to it, ends flat. */
export default async function build() {
    return (await sweepAlong(
        circleFace([10, 0, 0], 2, [0, 1, 0]),
        async (m) => ok('arc', await draw.arcCenterRadius(m.ctx, { center: [0, 0, 0], start: [10, 0, 0], sweep: Math.PI / 2, normal: [0, 0, 1] })),
    )).mesh;
}
