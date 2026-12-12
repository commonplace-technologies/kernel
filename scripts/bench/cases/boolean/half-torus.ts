import { box, combine, torus } from '../../kit';

/** A torus (middle circle 10, tube 2) about z, with everything where x < 0 cut away. */
export default async function build() {
    return (await combine(await torus([0, 0, 0], [0, 0, 1], 10, 2), 'subtract', await box([-20, -20, -5], [0, 20, 5]))).mesh;
}
