import { combine, cylinder } from '../../kit';

/** Two cylinders of radius 5, length 30, along x and along y, united. */
export default async function build() {
    return (await combine(await cylinder([-15, 0, 0], [15, 0, 0], 5), 'unite', await cylinder([0, -15, 0], [0, 15, 0], 5))).mesh;
}
