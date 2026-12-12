import { combine, cylinder, type P3 } from '../../kit';

const c: P3 = [600000, -800000, 0];
const along = (u: P3, s: number): P3 => [c[0] + (s * u[0]) / 7, c[1] + (s * u[1]) / 7, c[2] + (s * u[2]) / 7];

/** Cylinders of radius 3 and length 20 crossing square at (600000, −800000, 0), along (2, 3, 6)/7 and (3, −6, 2)/7: their common solid. */
export default async function build() {
    const a = await cylinder(along([2, 3, 6], -10), along([2, 3, 6], 10), 3);
    const b = await cylinder(along([3, -6, 2], -10), along([3, -6, 2], 10), 3);
    return (await combine(a, 'intersect', b)).mesh;
}
