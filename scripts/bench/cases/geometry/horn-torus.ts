import { torus } from '../../kit';

/** Middle circle 5, tube 5: the tube's disk touches the axis at the origin. */
export default async function build() {
    return (await torus([0, 0, 0], [0, 0, 1], 5, 5)).mesh;
}
