/**
 * The walks of the self-loop circles when the imprint divides a closed
 * band in two along a circle (`splitBand`, as bands). A self-loop
 * circle's walk used to be read off the faces beside it
 * (`selfLoopArcForward`), not stored. Dividing the band changes those faces, and the
 * rule a rim's half is read by can change with them: on a hole's wall
 * (DeepCAD 0058: a blind hole's wall cut round by a cutter's cap) the far
 * rim followed the hole's rim one hop across the wall
 * (`wallPropagatedSense`); after the split it is two hops away, falls to
 * the centroid rule, and reads the other way round. Whichever way the new
 * circle was walked, one of the two pieces then paired each point of one
 * rim with the opposite point of the other: its rulings ran through the
 * hole, two thirds of the radius inside the wall, and the cut's other
 * curves were refused as off the face.
 *
 * The rims keep their walks through the split now that each half stores
 * its sense (curve-sense plan C2); the new circle stores the walk of the
 * rail it takes the place of on the kept piece (`storeWalkLike`, C3).
 * @internal
 */
import type { ArcCurve, EdgeCurve, EllipseCurve } from './EdgeCurve';
import { Vector3 } from '../math/linear';

// ─── The band split's conic and hosted-feature tests ─────────────────

/**
 * The circle or ellipse `c`, re-parametrized to turn about the same side
 * as `ref` (a conic rail of the band) so the two rails run the same way.
 * The point set and the start point are unchanged.
 * @internal
 */
export function turnLike(c: ArcCurve | EllipseCurve, ref: EdgeCurve): ArcCurve | EllipseCurve {
    const axisOf = (x: EdgeCurve): Vector3 | null => {
        if (x.type === 'arc') return x.normal.clone().multiplyScalar(Math.sign(x.sweepAngle) || 1);
        if (x.type === 'ellipse') {
            return new Vector3().crossVectors(x.axisU, x.axisV).multiplyScalar(Math.sign(x.sweepAngle) || 1);
        }
        return null;
    };
    const want = axisOf(ref);
    const have = axisOf(c);
    if (!want || !have || want.dot(have) >= 0) return c;
    // Reverse the sweep: the same circle from the same start, turning the
    // other way (θ → −θ about the flipped normal leaves every point where
    // it is, so flip the sweep only).
    if (c.type === 'arc') return { ...c, center: c.center.clone(), normal: c.normal.clone(), refAxis: c.refAxis.clone(), sweepAngle: -c.sweepAngle };
    return { ...c, center: c.center.clone(), axisU: c.axisU.clone(), axisV: c.axisV.clone(), sweepAngle: -c.sweepAngle };
}
