import { combine, cone, halfSpace } from '../../kit';

/** The cone on the disk of radius 5 with apex (0, 0, 10), less everything with x < 0. */
export default async function build() {
    return (await combine(await cone(5, 0, 0, 10), 'subtract', await halfSpace([-1, 0, 0], 0))).mesh;
}
