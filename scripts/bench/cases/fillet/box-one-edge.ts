import { box, filletEdges } from '../../kit';

/** The cube [0, 10]³ with its edge x = 10, y = 10 rounded to radius 2. */
export default async function build() {
    return (await filletEdges(await box([0, 0, 0], [10, 10, 10]), [[[10, 10, 0], [10, 10, 10]]], 2)).mesh;
}
