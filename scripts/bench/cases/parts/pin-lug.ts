import { box, combine, cylinder } from '../../kit';

/** An 80 × 10 × 40 plate with a pin hole of radius 8 through its thickness on the line x = 60, z = 20. */
export default async function build() {
    return (await combine(await box([0, -5, 0], [80, 5, 40]), 'subtract', await cylinder([60, -6, 20], [60, 6, 20], 8))).mesh;
}
