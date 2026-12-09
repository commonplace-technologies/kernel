/**
 * How far a curve or a point set reaches: the measures the section solvers
 * (`PlaneFaceIntersection`, `FaceFaceIntersection`) use to tell a curve
 * from a point and a branch from its neighbor.
 * @internal
 */
import type { Vector3 } from './linear';

/**
 * The largest distance between two of the points.
 * @internal
 */
export function spanOf(pts: readonly Vector3[]): number {
    let s = 0;
    for (const p of pts) for (const q of pts) s = Math.max(s, p.distanceTo(q));
    return s;
}

/**
 * The distance from `p` to the segment `a b`.
 * @internal
 */
export function segDistance(p: Vector3, a: Vector3, b: Vector3): number {
    // `Vector3` arithmetic written out (same order, same bits), without its clones.
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const l2 = abx * abx + aby * aby + abz * abz;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l2)) : 0;
    const dx = p.x - (a.x + abx * t), dy = p.y - (a.y + aby * t), dz = p.z - (a.z + abz * t);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * {@link segDistance} in a plane: the same arithmetic with `z = 0`.
 * @internal
 */
export function segDistance2(p: readonly [number, number], a: readonly [number, number], b: readonly [number, number]): number {
    const abx = b[0] - a[0], aby = b[1] - a[1];
    const l2 = abx * abx + aby * aby;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / l2)) : 0;
    const dx = p[0] - (a[0] + abx * t), dy = p[1] - (a[1] + aby * t);
    return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Does the curve lie within `tol` of its start (its ends and seven points
 * between)? Then it is a point: where a curve passes through a corner of
 * a face, the clip's two cuts at the corner differ by rounding and leave
 * a stretch a few ulps long between them.
 * @internal
 */
export function pointLike(point: (s: number) => Vector3, tol: number): boolean {
    const p0 = point(0);
    for (let i = 1; i <= 8; i++) if (!(point(i / 8).distanceTo(p0) <= tol)) return false;
    return true;
}
