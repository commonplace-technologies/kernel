import { box, combine } from '../../kit';

/** Two cubes side by side, joined across the whole face they share. */
export default async function build() {
    return (await combine(await box([0, 0, 0], [10, 10, 10]), 'unite', await box([10, 0, 0], [20, 10, 10]))).mesh;
}
