import { box, combine, cylinder } from '../../kit';

/** The cylinder of radius 10 along x from −20 to 20, joined by the square pad |x|, |y| ≤ 3 brought down from z = 15 to it. */
export default async function build() {
    return (await combine(await cylinder([-20, 0, 0], [20, 0, 0], 10), 'unite', await box([-3, -3, 0], [3, 3, 15]))).mesh;
}
