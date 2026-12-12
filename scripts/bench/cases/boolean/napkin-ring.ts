import { ball, combine, cylinder } from '../../kit';

/** A ball of radius 5 bored through along z by a hole of radius 3. */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 5), 'subtract', await cylinder([0, 0, -6], [0, 0, 6], 3))).mesh;
}
