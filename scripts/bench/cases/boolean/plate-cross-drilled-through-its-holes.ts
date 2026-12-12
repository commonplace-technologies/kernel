import { box, combine, cylinder } from '../../kit';

/** A 14 × 8 × 4 plate drilled down by two holes of radius 1.25, then bored along x by radius 1.4 at y = 4.5, z = 2. */
export default async function build() {
    const plate = await box([0, 0, 0], [14, 8, 4]);
    await combine(plate, 'subtract', await cylinder([3.5, 4, -1], [3.5, 4, 5], 1.25));
    await combine(plate, 'subtract', await cylinder([10.5, 4, -1], [10.5, 4, 5], 1.25));
    return (await combine(plate, 'subtract', await cylinder([-1, 4.5, 2], [15, 4.5, 2], 1.4))).mesh;
}
