import { box, combine, cylinder } from '../../kit';

/** A cube of side 10 drilled through along z by a hole of radius 3 at (5, 5). */
export default async function build() {
    return (await combine(await box([0, 0, 0], [10, 10, 10]), 'subtract', await cylinder([5, 5, -1], [5, 5, 11], 3))).mesh;
}
