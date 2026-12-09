/**
 * PlanarFaceRaycast — ray ∩ a planar face's TRUE trimmed region.
 *
 * `raycastFace`'s planar branch used to be a triangle fan over the face's
 * corner vertices from `vertices[0]`. A corner fan answers "did the ray hit
 * the fan?", which equals "did the ray hit the face?" only for a convex,
 * straight-edged, hole-free polygon. Three defects followed, all reproduced
 * on main (2026-09-20):
 *
 *  1. **Curved boundary edges were ignored when n ≥ 3.** On a pac-man face
 *     (two straight lips + a 330° arc) the fan is the sliver triangle
 *     between the lips — the MOUTH, which is outside the face — so the body
 *     was unpickable and the mouth reported on-face.
 *  2. **Inner loops were ignored.** A cursor inside a window picked the
 *     holed wall, and beat the pane face sitting in the hole.
 *  3. **Concave polygons were wrong.** A fan from a convex corner of an
 *     L-shape sweeps across the notch; which corners misbehave depends on
 *     where the loop happens to start, so the same face picked differently
 *     depending on authoring order.
 *
 * The fix is the classical one, and reuses the kernel's own containment
 * machinery rather than a second triangulation: intersect the ray with the
 * face's PLANE, then run the same even-odd point-in-loop test
 * `pointInFaceTrimmed`'s planar branch runs — outer loop with every curved
 * edge densified (`tessellateHalfEdge`, all curve kinds), minus every inner
 * loop. It is exact for concave loops by construction, and it subsumes the
 * monogon (disc) and digon (lens / half-disc) special cases: their plane
 * comes from the Newell normal of the DENSIFIED boundary, which exists even
 * when there are fewer than three corners.
 *
 * Why not call `pointInFaceTrimmedTriState` directly: (a) it needs a mesh
 * handle `raycastFace`'s eight call sites do not pass; (b) it is a
 * TOPOLOGY predicate with topology tolerances — every corner within `1e-6`
 * of the Newell plane or the answer is `'outside'` — so a face a user has
 * nudged a hair out of flat would become unpickable, where a pick wants the
 * kernel's own "this is one planar face" band; (c) it densifies arcs to a
 * `1e-5` chord budget and allocates a `Vector3` per corner per call, on a
 * path that runs per face per mousemove. Same algorithm, same
 * `PointInLoop2D` crossing rule, pick-appropriate budget and zero
 * allocation for straight-edged faces.
 */
import { Vector3, type Ray } from '../math/linear';
import { rayTriangle } from '../math/PinnedThreeMath';
import { isArc } from './EdgeCurve';
import { ellipseMajorRadius } from '../math/EllipseMath';
import { tessellateHalfEdge } from './EdgeTessellation';
import { MAX_BOUNDARY_WALK_STEPS } from './FaceBounds';
import { pointInLoopDropAxis } from './PointInLoop2D';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import { getPlanarityRel } from './useExactTopology';
import { planarityBand, degenerateAreaFloorSq, RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { PATH_NORMAL_AREA_CALIBRATION } from './FaceDetection';
import { ARC_RAYCAST_DEVIATION_FLOOR, ARC_RAYCAST_DEVIATION_REL } from '../math/tolerances/halfEdge';
import { deviationOf } from './RenderDeviation';
import { hypot3 } from '../math/hypot';

/**
 * Chord-deviation budget for densifying a curved boundary edge for a pick.
 * Tighter than the render deviation (1e-3 of the radius) so the polyline
 * tracks the rim closely enough that a ray aimed near the rim of a small
 * disk is classified by the curve and not by its chord. The budget is
 * `radius · 1e-4` at every scale, so the sample count does not depend
 * on the arc's size.
 * @internal
 */
export function arcRaycastDeviation(radius: number): number {
    // ADR-083: the 1e-9 floor is a zero sentinel (a zero budget would subdivide without bound).
    return Math.max(radius * ARC_RAYCAST_DEVIATION_REL, ARC_RAYCAST_DEVIATION_FLOOR);
}

/**
 * The pick densification budget for one boundary half-edge: an arc reads
 * its radius; a Bezier reads half its control-hull diagonal (the radius of
 * the region it can occupy — NOT its chord, which is zero for a closed
 * curve and would drive adaptive subdivision without bound); anything else
 * takes its own render deviation.
 */
function pickDeviation(he: HalfEdge): number {
    const c = he.curve;
    if (isArc(c)) return arcRaycastDeviation(c.radius);
    // ADR-107 — an ellipse reads its major radius.
    if (c.type === 'ellipse') return arcRaycastDeviation(ellipseMajorRadius(c));
    if ('controls' in c && c.controls.length > 0) {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (const p of c.controls) {
            if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
            if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
        }
        const halfDiag = hypot3(maxX - minX, maxY - minY, maxZ - minZ) / 2;
        if (halfDiag > 0) return arcRaycastDeviation(halfDiag);
    }
    return deviationOf(he);
}

/**
 * How flat a face must be for the plane-intersection answer to be THE
 * answer:
 *
 *  - `'kernel-band'` — the kernel's own authority for "this loop is one
 *    planar face": `planarityBand(extent, getPlanarityRel())` (ADR-083
 *    Family 1). A descriptor-less n-gon is planar by that authority, and its mean plane is the best surface there is to hit.
 *  - `'strict'` — `RESIDUAL_REL · extent`, the containment family's own
 *    answer to "how far off a surface may a point sit and still be ON it"
 *    (it reproduces the historical `1e-6` at unit face extent and scales
 *    with the face — ADR-083 D1/D2, operand-first). For rail-carrying
 *    quads, which DO have a better surface when they are not flat (the
 *    ruled strip tracks the twist), so only a quad whose corners are on
 *    its plane in that sense should take the plane.
 * @internal
 */
export type PlanarRaycastBand = 'kernel-band' | 'strict';

/**
 * - `'hit'` — the ray meets the trimmed region; `out` holds the point.
 * - `'miss'` — the face is planar and the ray does not meet its trimmed
 *   region (misses the plane, behind the origin, outside the outer loop,
 *   or inside a hole). Definitive.
 * - `'not-planar'` — this routine cannot speak for the face (boundary not
 *   within the band of one plane, degenerate / zero-area boundary, corrupt
 *   loop). The caller falls back; nothing was written to `out`.
 * - `'curved'` — returned only when the caller passed `deferCurved` and it
 *   answered `true`: the answer depends on a curved boundary edge (of the
 *   outer loop, or of a hole the plane hit falls inside the outer loop of),
 *   so the caller asks the exact pick instead of this routine's densified
 *   polyline (ADR-108 K2.2). Nothing was written to `out`.
 * @internal
 */
export type PlanarRaycastVerdict = 'hit' | 'miss' | 'not-planar' | 'curved';

// Module scratch. `raycastFace` is synchronous and never re-entered, and
// these hold REFERENCES to vertex positions / fresh tessellation samples
// that are read-only here, so reuse across calls is safe.
const OUTER: Vector3[] = [];
const HOLE: Vector3[] = [];
const HIT = new Vector3();

/** Outcome of {@link collectLoop}. */
type Collected = 'corrupt' | 'ok' | 'curved';

/** A half-edge that is plain polygon boundary: straight (a face loop carries no slit, ADR-109 phase 4). */
function isStraightBoundary(h: HalfEdge): boolean {
    return !h.curve || h.curve.type === 'line';
}

/**
 * Walk one boundary loop into `into` as an ordered polyline: each half-edge
 * contributes its interior samples (curved edges only) and its destination.
 * Bounded.
 * `defer` (when given, and `true` at the first curved edge) stops the walk
 * there with `'curved'`, before anything is densified.
 */
function collectLoop(
    start: HalfEdge,
    into: Vector3[],
    defer?: () => boolean,
): Collected {
    into.length = 0;
    let h: HalfEdge = start;
    let steps = 0;
    do {
        if (h.curve && h.curve.type !== 'line') {
            if (defer && defer()) return 'curved';
            // Origin → destination inclusive, direction already resolved
            // (and a self-loop walked forward as a closed ring). The
            // leading sample is the previous edge's destination.
            const samples = tessellateHalfEdge(h, pickDeviation(h));
            if (samples.length === 1) into.push(samples[0]);
            for (let i = 1; i < samples.length; i++) into.push(samples[i]);
        } else {
            into.push(h.vertex.position);
        }
        if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return 'corrupt';
        h = h.next;
    } while (h !== start);
    return 'ok';
}

/**
 * Intersect `ray` with the trimmed region of a PLANAR face: outer loop with
 * curved edges densified, minus inner loops, concave-correct.
 *
 * Two-sided (a ray from behind the face hits it), and a ray starting
 * exactly on the plane hits at `t = 0` — both matching the
 * `rayTriangle(ray, …, backfaceCulling = false, …)` contract this
 * replaces, which the wall-depth callers (`Shell`, `SubRegionExtrude`,
 * `OffsetPlan`) rely on.
 *
 * Allocation-free when every boundary edge is straight.
 *
 * @param face - The face. `face.outerLoop` is walked directly (bounded);
 *        when absent (a test stub) `vertices` stands in as a straight-edged,
 *        hole-free boundary.
 * @param vertices - The caller's outer-loop vertices.
 * @param ray - The ray, in the face's coordinate space.
 * @param out - Receives the hit point on `'hit'`; untouched otherwise.
 * @param band - See {@link PlanarRaycastBand}.
 * @param deferCurved - ADR-108 K2.2. Asked at most once, at the first
 *        curved boundary edge the answer would depend on; `true` makes this
 *        routine return `'curved'` (the caller has an exact pick for it)
 *        instead of densifying. A straight-edged face never asks, so its
 *        cost is unchanged.
 * @internal
 */
export function raycastPlanarTrimmedFace(
    face: Face,
    vertices: readonly Vertex[],
    ray: Ray,
    out: Vector3,
    band: PlanarRaycastBand,
    deferCurved?: () => boolean,
): PlanarRaycastVerdict {
    // Ask the caller once; a second curved edge reuses the answer.
    let deferAnswer: boolean | undefined;
    const defer = deferCurved ? () => (deferAnswer ??= deferCurved()) : undefined;
    const holes = face.innerLoops ? face.innerLoops.length : 0;
    const start = face.outerLoop;

    // A straight-edged, hole-free triangle IS its own corner fan: keep the
    // single Möller–Trumbore test, ahead of any loop collection (triangle
    // soups are the large-model hot case, and a triangle is planar by
    // definition). Three straight, unlabeled half-edges that close.
    if (vertices.length === 3 && holes === 0 && start) {
        const h1 = start.next;
        const h2 = h1 ? h1.next : null;
        if (
            h1 && h2 && h2.next === start &&
            isStraightBoundary(start) && isStraightBoundary(h1) && isStraightBoundary(h2)
        ) {
            if (!rayTriangle(
                ray, vertices[0].position, vertices[1].position, vertices[2].position, false, HIT,
            )) return 'miss';
            out.copy(HIT);
            return 'hit';
        }
    }

    const pts = OUTER;
    if (start) {
        const c = collectLoop(start, pts, defer);
        if (c === 'corrupt') return 'not-planar';
        if (c === 'curved') return 'curved';
    } else {
        pts.length = 0;
        for (let i = 0; i < vertices.length; i++) pts.push(vertices[i].position);
    }
    const n = pts.length;
    if (n < 3) return 'not-planar';

    // One pass: centroid, extent, and the Newell normal taken RELATIVE to
    // the first point (the textbook `(y_i − y_j)(z_i + z_j)` sum loses
    // digits to the `+` when the face sits far from the origin).
    const p0 = pts[0];
    let sx = 0, sy = 0, sz = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let nx = 0, ny = 0, nz = 0;
    let ax = pts[n - 1].x - p0.x, ay = pts[n - 1].y - p0.y, az = pts[n - 1].z - p0.z;
    for (let i = 0; i < n; i++) {
        const p = pts[i];
        sx += p.x; sy += p.y; sz += p.z;
        if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
        if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
        const bx = p.x - p0.x, by = p.y - p0.y, bz = p.z - p0.z;
        nx += (ay - by) * (az + bz);
        ny += (az - bz) * (ax + bx);
        nz += (ax - bx) * (ay + by);
        ax = bx; ay = by; az = bz;
    }
    // (`Math.sqrt`, not `Math.hypot` — the latter is markedly slower in V8
    // and this runs per face per mousemove.)
    const ex = maxX - minX, ey = maxY - minY, ez = maxZ - minZ;
    const extent = Math.sqrt(ex * ex + ey * ey + ez * ez);
    const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
    // |N|² = (2·area)², an [L⁴] quantity: the same scale-relative floor,
    // on the same calibration, `computePathNormal` gives up at (ADR-083 D1).
    if (
        !(extent > 0) ||
        !(nLen * nLen > degenerateAreaFloorSq(extent, PATH_NORMAL_AREA_CALIBRATION.rel))
    ) return 'not-planar';
    nx /= nLen; ny /= nLen; nz /= nLen;
    const cx = sx / n, cy = sy / n, cz = sz / n;

    // Is the boundary within the band of ONE plane?
    const tol = band === 'strict'
        ? RESIDUAL_REL * extent
        : planarityBand(extent, getPlanarityRel());
    for (let i = 0; i < n; i++) {
        const p = pts[i];
        const d = (p.x - cx) * nx + (p.y - cy) * ny + (p.z - cz) * nz;
        if (d > tol || d < -tol) return 'not-planar';
    }

    // Ray ∩ plane.
    const o = ray.origin, dir = ray.direction;
    const denom = dir.x * nx + dir.y * ny + dir.z * nz;
    if (denom === 0) return 'miss'; // parallel — `rayTriangle` parity
    const t = ((cx - o.x) * nx + (cy - o.y) * ny + (cz - o.z) * nz) / denom;
    if (!(t >= 0)) return 'miss'; // behind the origin (or NaN)
    const hx = o.x + dir.x * t, hy = o.y + dir.y * t, hz = o.z + dir.z * t;

    // Project by dropping the normal's dominant axis, then even-odd.
    const anx = Math.abs(nx), any = Math.abs(ny), anz = Math.abs(nz);
    const drop: 0 | 1 | 2 = anx >= any && anx >= anz ? 0 : any >= anz ? 1 : 2;
    const pa = drop === 0 ? hy : drop === 1 ? hz : hx;
    const pb = drop === 0 ? hz : drop === 1 ? hx : hy;
    if (!pointInLoopDropAxis(pa, pb, pts, drop)) return 'miss';

    // Trim by inner loops: a hit inside any hole is a miss. A hole that
    // cannot be read (corrupt walk, fewer than 3 points) is skipped — a
    // pick prefers the recall of `'indeterminate' ⇒ inside`.
    for (let li = 0; li < holes; li++) {
        const inner = face.innerLoops[li];
        if (!inner) continue;
        const c = collectLoop(inner, HOLE, defer);
        if (c === 'curved') return 'curved';
        if (c === 'corrupt') continue;
        if (HOLE.length < 3) continue;
        if (pointInLoopDropAxis(pa, pb, HOLE, drop)) return 'miss';
    }

    out.set(hx, hy, hz);
    return 'hit';
}
