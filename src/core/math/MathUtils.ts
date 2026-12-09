import { Vector3 } from 'three';
import { toleranceContext } from '../ToleranceContext';
import { magnitudeFor } from './ScaleRelativeTolerance';

/** @internal */
export function getSegmentIntersection(
    p1: Vector3,
    p2: Vector3,
    p3: Vector3,
    p4: Vector3,
    tolerance?: number
): Vector3 | null {
    const linearTol = tolerance ?? toleranceContext.linear;
    const angularTol = toleranceContext.angular;

    // 1. Check Coplanarity
    // Vector p1->p2
    const v1 = new Vector3().subVectors(p2, p1);
    // Vector p3->p4
    const v2 = new Vector3().subVectors(p4, p3);
    // Vector p1->p3
    const v3 = new Vector3().subVectors(p3, p1);

    // Triple scalar product: (v1 x v2) . v3
    // If 0, they are coplanar.
    // Normalized by |cross| * |v3| to get a dimensionless angular quantity.
    const cross = new Vector3().crossVectors(v1, v2);
    const crossLen = cross.length();
    const v3Len = v3.length();
    if (crossLen > 0 && v3Len > 0) {
        if (Math.abs(cross.dot(v3)) / (crossLen * v3Len) > angularTol) {
            // Not coplanar
            return null;
        }
    }

    // 2. Check Parallel
    const lenSq = cross.lengthSq();
    if (lenSq < linearTol * linearTol) {
        // Parallel
        return null;
    }

    // 3. Compute Intersection
    // p1 + t * v1 = p3 + u * v2
    // t = ((p3 - p1) x v2) . (v1 x v2) / |v1 x v2|^2

    const t = new Vector3().crossVectors(v3, v2).dot(cross) / lenSq;
    const u = new Vector3().crossVectors(v3, v1).dot(cross) / lenSq;

    // 4. Check Bounds (Strict intersection, not at endpoints)
    if (t > linearTol && t < 1 - linearTol && u > linearTol && u < 1 - linearTol) {
        return new Vector3().addVectors(p1, v1.multiplyScalar(t));
    }

    return null;
}

/**
 * The weld two straight segments of a feature `size` across (the smaller
 * of the loops that hold them) are judged at: the host's weld, but no
 * more than its ratio × `size`, nor less than their coordinates resolve
 * (local tolerance, ADR-083 D2, `ToleranceContext.localLinear`).
 * @internal
 */
export function segmentPairWeld(a0: Vector3, a1: Vector3, b0: Vector3, b1: Vector3, size: number): number {
    return toleranceContext.localLinear(magnitudeFor([a0, a1, b0, b1]), size);
}

/**
 * Where two segments lie along each other: each one's ends within
 * `tolerance` (default the linear tolerance) of the other's line, and
 * their spans along that line sharing more than `tolerance`. The middle
 * of the shared span, or `null`.
 *
 * {@link getSegmentIntersection} calls two segments parallel when the
 * cross product of their directions is under the tolerance, and then
 * reports nothing, so two edges of one loop that run along each other (a
 * loop that goes out along a line and comes back on it) were not seen
 * whenever the tolerance was wide enough to call them parallel: with the
 * weld a Boolean sets for its operands, but not at the default (Thingi10K
 * 110356, 2026-11-15). This is the test for that case.
 * @internal
 */
export function getCollinearOverlap(
    p1: Vector3,
    p2: Vector3,
    p3: Vector3,
    p4: Vector3,
    tolerance?: number,
): Vector3 | null {
    const tol = tolerance ?? toleranceContext.linear;
    const d = new Vector3().subVectors(p2, p1);
    const len = d.length();
    const e = new Vector3().subVectors(p4, p3);
    const lenE = e.length();
    if (len <= tol || lenE <= tol) return null;
    d.divideScalar(len);
    e.divideScalar(lenE);
    const offLine = (p: Vector3, o: Vector3, u: Vector3) => {
        const w = new Vector3().subVectors(p, o);
        return w.sub(u.clone().multiplyScalar(w.dot(u))).length();
    };
    if (offLine(p3, p1, d) > tol || offLine(p4, p1, d) > tol) return null;
    if (offLine(p1, p3, e) > tol || offLine(p2, p3, e) > tol) return null;
    const s3 = new Vector3().subVectors(p3, p1).dot(d);
    const s4 = new Vector3().subVectors(p4, p1).dot(d);
    const lo = Math.max(0, Math.min(s3, s4));
    const hi = Math.min(len, Math.max(s3, s4));
    if (hi - lo <= tol) return null;
    return p1.clone().add(d.multiplyScalar((lo + hi) / 2));
}
