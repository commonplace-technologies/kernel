import { box, combine, filletEdges } from '../../kit';

/** The cube to (20, 20, 20) less the cube from (10, 10, 10), its three concave edges rounded to radius 3. */
export default async function build() {
    const m = await combine(await box([0, 0, 0], [20, 20, 20]), 'subtract', await box([10, 10, 10], [20, 20, 20]));
    const c = [10, 10, 10] as const;
    return (await filletEdges(m, [[[...c], [20, 10, 10]], [[...c], [10, 20, 10]], [[...c], [10, 10, 20]]], 3)).mesh;
}
