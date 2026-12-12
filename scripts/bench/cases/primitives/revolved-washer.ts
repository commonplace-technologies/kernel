import { revolved } from '../../kit';

/** The rectangle x 6–10, z 0–4 in the xz plane, turned a full turn about z. */
export default async function build() {
    return revolved([[6, 0, 0], [10, 0, 0], [10, 0, 4], [6, 0, 4]], [0, 0, 0], [0, 0, 1], 360);
}
