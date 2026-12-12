import { combine, cylinder } from '../../kit';

/** Cylinders of radius 0.003 and length 0.02 along x and y through the origin: their common solid. */
export default async function build() {
    return (await combine(await cylinder([-0.01, 0, 0], [0.01, 0, 0], 0.003), 'intersect', await cylinder([0, -0.01, 0], [0, 0.01, 0], 0.003))).mesh;
}
