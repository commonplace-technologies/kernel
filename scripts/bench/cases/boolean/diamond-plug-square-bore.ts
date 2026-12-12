import { box, combine, prism } from '../../kit';

/** A 4 × 4 × 1 stock with a 2 × 2 square bore, fused with a diamond prism of the same height. */
export default async function build() {
    const stock = await combine(await box([-2, -2, 0], [2, 2, 1]), 'subtract', await box([-1, -1, 0], [1, 1, 1]));
    const plug = await prism([[1.5, 0, 0], [0, 1.5, 0], [-1.5, 0, 0], [0, -1.5, 0]], 1);
    return (await combine(stock, 'unite', plug)).mesh;
}
