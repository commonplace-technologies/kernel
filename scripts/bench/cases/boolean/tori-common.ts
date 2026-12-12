import { combine, torus } from '../../kit';

/** The common part of two tori about z (middle circle 5, tube 2) in z = -1 and z = 1. */
export default async function build() {
    return (await combine(await torus([0, 0, -1], [0, 0, 1], 5, 2), 'intersect', await torus([0, 0, 1], [0, 0, 1], 5, 2))).mesh;
}
