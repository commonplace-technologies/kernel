import { draw } from '@commonplace-technologies/kernel';
import { circleFace, sweepAlong } from '../../kit';
import { ok } from '../../refuse';

/** A disk of radius 2 along three edges of a 30 cube, (0,0,0) → (30,0,0) → (30,30,0) → (30,30,30), mitered at both corners. */
export default async function build() {
    return (await sweepAlong(
        circleFace([0, 0, 0], 2, [1, 0, 0]),
        async (m) => ok('path', await draw.line(m.ctx, { points: [[0, 0, 0], [30, 0, 0], [30, 30, 0], [30, 30, 30]] })),
    )).mesh;
}
