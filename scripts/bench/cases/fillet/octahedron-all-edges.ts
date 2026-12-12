import { filletEdges, polyhedron, type P3 } from '../../kit';

const R = 10;
const X: P3[] = [[R, 0, 0], [0, R, 0], [-R, 0, 0], [0, -R, 0]];
const T: P3 = [0, 0, R], U: P3 = [0, 0, -R];

/** The octahedron |x| + |y| + |z| ≤ 10 with all twelve edges rounded to radius 2. */
export default async function build() {
    const faces = X.flatMap((p, i) => [[p, X[(i + 1) % 4], T], [X[(i + 1) % 4], p, U]]);
    const m = await polyhedron(faces);
    const edges: [P3, P3][] = X.flatMap((p, i) => [[p, X[(i + 1) % 4]], [p, T], [p, U]] as [P3, P3][]);
    return (await filletEdges(m, edges, 2)).mesh;
}
