import { box, combine } from '../../kit';

/** The common part of two overlapping blocks. */
export default async function build() {
    return (await combine(await box([0, 0, 0], [10, 10, 10]), 'intersect', await box([5, 5, 0], [15, 15, 10]))).mesh;
}
