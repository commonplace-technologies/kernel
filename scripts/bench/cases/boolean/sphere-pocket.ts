import { ball, box, combine } from '../../kit';

/** A block from (-10, -10, -10) to (10, 10, 0) less a ball of radius 5 about the origin. */
export default async function build() {
    return (await combine(await box([-10, -10, -10], [10, 10, 0]), 'subtract', await ball([0, 0, 0], 5))).mesh;
}
