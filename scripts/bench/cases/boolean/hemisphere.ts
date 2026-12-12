import { ball, box, combine } from '../../kit';

/** A ball of radius 5 with everything below the xy plane cut away. */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 5), 'subtract', await box([-10, -10, -10], [10, 10, 0]))).mesh;
}
