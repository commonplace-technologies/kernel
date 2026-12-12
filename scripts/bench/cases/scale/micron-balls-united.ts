import { ball, combine } from '../../kit';

/** A ball of radius 0.005 at the origin united with a ball of radius 0.004 at (0.002, 0.003, 0.006). */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 0.005), 'unite', await ball([0.002, 0.003, 0.006], 0.004))).mesh;
}
