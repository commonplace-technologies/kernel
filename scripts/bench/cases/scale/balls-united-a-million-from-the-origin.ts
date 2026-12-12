import { ball, combine } from '../../kit';

/** A ball of radius 5 at (600000, −800000, 0) united with a ball of radius 4 seven away along (2, 3, 6)/7. */
export default async function build() {
    return (await combine(await ball([600000, -800000, 0], 5), 'unite', await ball([600002, -799997, 6], 4))).mesh;
}
