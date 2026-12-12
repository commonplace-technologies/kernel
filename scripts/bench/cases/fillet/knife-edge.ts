import { filletEdges, prism } from '../../kit';

const t = 10 * Math.tan((5 * Math.PI) / 180);

/** The 5° wedge 6 high on (0, 0), (10, 0), (10, 10 tan 5°), its knife edge on the z axis rounded to radius 0.1. */
export default async function build() {
    return (await filletEdges(await prism([[0, 0, 0], [10, 0, 0], [10, t, 0]], 6), [[[0, 0, 0], [0, 0, 6]]], 0.1)).mesh;
}
