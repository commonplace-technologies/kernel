import { ball, combine } from '../../kit';

const z = 5.501, rho = Math.sqrt(10.4 ** 2 - z ** 2), a = (2 * Math.PI) / 3;

/** The ball of radius 10 less a ball of radius 0.8 centered 10.4 out at height 5.501, 120° round from +x. */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 10), 'subtract', await ball([rho * Math.cos(a), rho * Math.sin(a), z], 0.8))).mesh;
}
