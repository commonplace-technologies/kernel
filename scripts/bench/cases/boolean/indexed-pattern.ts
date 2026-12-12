import { combine, cylinder } from '../../kit';

/** A disk of radius 20 from z = -5 to 0 with six holes of radius 2 on the circle of radius 12, each its own cut. */
export default async function build() {
    const disk = await cylinder([0, 0, -5], [0, 0, 0], 20);
    for (let k = 0; k < 6; k++) {
        const t = (k * Math.PI) / 3;
        const x = 12 * Math.cos(t), y = 12 * Math.sin(t);
        await combine(disk, 'subtract', await cylinder([x, y, -6], [x, y, 1], 2));
    }
    return disk.mesh;
}
