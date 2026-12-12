import { combine, cylinder } from '../../kit';

/** Radius 5 from z = 0 to 10, and radius 3 from 10 to 20 standing on it, one solid. */
export default async function build() {
    return (await combine(await cylinder([0, 0, 0], [0, 0, 10], 5), 'unite', await cylinder([0, 0, 10], [0, 0, 20], 3))).mesh;
}
