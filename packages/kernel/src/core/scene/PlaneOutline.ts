/**
 * Outlines of a flat face seen along its normal: the plane's axes, and
 * whether two of them cross, turn alike or come near (`OffsetPastEvent`).
 * @internal
 */
import { Vector3 } from '../math/linear';
import { hypot2 } from '../math/hypot';

/**
 * Two unit vectors across `n`.
 * @internal
 */
export function planeFrame(n: Vector3): [Vector3, Vector3] {
    const u = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.addScaledVector(n, -u.dot(n)).normalize();
    return [u, n.clone().cross(u)];
}

/**
 * A point of the plane, along its two axes.
 * @internal
 */
export type P = readonly [number, number];

/**
 * Whether `far`, seen along `n`, is a simple polygon turning the same way as `near`.
 * @internal
 */
export function outlineKeepsItsTurn(near: readonly Vector3[], far: readonly Vector3[], n: Vector3, tol: number): boolean {
    if (far.length < 3) return false;
    const [u, w] = planeFrame(n);
    const flat = (ps: readonly Vector3[]): P[] => ps.map((p) => [p.dot(u), p.dot(w)] as const);
    const area = (ps: readonly P[]) => ps.reduce((s, [x, y], i) => s + x * ps[(i + 1) % ps.length][1] - ps[(i + 1) % ps.length][0] * y, 0) / 2;
    const [a, b] = [flat(near), flat(far)];
    const [an, bn] = [area(a), area(b)];
    if (Math.sign(an) !== Math.sign(bn) || Math.abs(bn) <= tol * tol) return false;
    const k = b.length;
    for (let i = 0; i < k; i++) {
        for (let j = i + 2; j < k; j++) {
            if (i === 0 && j === k - 1) continue;
            if (segmentsMeet(b[i], b[(i + 1) % k], b[j], b[(j + 1) % k])) return false;
        }
    }
    return true;
}

/**
 * Whether two segments in one plane meet.
 * @internal
 */
export function segmentsMeet(p: P, q: P, r: P, s: P): boolean {
    const o = (a: P, b: P, c: P) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    // Two pieces of one straight run are on each other's line, and meet only where their extents do.
    const apart = [0, 1].some((k) => Math.max(p[k], q[k]) < Math.min(r[k], s[k]) || Math.max(r[k], s[k]) < Math.min(p[k], q[k]));
    return !apart && o(r, s, p) * o(r, s, q) <= 0 && o(p, q, r) * o(p, q, s) <= 0;
}

/**
 * How far `q` lies from the segment `a` to `b`, in one plane.
 * @internal
 */
export function distanceToSegment(q: P, a: P, b: P): number {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len = dx * dx + dy * dy;
    const t = len > 0 ? Math.min(1, Math.max(0, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len)) : 0;
    return hypot2(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy);
}
