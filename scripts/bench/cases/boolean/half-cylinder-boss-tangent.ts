import { box, combine, cylinder } from '../../kit';

/** A cube united with a cylinder of radius 5 on the axis x = 10, y = 5, half inside it, tangent to its faces y = 0 and y = 10. */
export default async function build() {
    return (await combine(await box([0, 0, 0], [10, 10, 10]), 'unite', await cylinder([10, 5, 0], [10, 5, 10], 5))).mesh;
}
