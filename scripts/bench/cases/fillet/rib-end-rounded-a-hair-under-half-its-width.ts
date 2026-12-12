import { box, filletEdges } from '../../kit';

/** The rib to (4, 8, 5) with both upright edges of its end y = 8 rounded to radius 1.99999995. */
export default async function build() {
    return (await filletEdges(await box([0, 0, 0], [4, 8, 5]), [[[0, 8, 0], [0, 8, 5]], [[4, 8, 0], [4, 8, 5]]], 1.99999995)).mesh;
}
