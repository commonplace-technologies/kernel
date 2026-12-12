import { box, combine, cylinder, pushFaces } from '../../kit';

/** A 40 × 30 × 8 plate with two holes of radius 3 at (15, 15) and (25, 15); both walls offset 3 into the plate, until the holes merge. */
export default async function build() {
    const plate = await box([0, 0, 0], [40, 30, 8]);
    await combine(plate, 'subtract', await cylinder([15, 15, -1], [15, 15, 9], 3));
    await combine(plate, 'subtract', await cylinder([25, 15, -1], [25, 15, 9], 3));
    // Push takes one face at a time: widen the first hole, then the second, which runs into it.
    await pushFaces(plate, [[15, 15, 4]], -3);
    return (await pushFaces(plate, [[25, 15, 4]], -3)).mesh;
}
