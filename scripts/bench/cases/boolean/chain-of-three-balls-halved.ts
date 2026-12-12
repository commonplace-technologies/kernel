import { ball, box, combine } from '../../kit';

/** The chain of three balls, cut by z = 0, keeping z ≥ 0: its common part with a block above the plane. */
export default async function build() {
    const a = await combine(await ball([0, 0, 0], 5), 'unite', await ball([7, 0, 0], 4));
    const chain = await combine(a, 'unite', await ball([10, 4, 0], 3));
    return (await combine(chain, 'intersect', await box([-10, -10, 0], [20, 20, 10]))).mesh;
}
