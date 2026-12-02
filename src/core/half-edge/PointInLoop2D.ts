import { orient2dXY } from '../math/ExactPredicates';

/**
 * Shared 2D point-in-polygon predicate used by hole-routing containment
 * (`HalfEdgeMesh.pointInFaceTrimmed`) and validator invariants
 * (`MeshValidator` — inner loops lie inside outer loops).
 *
 * Even-odd ray cast along +x with the half-open comparison
 * `(yi > py) !== (yj > py)`. This rule treats a vertex that lies
 * exactly on the ray as "below" from one segment's perspective and
 * "above" from the next's, which collapses to one crossing per shared
 * vertex and prevents double-counting.
 *
 * Exact. Whether an edge crosses the ray
 * to the right of the point is the sign of `orient2d(edge start, edge
 * end, point)` against the edge's direction in y, from the adaptive
 * predicate: decided for the coordinates as given, with no rounded
 * crossing abscissa. The division `xi + (xj − xi)(py − yi)/(yj − yi)`
 * this replaced misclassified points within a few ulps of an edge
 * (`PointInLoop2D.test.ts`, checked against a BigInt oracle). A point
 * exactly on an edge counts no crossing for that edge, as before.
 *
 * Arcs: this utility operates on pure polylines. Callers with arc
 * boundary edges densify each arc into a chord-bounded sample run
 * before calling (see `tessellateArcAdaptive` in `ArcMath.ts`). The
 * sample spacing upper-bounds the worst-case misclassification region
 * to the tessellation's chord deviation.
 * @internal
 */

export type Point2D = readonly [number, number];

/**
 * Does the edge `(xi, yi) → (xj, yj)`, which straddles the line `y = py`
 * by the half-open rule, cross it strictly to the right of `px`? The
 * crossing's offset from `px` is `orient2d(i, j, p) / (yj − yi)`, so it
 * is right of `px` exactly when that orientation is non-zero and has the
 * sign of `yj − yi` (`yj > py` for a straddling edge).
 */
function crossesRight(xi: number, yi: number, xj: number, yj: number, px: number, py: number): boolean {
    const o = orient2dXY(xi, yi, xj, yj, px, py);
    return o !== 0 && (o > 0) === (yj > py);
}

/**
 * Is point (px, py) inside the closed polygon `poly`?
 *
 * @param px - Query x.
 * @param py - Query y.
 * @param poly - Polygon vertices in order (either winding). Must be
 *   at least 3 points. The closing edge from the last point back to
 *   the first is implied.
 * @returns `true` if strictly inside by even-odd rule, `false` if
 *   outside. A point exactly on an edge counts no crossing for that
 *   edge, so it reads inside or outside by the polygon's other edges
 *   (decided exactly, the same way every time); callers that care about
 *   boundary membership should test it separately.
 * @internal
 */
export function pointInLoop2D(
    px: number,
    py: number,
    poly: ReadonlyArray<Point2D>,
): boolean {
    if (poly.length < 3) return false;

    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        // Indexed, not destructured: a destructure walks the tuple's
        // iterator, and the imprint's containment reads this per sample.
        const pi = poly[i], pj = poly[j];
        const xi = pi[0], yi = pi[1], xj = pj[0], yj = pj[1];
        if ((yi > py) !== (yj > py) && crossesRight(xi, yi, xj, yj, px, py)) {
            inside = !inside;
        }
    }
    return inside;
}

/**
 * {@link pointInLoop2D} over 3D points, projected by DROPPING one
 * coordinate axis — the allocation-free form for per-mousemove callers
 * (`raycastFace`'s planar branch), which cannot afford a `Point2D` tuple
 * per boundary sample per face per frame.
 *
 * Same even-odd ray cast, same half-open comparison, so the shared-vertex
 * and adjacent-polygon behavior is identical to {@link pointInLoop2D}:
 * two loops sharing an edge classify a point on that edge into exactly one
 * of them as long as both are projected with the same `dropAxis`.
 *
 * Dropping the axis along which the loop's plane normal is LARGEST is the
 * classic well-conditioned choice: that projection is an affine bijection
 * of the plane with the least foreshortening, and point-in-polygon is
 * invariant under affine bijections (either orientation — even-odd does
 * not care about winding).
 *
 * @param pa - Query coordinate on the first kept axis.
 * @param pb - Query coordinate on the second kept axis.
 * @param points - Loop points in order (either winding); the closing edge
 *        is implied. A repeated closing point is harmless (a zero-length
 *        edge never satisfies the half-open comparison).
 * @param dropAxis - 0 drops x (keeps y, z); 1 drops y (keeps z, x);
 *        2 drops z (keeps x, y).
 * @internal
 */
export function pointInLoopDropAxis(
    pa: number,
    pb: number,
    points: ReadonlyArray<{ readonly x: number; readonly y: number; readonly z: number }>,
    dropAxis: 0 | 1 | 2,
): boolean {
    const n = points.length;
    if (n < 3) return false;
    let inside = false;
    const pLast = points[n - 1];
    let aj = dropAxis === 0 ? pLast.y : dropAxis === 1 ? pLast.z : pLast.x;
    let bj = dropAxis === 0 ? pLast.z : dropAxis === 1 ? pLast.x : pLast.y;
    for (let i = 0; i < n; i++) {
        const pi = points[i];
        const ai = dropAxis === 0 ? pi.y : dropAxis === 1 ? pi.z : pi.x;
        const bi = dropAxis === 0 ? pi.z : dropAxis === 1 ? pi.x : pi.y;
        if ((bi > pb) !== (bj > pb) && crossesRight(ai, bi, aj, bj, pa, pb)) {
            inside = !inside;
        }
        aj = ai; bj = bi;
    }
    return inside;
}

/**
 * A 2D polygon's bounds, for {@link pointInBoundedLoop2D}.
 * @internal
 */
export interface Box2D { minX: number; maxX: number; minY: number; maxY: number }

/** @internal */
export function bounds2D(poly: ReadonlyArray<Point2D>): Box2D {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of poly) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }
    return { minX, maxX, minY, maxY };
}

/**
 * {@link pointInLoop2D}, answered without the walk off the polygon's
 * bounds `box`: there the cast counts no crossing (beside, above or below
 * it) or every crossing in pairs (to its left), so it says outside. For a
 * polygon read by many points (a face with thousands of edges, ABC 00066881).
 * @internal
 */
export function pointInBoundedLoop2D(px: number, py: number, poly: ReadonlyArray<Point2D>, box: Box2D): boolean {
    if (px < box.minX || px > box.maxX || py < box.minY || py >= box.maxY) return false;
    return pointInLoop2D(px, py, poly);
}
