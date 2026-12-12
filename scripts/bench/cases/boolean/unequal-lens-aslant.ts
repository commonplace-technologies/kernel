import { ball, combine } from '../../kit';

/** The lens common to a ball of radius 5.511 about the origin and one of radius 3.317 about (4.231, 3.467, 2.653). */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 5.511), 'intersect', await ball([4.231, 3.467, 2.653], 3.317))).mesh;
}
