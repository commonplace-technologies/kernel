import { circleFace, loftBetween, polygon } from '../../kit';

/** A 120 square at z = 0 to a circle of radius 45 at z = 90. */
export default async function build() {
    return (await loftBetween(polygon([[-60, -60, 0], [60, -60, 0], [60, 60, 0], [-60, 60, 0]]), [circleFace([0, 0, 90], 45, [0, 0, 1])])).mesh;
}
