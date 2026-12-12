import { draw } from '@commonplace-technologies/kernel';
import { model, turnPlusXHalf } from '../../kit';
import { ok } from '../../refuse';

/**
 * The parabola x² = 8z from its vertex to x = 8, closed by the top and the
 * axis, turned about z. The parabola is exact as a cubic Bézier: the
 * quadratic with control points (0, 0), (4, 0), (8, 8), raised to degree 3.
 */
export default async function build() {
    const m = model();
    ok('top and axis', await draw.line(m.ctx, { points: [[8, 0, 8], [0, 0, 8], [0, 0, 0]] }));
    ok('parabola', await draw.curve(m.ctx, { controls: [[0, 0, 0], [8 / 3, 0, 0], [16 / 3, 0, 8 / 3], [8, 0, 8]] }));
    return (await turnPlusXHalf(m)).mesh;
}
