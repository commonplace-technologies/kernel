import { prism, pushFaces } from '../../kit';

/** The L section (0,0) (40,0) (40,10) (15,10) (15,30) (0,30) in the xz plane, 20 along +y; its riser x = 15 pushed out 10. */
export default async function build() {
    const l = await prism([[0, 0, 0], [0, 0, 30], [15, 0, 30], [15, 0, 10], [40, 0, 10], [40, 0, 0]], 20);
    return (await pushFaces(l, [[15, 10, 20]], 10)).mesh;
}
