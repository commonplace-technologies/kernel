import { filletEdges, polyhedron, type P3 } from '../../kit';

const B: P3[] = [[-10, -6, 0], [10, -6, 0], [10, 6, 0], [-10, 6, 0]];
const A: P3 = [0, 0, 12];

/** The pyramid on [−10, 10] × [−6, 6] with apex (0, 0, 12), all eight edges rounded to radius 3/2. */
export default async function build() {
    const m = await polyhedron([B, ...B.map((p, i) => [p, B[(i + 1) % 4], A])]);
    const edges: [P3, P3][] = B.flatMap((p, i) => [[p, B[(i + 1) % 4]], [p, A]] as [P3, P3][]);
    return (await filletEdges(m, edges, 1.5)).mesh;
}
