import { ball, combine, cylinder } from '../../kit';

/** A ball of radius 20 bored parallel to y by a hole of radius 6 on the line x = 5, z = 0. */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 20), 'subtract', await cylinder([5, -25, 0], [5, 25, 0], 6))).mesh;
}
