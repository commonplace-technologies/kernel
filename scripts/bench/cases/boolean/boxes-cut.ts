import { box, combine } from '../../kit';

/** The second block cut away from the first. */
export default async function build() {
    return (await combine(await box([0, 0, 0], [10, 10, 10]), 'subtract', await box([5, 5, 0], [15, 15, 10]))).mesh;
}
