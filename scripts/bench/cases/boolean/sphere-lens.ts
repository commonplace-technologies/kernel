import { ball, combine } from '../../kit';

/** The lens common to two balls of radius 5 about the origin and (6, 0, 0). */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 5), 'intersect', await ball([6, 0, 0], 5))).mesh;
}
