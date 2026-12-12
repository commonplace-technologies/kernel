import { revolved } from '../../kit';

/** Radius 5 at z = 0 to radius 2 at z = 6: its half-section revolved about z. */
export default async function build() {
    return revolved([[0, 0, 0], [5, 0, 0], [2, 0, 6], [0, 0, 6]], [0, 0, 0], [0, 0, 1], 360);
}
