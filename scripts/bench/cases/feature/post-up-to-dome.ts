import { ball, combine, cylinder, halfSpace } from '../../kit';

/** The plate of radius 20 under a hemispherical shell 18 to 20, with a post of radius 3 from the floor up to the inside of the dome. */
export default async function build() {
    const shell = await combine(await combine(await ball([0, 0, 0], 20), 'subtract', await ball([0, 0, 0], 18)), 'subtract', await halfSpace([0, 0, -1], 0));
    const domed = await combine(await cylinder([0, 0, -2], [0, 0, 0], 20), 'unite', shell);
    const post = await combine(await cylinder([0, 0, 0], [0, 0, 19], 3), 'intersect', await ball([0, 0, 0], 18));
    return (await combine(domed, 'unite', post)).mesh;
}
