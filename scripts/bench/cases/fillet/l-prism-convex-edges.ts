import { filletEdges, prism, type P3 } from '../../kit';

const L: [number, number][] = [[0, 0], [9, 0], [9, 3], [3, 3], [3, 7], [0, 7]];

/** The L prism 5 high with every edge but its one concave edge rounded to radius 1. */
export default async function build() {
    const m = await prism(L.map(([x, y]) => [x, y, 0] as P3), 5);
    const edges: [P3, P3][] = [];
    L.forEach(([x, y], i) => {
        const [u, v] = L[(i + 1) % L.length];
        edges.push([[x, y, 0], [u, v, 0]], [[x, y, 5], [u, v, 5]]);
        if (!(x === 3 && y === 3)) edges.push([[x, y, 0], [x, y, 5]]);
    });
    return (await filletEdges(m, edges, 1)).mesh;
}
