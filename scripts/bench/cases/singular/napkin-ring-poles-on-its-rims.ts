import { ball, combine, cylinder } from '../../kit';

/** The ball of radius 5 (poles at (3, 0, 4) and (−3, 0, −4), on the rims) bored through along z by a hole of radius 3. */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 5, [3, 0, 4]), 'subtract', await cylinder([0, 0, -6], [0, 0, 6], 3))).mesh;
}
