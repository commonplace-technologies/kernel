import { combine, cylinder } from '../../kit';

/** A cylinder of radius 5 (z 0 to 10) bored along its axis by radius 3. */
export default async function build() {
    return (await combine(await cylinder([0, 0, 0], [0, 0, 10], 5), 'subtract', await cylinder([0, 0, -1], [0, 0, 11], 3))).mesh;
}
