import { combine, cylinder } from '../../kit';

/** A cylinder of radius 5 less one of radius 3 whose ends lie exactly in its ends. */
export default async function build() {
    return (await combine(await cylinder([0, 0, 0], [0, 0, 10], 5), 'subtract', await cylinder([0, 0, 0], [0, 0, 10], 3))).mesh;
}
