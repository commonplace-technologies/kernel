import { combine, loftBetween, polygon } from '../../kit';

const square = (y: number, h: number) => polygon([[-h, y, -h], [h, y, -h], [h, y, h], [-h, y, h]]);

/** A square tube tapering along y: outside 24 to 12, hole 20 to 8, from y = 0 to 40; the outer loft less the inner. */
export default async function build() {
    const outer = await loftBetween(square(0, 12), [square(40, 6)]);
    const inner = await loftBetween(square(-1, 10.15), [square(41, 3.85)]);
    return (await combine(outer, 'subtract', inner)).mesh;
}
