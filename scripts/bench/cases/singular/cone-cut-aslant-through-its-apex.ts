import { combine, cone, halfSpace } from '../../kit';

/** The cone on the disk of radius 5 with apex (0, 0, 10), less the side 4x + z > 10. */
export default async function build() {
    return (await combine(await cone(5, 0, 0, 10), 'subtract', await halfSpace([4, 0, 1], 10 / Math.hypot(4, 1)))).mesh;
}
