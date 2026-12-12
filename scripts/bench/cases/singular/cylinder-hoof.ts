import { combine, cylinder, halfSpace } from '../../kit';

const t = Math.tan(Math.PI / 6);

/** The cylinder of radius 5 from z = −1 to 10, kept above z = 0 and below z = x tan 30°. */
export default async function build() {
    const m = await combine(await cylinder([0, 0, -1], [0, 0, 10], 5), 'subtract', await halfSpace([0, 0, -1], 0));
    return (await combine(m, 'subtract', await halfSpace([-t, 0, 1], 0))).mesh;
}
