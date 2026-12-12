import { box, combine, cylinder } from '../../kit';

/** A 30 cube drilled through by fifteen holes of radius 2.5, three along x, three along y and nine along z, each its own cut. */
export default async function build() {
    const cube = await box([0, 0, 0], [30, 30, 30]);
    const at = [7.5, 15, 22.5];
    for (const y of at) await combine(cube, 'subtract', await cylinder([-1, y, 15], [31, y, 15], 2.5));
    for (const x of at) await combine(cube, 'subtract', await cylinder([x, -1, 15], [x, 31, 15], 2.5));
    for (const x of at) for (const y of at) await combine(cube, 'subtract', await cylinder([x, y, -1], [x, y, 31], 2.5));
    return cube.mesh;
}
