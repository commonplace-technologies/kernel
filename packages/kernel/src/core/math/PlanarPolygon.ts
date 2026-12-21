/**
 * The area and normal of a closed polygon given by its corners in order:
 * one copy of the sums that files across the kernel had each written out.
 *
 * - {@link newellVector}: Newell's method, the vector sum of the cross
 *   products of the polygon's edges taken pairwise against the coordinate
 *   planes. It is twice the polygon's vector area: its direction is the
 *   polygon's normal by the right-hand rule, its length twice the area,
 *   and it stays well defined for a polygon that is not quite flat or has
 *   collinear corners.
 * - {@link shoelaceArea} / {@link shoelaceAreaUv}: the shoelace formula
 *   (Gauss's area formula) in the plane, positive for a counter-clockwise
 *   polygon.
 * - {@link insideRingUv}: the crossing-number test (the even-odd rule) for
 *   a point in a polygon in the plane.
 *
 * Every function sums in the same order as the copies it replaced, so a
 * caller gets the same value to the bit.
 * @internal
 */
import { Vector3 } from './linear';
import { hypot3 } from './hypot';

/** A point in space, read only. */
type XYZ = { readonly x: number; readonly y: number; readonly z: number };

/** A point in the plane, read only. */
type XY = { readonly x: number; readonly y: number };

/** A point in the plane as a pair, such as a `(u, v)` in a surface's domain. */
type Pair = readonly [number, number] | readonly number[];

/**
 * Newell's vector of the closed polygon `points`: twice its vector area,
 * not normalized. Zero for fewer than three points or a polygon with no
 * area.
 * @internal
 */
export function newellVector(points: readonly XYZ[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n;
}

/**
 * The unit normal, by Newell's method, of the closed polygon whose corners
 * are the points `loop` indexes in the flat coordinate array `p` (three
 * numbers a point). A polygon with no area gives the zero vector.
 * @internal
 */
export function newellUnitIndexed(p: Float64Array, loop: readonly number[]): [number, number, number] {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < loop.length; k++) {
        const a = loop[k] * 3, b = loop[(k + 1) % loop.length] * 3;
        x += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
        y += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
        z += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
    }
    const l = hypot3(x, y, z) || 1;
    return [x / l, y / l, z / l];
}

/**
 * The signed area of the closed polygon `points` by the shoelace formula:
 * positive when it runs counter-clockwise.
 * @internal
 */
export function shoelaceArea(points: readonly XY[]): number {
    let a = 0;
    for (let i = 0; i < points.length; i++) {
        const p = points[i], q = points[(i + 1) % points.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
}

/**
 * {@link shoelaceArea} for a polygon given as pairs, such as a ring in a
 * surface's `(u, v)` domain.
 * @internal
 */
export function shoelaceAreaUv(ring: readonly Pair[]): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        a += p[0] * q[1] - q[0] * p[1];
    }
    return a / 2;
}

/**
 * Is `(u, v)` inside `ring` by the crossing-number test (the even-odd
 * rule)? A ray from the point toward +u crosses the ring an odd number of
 * times when the point is inside.
 * @internal
 */
export function insideRingUv(u: number, v: number, ring: readonly Pair[]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ui, vi] = ring[i];
        const [uj, vj] = ring[j];
        if ((vi > v) !== (vj > v) && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) inside = !inside;
    }
    return inside;
}
