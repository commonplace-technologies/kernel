import { box, combine, cylinder } from '../../kit';

/** A 100 × 20 × 10 plate drilled by nine holes of radius 2 at y = 10, x = 10 … 90, each its own cut. */
export default async function build() {
    const plate = await box([0, 0, 0], [100, 20, 10]);
    for (let x = 10; x <= 90; x += 10) await combine(plate, 'subtract', await cylinder([x, 10, -1], [x, 10, 11], 2));
    return plate.mesh;
}
