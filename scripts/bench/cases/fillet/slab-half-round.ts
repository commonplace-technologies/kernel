import { box, filletEdges } from '../../kit';

/** The block to (10, 4, 6) with both long top edges rounded to radius 2, half the top's width. */
export default async function build() {
    return (await filletEdges(await box([0, 0, 0], [10, 4, 6]), [[[0, 0, 6], [10, 0, 6]], [[0, 4, 6], [10, 4, 6]]], 2)).mesh;
}
