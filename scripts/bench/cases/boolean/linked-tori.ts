import { combine, torus } from '../../kit';

/** Two linked tori (middle circle 3, tube 0.5) united, keeping both bodies. */
export default async function build() {
    return (await combine(await torus([0, 0, 0], [0, 0, 1], 3, 0.5), 'unite', await torus([3, 0, 0], [0, 1, 0], 3, 0.5))).mesh;
}
