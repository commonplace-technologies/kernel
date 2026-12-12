import { combine, cylinder } from '../../kit';

/** A plate of radius 32 (z 0–6), a hub of radius 15 (z 6–16), a bore of radius 8, and six bolt holes of radius 3 on the circle of radius 24. */
export default async function build() {
    const flange = await combine(await cylinder([0, 0, 0], [0, 0, 6], 32), 'unite', await cylinder([0, 0, 6], [0, 0, 16], 15));
    await combine(flange, 'subtract', await cylinder([0, 0, -1], [0, 0, 17], 8));
    for (let k = 0; k < 6; k++) {
        const t = (k * Math.PI) / 3;
        await combine(flange, 'subtract', await cylinder([24 * Math.cos(t), 24 * Math.sin(t), -1], [24 * Math.cos(t), 24 * Math.sin(t), 7], 3));
    }
    return flange.mesh;
}
