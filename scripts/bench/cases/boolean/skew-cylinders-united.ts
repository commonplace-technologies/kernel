import { combine, cylinder } from '../../kit';

/** A cylinder on z (radius 7.5, z -15 to 15) united with one from (-10, -8, 5) running 30 along (6, 3, -1). */
export default async function build() {
    const d = Math.hypot(6, 3, -1);
    const to: [number, number, number] = [-10 + (30 * 6) / d, -8 + (30 * 3) / d, 5 - 30 / d];
    return (await combine(await cylinder([0, 0, -15], [0, 0, 15], 7.5), 'unite', await cylinder([-10, -8, 5], to, 7.5))).mesh;
}
