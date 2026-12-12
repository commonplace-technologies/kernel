import { circleFace, loftBetween, polygon } from '../../kit';

/** A 40 square at z = 0 to a circle of radius 15 at z = 30: four flat triangles and four cone pieces, the convex hull. */
export default async function build() {
    return (await loftBetween(polygon([[-20, -20, 0], [20, -20, 0], [20, 20, 0], [-20, 20, 0]]), [circleFace([0, 0, 30], 15, [0, 0, 1])])).mesh;
}
