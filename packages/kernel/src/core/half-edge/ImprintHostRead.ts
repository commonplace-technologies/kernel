/**
 * How the imprint's plan reads a curve against the face it is put on,
 * where the curve lies on the face only to within the imprint's band:
 * an arc standing edge-on to a flat face is its chord there, and a point
 * a hair off a curved face is read at its foot.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { projectToRailPair, railPairPoint, type RailPairValue } from '../math/RailPairSurface';
import type { ImprintCurve } from './Imprint';

/**
 * `ic` as it lies on a flat face of normal `n`: an open arc standing
 * edge-on to the plane (its sag points off the plane more than along it)
 * lies on it, within the band the plan's on-surface test allows, only as
 * far as its chord, and on the plane it is that chord, as the other face
 * imprints it. Fuzz hunt d51db0e2ea: a box side cuts a cylinder 1.2e-6
 * inside its wall, beside the box's corner; the cap's rim between the two
 * crossings lies within the band of the box side, and put on it as an arc
 * it ended 2e-6 off the corner it was cut at, and bowed off the side's
 * plane (rule 35). Any other curve is `ic` itself.
 * @internal
 */
export function chordIfEdgeOn(ic: ImprintCurve, n: Vector3, at: (t: number) => Vector3, tol: number): ImprintCurve {
    if (ic.curve.type !== 'arc' || !(ic.start.distanceTo(ic.end) > tol)) return ic;
    const sag = at(0.5).clone().sub(ic.start.clone().add(ic.end).multiplyScalar(0.5));
    const off = Math.abs(sag.dot(n));
    if (!(off > Math.sqrt(Math.max(0, sag.lengthSq() - off * off)))) return ic;
    return { curve: { type: 'line' }, start: ic.start, end: ic.end, ...(ic.tube === undefined ? {} : { tube: ic.tube }) };
}

/**
 * The foot of `p` on the surface between `rails`: where the loop test of a
 * curved face reads a point the plan's on-surface test placed on it, as
 * that test reads any point off the surface past `RESIDUAL_REL` as outside
 * (fuzz hunt d51db0e2ea: a box's corner edge 1.2e-6 inside a cylinder's
 * wall, the weld 2e-6).
 * @internal
 */
export function footOnRails(rails: RailPairValue, p: Vector3): Vector3 {
    const q = projectToRailPair(rails, p);
    return railPairPoint(rails, q.u, q.v);
}
