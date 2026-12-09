/**
 * Moving the points of a closed outline a hair into the region it bounds:
 * the wall samples of Sweep's wall-distance check (`OffsetPlan`) are cast
 * from just inside the pushed face's boundary.
 */
import { Vector3 } from '../math/linear';

/**
 * Each point of a closed outline moved `by` into the region it bounds,
 * along the sum of its two edges' in-plane inward perpendiculars
 * (inward: the left of the outline about its Newell normal). That point
 * lies on the inner side of both edges, which is inside the region at a
 * convex and at a reflex corner alike. An outline with no normal is
 * returned as it is.
 * @internal
 */
export function insetBoundary(points: readonly Vector3[], by: number): Vector3[] {
    const n = points.length;
    const normal = new Vector3();
    const p0 = points[0];
    for (let i = 0; i < n; i++) {
        const a = points[i];
        const b = points[(i + 1) % n];
        const ay = a.y - p0.y, az = a.z - p0.z, ax = a.x - p0.x;
        const by_ = b.y - p0.y, bz = b.z - p0.z, bx = b.x - p0.x;
        normal.x += (ay - by_) * (az + bz);
        normal.y += (az - bz) * (ax + bx);
        normal.z += (ax - bx) * (ay + by_);
    }
    if (n < 3 || !(by > 0) || !(normal.lengthSq() > 0)) return points.map((p) => p.clone());
    normal.normalize();
    const inA = new Vector3();
    const inB = new Vector3();
    return points.map((p, i) => {
        const prev = points[(i + n - 1) % n];
        const next = points[(i + 1) % n];
        inA.subVectors(p, prev);
        inB.subVectors(next, p);
        if (!(inA.lengthSq() > 0) || !(inB.lengthSq() > 0)) return p.clone();
        inA.crossVectors(normal, inA.normalize());
        inB.crossVectors(normal, inB.normalize());
        // The sum is `k = 1 + inA·inB` off each edge per unit: `by` off
        // both edges up to a 60° corner (at most `2·by` along the
        // bisector), proportionally less at a sharper one, none at a spike.
        const k = 1 + inA.dot(inB);
        return p.clone().addScaledVector(inA.add(inB), by / Math.max(k, 0.5));
    });
}
