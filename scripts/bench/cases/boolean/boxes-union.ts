import { box, combine } from '../../kit';

/** Two overlapping blocks united; their tops and bottoms lie in one plane. */
export default async function build() {
    return (await combine(await box([0, 0, 0], [10, 10, 10]), 'unite', await box([5, 5, 0], [15, 15, 10]))).mesh;
}
