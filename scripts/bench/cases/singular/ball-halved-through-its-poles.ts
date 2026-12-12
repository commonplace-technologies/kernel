import { ball, combine, halfSpace } from '../../kit';

/** The ball of radius 5 about the origin (poles on z) less everything with x < 0. */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 5), 'subtract', await halfSpace([-1, 0, 0], 0))).mesh;
}
