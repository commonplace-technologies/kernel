import { draw } from '@commonplace-technologies/kernel';
import { polygon, sweepAlong } from '../../kit';
import { ok } from '../../refuse';

/** A 10 × 10 square bar along (0,0,0) → (40,0,0) → (20, 20√3, 0), mitered at the corner. */
export default async function build() {
    return (await sweepAlong(
        polygon([[0, -5, -5], [0, 5, -5], [0, 5, 5], [0, -5, 5]]),
        async (m) => ok('path', await draw.line(m.ctx, { points: [[0, 0, 0], [40, 0, 0], [20, 20 * Math.sqrt(3), 0]] })),
    )).mesh;
}
