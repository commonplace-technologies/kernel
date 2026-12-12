import { combine, cylinder } from '../../kit';

/** The common part of two cylinders of radius 5, length 30, along x and along y. */
export default async function build() {
    return (await combine(await cylinder([-15, 0, 0], [15, 0, 0], 5), 'intersect', await cylinder([0, -15, 0], [0, 15, 0], 5))).mesh;
}
