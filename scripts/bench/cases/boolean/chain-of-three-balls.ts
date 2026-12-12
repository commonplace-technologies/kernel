import { ball, combine } from '../../kit';

/** Balls of radius 5, 4 and 3 about the origin, (7, 0, 0) and (10, 4, 0), united one after another. */
export default async function build() {
    const a = await combine(await ball([0, 0, 0], 5), 'unite', await ball([7, 0, 0], 4));
    return (await combine(a, 'unite', await ball([10, 4, 0], 3))).mesh;
}
