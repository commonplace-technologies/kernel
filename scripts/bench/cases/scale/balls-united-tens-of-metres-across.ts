import { ball, combine } from '../../kit';

/** A ball of radius 50000 at the origin united with a ball of radius 40000 at (20000, 30000, 60000). */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 50000), 'unite', await ball([20000, 30000, 60000], 40000))).mesh;
}
