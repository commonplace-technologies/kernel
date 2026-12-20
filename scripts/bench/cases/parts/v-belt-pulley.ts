import { combine, cylinder, revolved } from '../../kit';
import { meshVerbContext } from '../../../../packages/kernel/src/core/kernelApi';

/** A hub (radius 12, z ±14), a rim (radius 28, z ±9), a bore of radius 6, and a V groove: the triangle (22, 0), (29, -5), (29, 5) turned and taken away. */
export default async function build() {
    const pulley = await combine(await cylinder([0, 0, -14], [0, 0, 14], 12), 'unite', await cylinder([0, 0, -9], [0, 0, 9], 28));
    await combine(pulley, 'subtract', await cylinder([0, 0, -15], [0, 0, 15], 6));
    const groove = await revolved([[22, 0, 0], [29, 0, -5], [29, 0, 5]], [0, 0, 0], [0, 0, 1], 360);
    return (await combine(pulley, 'subtract', { mesh: groove, ctx: meshVerbContext(groove) })).mesh;
}
