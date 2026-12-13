import { combine, cylinder, prism, type P3 } from '../../kit';

const C: [number, number][] = [[0, 0], [40, 0], [40, 6], [6, 6], [6, 24], [40, 24], [40, 30], [0, 30]];

/** The C bracket (x, z) from y = −10 to 10, drilled at radius 4 on the vertical through (28, 0) through its upper arm only. */
export default async function build() {
    const bracket = await prism(C.map(([x, z]) => [x, 10, z] as P3), 20);
    return (await combine(bracket, 'subtract', await cylinder([28, 0, 15], [28, 0, 31], 4))).mesh;
}
