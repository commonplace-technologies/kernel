import { filletEdges, prism } from '../../kit';

const r = 5 + 4 * Math.tan((0.5 * Math.PI) / 180);

/** The pentagon prism 6 high whose roof meets at 179° along x = 4, the ridge rounded to radius 180. */
export default async function build() {
    const m = await prism([[0, 0, 0], [8, 0, 0], [8, 5, 0], [4, r, 0], [0, 5, 0]], 6);
    return (await filletEdges(m, [[[4, r, 0], [4, r, 6]]], 180)).mesh;
}
