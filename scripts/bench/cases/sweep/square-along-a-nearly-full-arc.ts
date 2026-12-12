import { draw } from '@commonplace-technologies/kernel';
import { polygon, sweepAlong } from '../../kit';
import { ok } from '../../refuse';

/** A square of side 2 from (9, 0, -1) to (11, 0, 1) swept along 350° of the circle of radius 10 about z. */
export default async function build() {
    return (await sweepAlong(
        polygon([[9, 0, -1], [11, 0, -1], [11, 0, 1], [9, 0, 1]]),
        async (m) => ok('arc', await draw.arcCenterRadius(m.ctx, { center: [0, 0, 0], start: [10, 0, 0], sweep: (350 * Math.PI) / 180, normal: [0, 0, 1] })),
    )).mesh;
}
