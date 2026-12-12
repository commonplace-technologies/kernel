import { loftBetween, polygon } from '../../kit';

/** A square at y = 0 to a diamond at y = 40, corner to matching corner, each side a twisted ruled face. */
export default async function build() {
    return (await loftBetween(
        polygon([[10, 0, -10], [-10, 0, -10], [-10, 0, 10], [10, 0, 10]]),
        [polygon([[0, 40, -12], [-12, 40, 0], [0, 40, 12], [12, 40, 0]])],
    )).mesh;
}
