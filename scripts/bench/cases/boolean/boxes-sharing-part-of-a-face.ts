import { box, combine } from '../../kit';

/** A cube standing on half of another's top, joined. */
export default async function build() {
    return (await combine(await box([0, 0, 0], [10, 10, 10]), 'unite', await box([5, 0, 10], [15, 10, 20]))).mesh;
}
