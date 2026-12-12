import { ball, combine } from '../../kit';

/** Ball 10 less ball 8, joined with ball 6 less ball 4, joined with ball 2: three bodies, each in the hollow of the one around it. */
export default async function build() {
    const outer = await combine(await ball([0, 0, 0], 10), 'subtract', await ball([1, 0, 0], 8));
    const middle = await combine(await ball([1, 1, 0], 6), 'subtract', await ball([1, 1, 1], 4));
    await combine(outer, 'unite', middle);
    return (await combine(outer, 'unite', await ball([1, 1.5, 1.5], 2))).mesh;
}
