import { draw } from '@commonplace-technologies/kernel';
import { model, turnPlusXHalf } from '../../kit';
import { ok } from '../../refuse';

/** The stepped section (radius 20 to z = 60, radius 12 to z = 160, the inside corner rounded to 4) turned about z. */
export default async function build() {
    const m = model();
    const r = 4 - 2 * Math.SQRT2;
    ok('outline', await draw.line(m.ctx, { points: [[12, 0, 64], [12, 0, 160], [0, 0, 160], [0, 0, 0], [20, 0, 0], [20, 0, 60], [16, 0, 60]] }));
    ok('round', await draw.arc(m.ctx, { start: [16, 0, 60], through: [12 + r, 0, 60 + r], end: [12, 0, 64] }));
    return (await turnPlusXHalf(m)).mesh;
}
