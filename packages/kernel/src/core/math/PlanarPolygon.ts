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
 *   a point in a polygon in the plane; {@link insideLongRingUv} the same
 *   test with the ring's edges binned, for many points of a long ring.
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

/** A ring's edges binned by the `v` they span: bin `k` lists every edge whose `v` span meets it (compressed rows). */
type RingBins = { lo: number; hi: number; scale: number; start: Int32Array; edges: Int32Array } | null;

const ringBins = new WeakMap<readonly Pair[], RingBins>();

/** `null` for a ring with a coordinate that is not finite, which the plain test reads. */
function binRing(ring: readonly Pair[]): RingBins {
    let lo = Infinity, hi = -Infinity;
    for (const [u, v] of ring) {
        if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
        lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
    const n = Math.max(1, Math.min(4096, ring.length >> 2)), scale = hi > lo ? n / (hi - lo) : 0;
    const bin = (v: number): number => Math.min(n - 1, Math.max(0, Math.floor((v - lo) * scale)));
    const start = new Int32Array(n + 1);
    const span = (i: number): [number, number] => {
        const a = ring[i][1], b = ring[i === 0 ? ring.length - 1 : i - 1][1];
        return [bin(Math.min(a, b)), bin(Math.max(a, b))];
    };
    for (let i = 0; i < ring.length; i++) { const [k0, k1] = span(i); for (let k = k0; k <= k1; k++) start[k + 1]++; }
    for (let k = 0; k < n; k++) start[k + 1] += start[k];
    const edges = new Int32Array(start[n]), fill = start.slice(0, n);
    for (let i = 0; i < ring.length; i++) { const [k0, k1] = span(i); for (let k = k0; k <= k1; k++) edges[fill[k]++] = i; }
    return { lo, hi, scale, start, edges };
}

/**
 * {@link insideRingUv}, with the answer to the bit, for many points of a
 * long ring that does not change once asked: the ring's edges are binned
 * once by the `v` they span, and a point reads only the edges of its bin.
 * The crossing test counts an edge only where `v` lies within its span,
 * and every such edge is in the point's bin; a point outside the ring's
 * `v` range crosses none. A thread's trimmed patch has rings of thousands
 * of points, each asked of every sample of every curve clipped to it (ABC
 * 00069097: a push's union spent a third of its time here).
 * @internal
 */
export function insideLongRingUv(u: number, v: number, ring: readonly Pair[]): boolean {
    if (ring.length < 64) return insideRingUv(u, v, ring);
    let b = ringBins.get(ring);
    if (b === undefined) ringBins.set(ring, (b = binRing(ring)));
    if (b === null) return insideRingUv(u, v, ring);
    if (!(v >= b.lo && v <= b.hi)) return false;
    const k = Math.min(b.start.length - 2, Math.max(0, Math.floor((v - b.lo) * b.scale)));
    let inside = false;
    for (let e = b.start[k]; e < b.start[k + 1]; e++) {
        const i = b.edges[e], j = i === 0 ? ring.length - 1 : i - 1;
        const [ui, vi] = ring[i];
        const [uj, vj] = ring[j];
        if ((vi > v) !== (vj > v) && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) inside = !inside;
    }
    return inside;
}
