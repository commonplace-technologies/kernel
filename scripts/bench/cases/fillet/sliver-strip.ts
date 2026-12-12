import { box, filletEdges } from '../../kit';

/** The plate to (20, 10, 2) with both long edges of its face y = 10 rounded to radius 0.9999. */
export default async function build() {
    return (await filletEdges(await box([0, 0, 0], [20, 10, 2]), [[[0, 10, 0], [20, 10, 0]], [[0, 10, 2], [20, 10, 2]]], 0.9999)).mesh;
}
