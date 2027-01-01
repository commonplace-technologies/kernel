/**
 * The projection-plane frame of a drawing: given a camera's look-at
 * triple, the plane every consumer agrees on:
 *
 *     w = normalize(lookAt − position)     // view direction
 *     n = −w                               // plane normal, toward viewer
 *     u = normalize(w × up)                // plane "east"  (page +x)
 *     v = n × u                            // plane "north" (page +y)
 *     O = lookAt                           // plane origin
 *
 * Plain triple math, with no vector classes, so a host can hold the
 * frame as data.
 */

import { hypot3 } from '../../math/hypot';
import { ZERO_VECTOR_LENGTH } from '../../math/tolerances/shared';

/**
 * A number triple — position, direction, or basis vector in the Z-up world.
 * @internal
 */
export type FrameVec3 = [number, number, number];

/**
 * The camera fields the frame derivation reads.
 * @internal
 */
export interface CameraFrameSnapshot {
    position: FrameVec3;
    lookAt: FrameVec3;
    up: FrameVec3;
}

/**
 * The derived frame: origin + right-handed (u, v, n), all unit.
 * @internal
 */
export interface ProjectionPlaneFrame {
    O: FrameVec3;
    u: FrameVec3;
    v: FrameVec3;
    n: FrameVec3;
}

const EPS = ZERO_VECTOR_LENGTH;

const sub = (a: FrameVec3, b: FrameVec3): FrameVec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: FrameVec3, b: FrameVec3): FrameVec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const length = (a: FrameVec3): number => hypot3(a[0], a[1], a[2]);
const scale = (a: FrameVec3, s: number): FrameVec3 => [a[0] * s, a[1] * s, a[2] * s];

/**
 * Derive the projection-plane frame from a camera's look-at triple.
 *
 * @throws when the snapshot is degenerate — `position` equals `lookAt`,
 *         or `up` is parallel to the view direction.
 * @internal
 */
export function projectionPlaneFrame(snapshot: CameraFrameSnapshot): ProjectionPlaneFrame {
    const w0 = sub(snapshot.lookAt, snapshot.position);
    const w0len = length(w0);
    if (w0len <= EPS) {
        throw new Error('projectionPlaneFrame: degenerate snapshot — position equals lookAt');
    }
    const w = scale(w0, 1 / w0len);
    const uCross = cross(w, snapshot.up);
    const uLen = length(uCross);
    if (uLen <= EPS) {
        throw new Error(
            'projectionPlaneFrame: degenerate snapshot — up is parallel to the view direction',
        );
    }
    const u = scale(uCross, 1 / uLen);
    const n: FrameVec3 = [-w[0], -w[1], -w[2]];
    const v = cross(n, u); // unit by construction: n ⊥ u, both unit
    return { O: [...snapshot.lookAt], u, v, n };
}
