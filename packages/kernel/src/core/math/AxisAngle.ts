import { Vector3 } from './linear';
import { TOLERANCES } from './KernelTolerances';
import * as libm from './fdlibm';

/** Squared zero-length floor for the direction guards below. */
const ZERO_LENGTH_SQ = TOLERANCES.zeroVectorLength * TOLERANCES.zeroVectorLength;

/**
 * The signed angle, in radians in `(-π, π]`, that carries the direction
 * `from − center` onto `to − center` about `axis`, measured right-handed
 * (counter-clockwise looking down `axis` toward `center`). Both points are
 * projected into the plane through `center` perpendicular to `axis` first,
 * so a point off that plane measures the same as its projection.
 *
 * Revolve's angle sweep and the Rotate gizmo's preview both
 * read their protractor angle with it. A point ON the axis (no direction)
 * or a degenerate `axis` measures `0`; the gizmo checks for a point on the
 * axis first and holds its last angle there instead.
 * @internal
 */
export function signedAngleAboutAxis(
    center: Vector3,
    axis: Vector3,
    from: Vector3,
    to: Vector3,
): number {
    const n = axis.clone();
    if (n.lengthSq() < ZERO_LENGTH_SQ) return 0;
    n.normalize();
    const a = from.clone().sub(center);
    a.addScaledVector(n, -a.dot(n));
    const b = to.clone().sub(center);
    b.addScaledVector(n, -b.dot(n));
    if (a.lengthSq() < ZERO_LENGTH_SQ || b.lengthSq() < ZERO_LENGTH_SQ) return 0;
    return libm.atan2(new Vector3().crossVectors(a, b).dot(n), a.dot(b));
}

/**
 * Wrap an angle difference into `(-π, π]` — the step to add to an
 * unwrapped angle when a live pointer angle moves from one reading to the
 * next, so a sweep can run past a half turn without flipping sign.
 * @internal
 */
export function wrapAngleDelta(delta: number): number {
    const twoPi = Math.PI * 2;
    let d = delta % twoPi;
    if (d > Math.PI) d -= twoPi;
    else if (d <= -Math.PI) d += twoPi;
    return d;
}

/**
 * A typed rotation angle, turned the way the gesture swept: a positive
 * value follows `sweep`'s direction and a negative one reverses it, like a
 * listening dimension on a rotation. With no sweep yet
 * (`sweep` is 0) the value stands as typed, about the axis as set.
 * @internal
 */
export function sweptAngle(typed: number, sweep: number): number {
    return sweep < 0 ? -typed : typed;
}
