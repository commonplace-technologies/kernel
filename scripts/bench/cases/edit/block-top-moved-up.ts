import { box, combine, cylinder, pushFaces } from '../../kit';

/** A 40 × 30 × 10 block drilled by a hole of radius 5 at (20, 15); its top pushed up 6, the sides and the hole's wall following. */
export default async function build() {
    const block = await combine(await box([0, 0, 0], [40, 30, 10]), 'subtract', await cylinder([20, 15, -1], [20, 15, 11], 5));
    // The top's area centroid: the rectangle less the hole, both centered at (20, 15).
    return (await pushFaces(block, [[20, 15, 10]], 6)).mesh;
}
