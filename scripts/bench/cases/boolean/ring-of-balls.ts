import { ball, combine } from '../../kit';

/** Twelve balls of radius 3 evenly on the circle of radius 10 about z, joined one after another. */
export default async function build() {
    const ring = await ball([10, 0, 0], 3);
    for (let k = 1; k < 12; k++) {
        const t = (k * Math.PI) / 6;
        await combine(ring, 'unite', await ball([10 * Math.cos(t), 10 * Math.sin(t), 0], 3));
    }
    return ring.mesh;
}
