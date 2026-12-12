import { box, filletEdges, type P3 } from '../../kit';

/** The cube of side 10 with all twelve edges rounded to radius 1. */
export default async function build() {
    const m = await box([0, 0, 0], [10, 10, 10]);
    const e: [P3, P3][] = [];
    for (const a of [0, 10]) for (const b of [0, 10]) {
        e.push([[0, a, b], [10, a, b]], [[a, 0, b], [a, 10, b]], [[a, b, 0], [a, b, 10]]);
    }
    return (await filletEdges(m, e, 1)).mesh;
}
