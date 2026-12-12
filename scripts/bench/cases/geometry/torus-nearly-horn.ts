import { torus } from '../../kit';

/** Middle circle 5, tube 4.99: a hole 0.02 across. */
export default async function build() {
    return (await torus([0, 0, 0], [0, 0, 1], 5, 4.99)).mesh;
}
