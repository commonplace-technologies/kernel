import { box, combine, cylinder } from '../../kit';

/** A 72 × 16 × 48 block, a pocket leaving walls and a floor 3 thick, and four blind-bored standoffs (radius 5 and 2, y 5–13) on the floor. */
export default async function build() {
    const tray = await combine(await box([-36, 0, -24], [36, 16, 24]), 'subtract', await box([-33, 0, -21], [33, 13, 21]));
    for (const [x, z] of [[26, 14], [-26, 14], [-26, -14], [26, -14]]) {
        const standoff = await combine(await cylinder([x, 5, z], [x, 13, z], 5), 'subtract', await cylinder([x, 4, z], [x, 13, z], 2));
        await combine(tray, 'unite', standoff);
    }
    return tray.mesh;
}
