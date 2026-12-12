import { box, filletEdges, type P3 } from '../../kit';

/** The plate to (40, 30, 6) with all twelve edges rounded to radius 3, half its thickness. */
export default async function build() {
    const m = await box([0, 0, 0], [40, 30, 6]);
    const e: [P3, P3][] = [];
    for (const z of [0, 6]) e.push([[0, 0, z], [40, 0, z]], [[0, 30, z], [40, 30, z]], [[0, 0, z], [0, 30, z]], [[40, 0, z], [40, 30, z]]);
    for (const x of [0, 40]) for (const y of [0, 30]) e.push([[x, y, 0], [x, y, 6]]);
    return (await filletEdges(m, e, 3)).mesh;
}
