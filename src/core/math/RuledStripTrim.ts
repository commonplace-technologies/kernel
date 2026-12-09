/**
 * Trimmed-strip triangulation in `(u, v)` parameter
 * space for the BSP tessellation gateway.
 *
 * A ruled (or developable-bezier) face is a bilinear strip
 * `S(u, v) = (1 − v)·A(u) + v·B(1 − u)` over the unit parameter
 * square. `pushRuledStripFace` used to tessellate the FULL square as
 * an `N × 1` grid of rail-to-rail cells, which silently filled in any
 * inner loop (window / hole) the face carried — the silent-hole-fill
 * bug that an earlier change policy-rejected. This module supplies the missing
 * piece: a triangulation of the unit square MINUS a set of hole rings,
 * at a `u`-density that matches the untrimmed grid exactly.
 *
 * **The two-stage shape (topology, then density).** Getting both the
 * hole topology and the chord budget right at once is what makes a
 * naive approach fail:
 *
 *  1. **Topology** — `earcut` over the unit square with each hole
 *     passed as a hole ring (the exact mechanism `pushPlanarFace`
 *     already uses for planar holes). This is the only step that has
 *     to reason about "square minus holes", and `earcut` already
 *     solves it (bridge insertion + ear clipping).
 *  2. **Density** — every triangle `earcut` produces is then clipped
 *     against the `u`-grid of the untrimmed strip, so no emitted
 *     triangle spans more than one grid column. Because the surface is
 *     EXACTLY linear in `v` (straight rulings) and curved only in `u`,
 *     the chord error of a `(u, v)` triangle is governed solely by its
 *     `u`-extent — so bounding that extent by the untrimmed grid's
 *     spacing `Δu` reproduces the untrimmed chord-error budget
 *     term-for-term. Stage 1 alone would emit triangles spanning the
 *     whole `u` domain (chord error ≈ the rail's sagitta); 4-way
 *     recursive subdivision would fix the chord error but multiply the
 *     triangle count by `O(Δu⁻²)` instead of `O(Δu⁻¹)`.
 *
 * **Crack-freeness.** Clipping is per-triangle, so two triangles that
 * shared an edge before clipping must be split at bitwise-identical
 * points afterwards or the strip develops T-junctions. Two properties
 * guarantee that: the clip abscissa is the grid value itself (never a
 * recomputed near-miss), and the interpolation along an edge is done
 * with the edge's two endpoints in a CANONICAL order
 * ({@link canonicalOrder}), so an edge visited in opposite directions
 * by its two incident triangles still yields the same crossing point.
 * Fan-triangulating each clipped (convex) piece adds interior
 * diagonals only, never new boundary points.
 *
 * That argument covers triangles that SHARED an edge before clipping.
 * Stage 1.5 ({@link splitCoarseAtRingVertices}) covers the pair that
 * did not: `earcut` may run a triangle edge straight through a hole
 * ring vertex — which two windows at the same sill and head height make
 * routine — and column clipping cannot repair it, because a ring corner
 * does not sit on a grid abscissa.
 *
 * **Columns first.** The two-stage shape above is right
 * but expensive: `earcut` fans a hole ring out to the square's corners,
 * so its coarse triangles span the whole `u` domain and stage 2 clips
 * each into every column. `triangulateTrimmedByColumn`
 * (`./RuledStripColumnTrim.ts`) reverses
 * the order — split the domain into columns, then earcut each column's
 * share — so a column clear of every ring stays two triangles. The BSP
 * gateway uses it; the render path still uses the clip-based
 * {@link triangulateTrimmedUnitSquare}, which is also its fallback.
 *
 * The module is deliberately pure `(u, v)` geometry — no mesh, no
 * `Vector3`, no rail sampling — so the hole-exclusion, area-
 * conservation and crack-freeness contracts can be unit-tested
 * without a kernel fixture. The gateway maps the output through the
 * rail sampler.
 *
 * @see ../bsp/TessellationGateway.ts
 */

import earcut from 'earcut';
import { TOLERANCES } from './KernelTolerances';
import { FLOAT64_EPSILON, PARAM_RESOLUTION, UNIT_ZERO } from './tolerances/basis';
import { UV_SLIVER_AREA_MIN } from './tolerances/math';
import { hypot2, hypot3 } from './hypot';

/** A point in the face's `(u, v)` parameter domain.
 * @internal */
export type UvPoint = readonly [number, number];

/** A triangle in the face's `(u, v)` parameter domain.
 * @internal */
export interface UvTriangle {
    readonly a: UvPoint;
    readonly b: UvPoint;
    readonly c: UvPoint;
}

/**
 * Parameter-space area below which a candidate triangle is dropped as
 * a sliver. The unit square has area 1, so this is a relative
 * threshold: `1e-14` is ~100× double-precision noise on unit-scale
 * coordinates and ~7 orders of magnitude below the smallest
 * meaningful cell (`Δu · Δv` at the density cap is ≈ 1.5e-2).
 *
 * Slivers arise legitimately — a hole ring that grazes a rail
 * (`v → 0` or `v → 1`) or a grid line produces degenerate clipped
 * pieces — and dropping them here mirrors what the 3D emitters do
 * with `TOLERANCES.zeroVectorLength`.
 * @internal
 */
export const UV_SLIVER_AREA = UV_SLIVER_AREA_MIN;

/** Parameter slack for a rim's column (and row) split: a crossing this
 * close to a rim sample is already represented by it. Shared by the
 * compose converter, the host-patch frame and the cell rim split.
 * @internal */
export const COLUMN_CROSSING_EPS = PARAM_RESOLUTION;

/** Coordinate distance below which two `(u, v)` points are the same
 * point for de-duplication purposes.
 * @internal
 */
export const UV_SAME_POINT = UNIT_ZERO;

/**
 * Perpendicular distance below which a ring vertex counts as lying ON a
 * coarse triangle's edge, for the stage-1.5 T-junction repair
 * ({@link splitCoarseAtRingVertices}).
 *
 * Deliberately at the noise floor rather than a generous band: the
 * configuration this repairs is EXACT collinearity (two windows at the
 * same sill and head height put four ring corners on one horizontal
 * line, and `earcut` is free to run a triangle edge straight along it),
 * and a wider band would start re-triangulating honestly-distinct
 * geometry. A ring vertex further off the edge than this is a
 * near-miss whose gap is below the assembler's weld tolerance anyway.
 */
const UV_ON_EDGE = UNIT_ZERO;

/**
 * Triangulate the unit `(u, v)` square minus `holes`, emitting no
 * triangle whose `u`-extent spans more than one `uGrid` column.
 *
 * @param holes Hole rings in `(u, v)`, each a closed ring given as an
 *        open vertex list (no repeated closing vertex required — a
 *        repeated one is dropped). Winding is irrelevant: `earcut`
 *        normalizes outer/hole winding internally, and the caller
 *        re-derives triangle orientation in 3D. Rings are expected to
 *        be pairwise disjoint and inside the square (validator rule 8e
 *        gives the kernel that guarantee); rings with fewer than 3
 *        distinct vertices or vanishing area are skipped.
 * @param uGrid Ascending `u` values spanning `[0, 1]` (`uGrid[0] === 0`,
 *        last `=== 1`) — the untrimmed strip's rail sample abscissae.
 *        Output triangles are clipped so each lies inside a single
 *        `[uGrid[k], uGrid[k + 1]]` column.
 * @param outerRing Optional domain boundary in `(u, v)`, in order.
 *        Defaults to the unit square's four corners. Pass a denser ring
 *        when the boundary is shared with neighboring faces at a finer
 *        resolution than the corners (see the body).
 * @returns Triangles covering the trimmed domain exactly once, with no
 *          T-junctions between adjacent triangles.
 * @internal
 */
export function triangulateTrimmedUnitSquare(
    holes: readonly UvPoint[][],
    uGrid: readonly number[],
    outerRing?: readonly UvPoint[],
): UvTriangle[] {
    // ── Stage 1: topology via earcut with hole rings ────────────────
    // The default outer ring is the bare unit square. A caller whose
    // domain boundary is SHARED with neighboring faces at a finer
    // resolution passes its own ring instead: `MeshGLConverter`'s
    // bilinear grid seeds all four of its borders from a per-edge index
    // cache, so its boundary has to carry every one of those samples or
    // the trimmed face T-junctions against its neighbors. Winding is
    // irrelevant (earcut normalizes it); the ring must simply enclose
    // the domain and be given in order.
    const flat: number[] = [];
    if (outerRing && outerRing.length >= 3) {
        for (const [u, v] of outerRing) flat.push(u, v);
    } else {
        flat.push(0, 0, 1, 0, 1, 1, 0, 1);
    }
    const holeStarts: number[] = [];
    const ringPoints: UvPoint[] = [];
    // A caller-supplied outer ring is a SHARED boundary too (a neighbor
    // reads every one of its points), and when it runs straight through
    // many collinear samples — a dense grid border, or a host-patch's trim
    // rim (ADR-026 4c-3a) — earcut can emit a triangle whose edge spans
    // several of them, dropping the zero-area ears in between. Stage 1.5
    // repairs that exactly as it does for hole rings, so feed it these
    // points as well. The default unit square has no such points.
    if (outerRing && outerRing.length >= 3) {
        for (const p of outerRing) ringPoints.push(p);
    }
    for (const raw of holes) {
        const ring = normalizeRing(raw);
        if (!ring) continue;
        holeStarts.push(flat.length / 2);
        for (const p of ring) {
            flat.push(p[0], p[1]);
            ringPoints.push(p);
        }
    }
    const indices = earcut(flat, holeStarts.length > 0 ? holeStarts : undefined, 2);

    const rawCoarse: UvTriangle[] = [];
    for (let i = 0; i < indices.length; i += 3) {
        const a: UvPoint = [flat[indices[i] * 2], flat[indices[i] * 2 + 1]];
        const b: UvPoint = [flat[indices[i + 1] * 2], flat[indices[i + 1] * 2 + 1]];
        const c: UvPoint = [flat[indices[i + 2] * 2], flat[indices[i + 2] * 2 + 1]];
        if (Math.abs(signedArea([a, b, c])) < UV_SLIVER_AREA) continue;
        rawCoarse.push({ a, b, c });
    }

    // ── Stage 1.5: repair T-junctions against ring vertices ────────
    const coarse = splitCoarseAtRingVertices(rawCoarse, ringPoints);

    // ── Stage 2: density via u-column clipping ─────────────────────
    const out: UvTriangle[] = [];
    for (const tri of coarse) {
        const poly = [tri.a, tri.b, tri.c];
        const uMin = Math.min(tri.a[0], tri.b[0], tri.c[0]);
        const uMax = Math.max(tri.a[0], tri.b[0], tri.c[0]);
        const kLo = columnIndex(uGrid, uMin);
        const kHi = columnIndexUpper(uGrid, uMax);
        if (kLo === kHi) {
            // Already inside one column — emit as-is (the common case
            // for the dense ring of triangles around a hole).
            out.push(tri);
            continue;
        }
        for (let k = kLo; k <= kHi; k++) {
            const piece = clipToColumn(poly, uGrid[k], uGrid[k + 1]);
            if (piece.length < 3) continue;
            // Fan-triangulate the (convex) clipped piece.
            for (let j = 1; j + 1 < piece.length; j++) {
                const t: UvTriangle = { a: piece[0], b: piece[j], c: piece[j + 1] };
                if (Math.abs(signedArea([t.a, t.b, t.c])) < UV_SLIVER_AREA) continue;
                out.push(t);
            }
        }
    }
    return out;
}

/**
 * Stage 1.5 — split any coarse triangle edge that passes THROUGH a hole
 * ring vertex, so the vertex is a corner of both incident triangles.
 *
 * **The hazard.** `earcut` triangulates by ear clipping over the input
 * vertex set; nothing stops it from emitting a triangle whose edge runs
 * along a line that other input vertices happen to sit on. That is not
 * hypothetical geometry — two windows punched at the same sill and head
 * height put four ring corners on each of two horizontal lines, and the
 * bridge-and-clip order then routinely produces a triangle spanning
 * from one window's corner clean past the next window's corner. Stage 2
 * cannot rescue it: column clipping cuts at grid abscissae, and a ring
 * corner does not sit on one. The result is a T-junction ON the hole
 * rim — the strip's crack-freeness guarantee holds between triangles
 * that shared an edge before clipping, and these two never did.
 *
 * **The repair.** Insert every such vertex into the triangle's boundary
 * and re-triangulate as a fan from the polygon's CENTROID. A triangle
 * with extra points on its edges is still convex, so a centroid fan is
 * valid, and the centroid is strictly interior so no fan triangle
 * degenerates — which a fan from a corner would, on the very edge the
 * points were inserted into. The centroid is a new interior point of
 * this triangle only; it is not on any boundary, so it cannot
 * T-junction against a neighbor.
 *
 * Triangles with nothing on their edges are passed through by
 * REFERENCE, so a configuration that never hits the hazard (any single
 * hole; holes at disjoint `v` spans) is byte-for-byte unaffected.
 * @internal
 */
export function splitCoarseAtRingVertices(
    coarse: readonly UvTriangle[],
    ringPoints: readonly UvPoint[],
): UvTriangle[] {
    if (ringPoints.length === 0) return coarse as UvTriangle[];
    const near = ringPointsNear(ringPoints);
    const out: UvTriangle[] = [];
    // Scratch for one edge's hits; a triangle with none allocates nothing
    // (most of a face's cells: this was a large share of an import's
    // garbage on NIST FTC 10).
    const hitW: UvPoint[] = [], hitT: number[] = [], byT: number[] = [];
    for (const tri of coarse) {
        let boundary: UvPoint[] | null = null;
        for (let i = 0; i < 3; i++) {
            const p = i === 0 ? tri.a : i === 1 ? tri.b : tri.c;
            const q = i === 0 ? tri.b : i === 1 ? tri.c : tri.a;
            boundary?.push(p);
            // Only the ring points in the edge's padded box can be on it,
            // read in the ring's order (the sort below is stable): the same
            // hits as reading every point, without the edges × points scan.
            hitW.length = 0; hitT.length = 0;
            near(p, q, (w) => {
                const t = edgeParameterIfOn(p, q, w);
                if (t !== null) { hitW.push(w); hitT.push(t); }
            });
            if (hitW.length === 0) continue;
            if (!boundary) {
                boundary = [];
                for (let k = 0; k <= i; k++) boundary.push(k === 0 ? tri.a : k === 1 ? tri.b : tri.c);
            }
            byT.length = 0;
            for (let k = 0; k < hitW.length; k++) byT.push(k);
            byT.sort((x, y) => hitT[x] - hitT[y] || x - y);
            for (const k of byT) {
                const w = hitW[k];
                const last = boundary[boundary.length - 1];
                if (samePoint(last, w)) continue;
                boundary.push(w);
            }
        }
        // No ring point added (every hit the corner before it): the triangle as it was.
        if (!boundary || boundary.length === 3) { out.push(tri); continue; }
        let cu = 0, cv = 0;
        for (const [u, v] of boundary) { cu += u; cv += v; }
        const centroid: UvPoint = [cu / boundary.length, cv / boundary.length];
        for (let i = 0; i < boundary.length; i++) {
            const t: UvTriangle = {
                a: centroid,
                b: boundary[i],
                c: boundary[(i + 1) % boundary.length],
            };
            if (Math.abs(signedArea([t.a, t.b, t.c])) < UV_SLIVER_AREA) continue;
            out.push(t);
        }
    }
    return out;
}

/**
 * The ring points that can lie on the edge `p → q` within
 * {@link UV_ON_EDGE} ({@link edgeParameterIfOn}), in ring order: those in
 * the edge's box padded by twice that band and some rounding. A point
 * outside it is farther than the band from every point of the edge, so
 * `edgeParameterIfOn` reads it as off. Found by `u` in a sorted index.
 */
function ringPointsNear(ringPoints: readonly UvPoint[]): (p: UvPoint, q: UvPoint, each: (w: UvPoint) => void) => void {
    const order = ringPoints.map((_, i) => i).sort((a, b) => ringPoints[a][0] - ringPoints[b][0] || a - b);
    const us = order.map((i) => ringPoints[i][0]);
    let scale = 1;
    for (const w of ringPoints) scale = Math.max(scale, Math.abs(w[0]), Math.abs(w[1]));
    const pad = 2 * UV_ON_EDGE + 64 * FLOAT64_EPSILON * scale;
    const all = (each: (w: UvPoint) => void) => { for (const w of ringPoints) each(w); };
    // Every point when an abscissa is not a number (the index cannot order it).
    if (!us.every((u) => Number.isFinite(u))) return (_p, _q, each) => all(each);
    const hits: number[] = [];
    return (p, q, each) => {
        const u0 = Math.min(p[0], q[0]) - pad, u1 = Math.max(p[0], q[0]) + pad;
        const v0 = Math.min(p[1], q[1]) - pad, v1 = Math.max(p[1], q[1]) + pad;
        if (!(u0 <= u1 && v0 <= v1)) { all(each); return; }
        let lo = 0, hi = us.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (us[m] < u0) lo = m + 1; else hi = m; }
        hits.length = 0;
        for (let k = lo; k < us.length && us[k] <= u1; k++) {
            const w = ringPoints[order[k]];
            if (w[1] >= v0 && w[1] <= v1) hits.push(order[k]);
        }
        if (hits.length > 1) hits.sort((a, b) => a - b);
        for (const i of hits) each(ringPoints[i]);
    };
}

/**
 * Is this triangle a sliver the repair above can stand in for? Its area
 * is under {@link UV_SLIVER_AREA} AND one corner is within
 * {@link UV_ON_EDGE} of the opposite side, which is exactly when
 * {@link splitCoarseAtRingVertices} will put that corner back into the
 * neighboring triangle's edge.
 *
 * The area alone is not that test. Rim samples a few millimeters apart on
 * a wall a hundred meters round make triangles whose `(u, v)` area is
 * under the threshold while their height is a thousand times
 * `UV_ON_EDGE`: dropped by area and not repaired, each left its rim
 * vertex out of one of the two faces that share it (three open edges in
 * the soup). Such a triangle is small, not degenerate, and is kept.
 * @internal
 */
export function isRepairableSliver(t: UvTriangle): boolean {
    const area = Math.abs(signedArea([t.a, t.b, t.c]));
    if (area >= UV_SLIVER_AREA) return false;
    const longest = Math.max(
        hypot2(t.b[0] - t.a[0], t.b[1] - t.a[1]),
        hypot2(t.c[0] - t.b[0], t.c[1] - t.b[1]),
        hypot2(t.a[0] - t.c[0], t.a[1] - t.c[1]),
    );
    return 2 * area <= UV_ON_EDGE * longest;
}

/**
 * The parameter of `w` along segment `p → q` when `w` lies strictly
 * between the endpoints and within {@link UV_ON_EDGE} of the segment;
 * `null` otherwise (including at either endpoint, which is already a
 * shared corner).
 * @internal
 */
export function edgeParameterIfOn(p: UvPoint, q: UvPoint, w: UvPoint): number | null {
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const len2 = dx * dx + dy * dy;
    if (len2 < UV_SAME_POINT * UV_SAME_POINT) return null;
    const t = ((w[0] - p[0]) * dx + (w[1] - p[1]) * dy) / len2;
    const len = Math.sqrt(len2);
    if (t * len <= UV_ON_EDGE || (1 - t) * len <= UV_ON_EDGE) return null;
    const ex = p[0] + dx * t - w[0];
    const ey = p[1] + dy * t - w[1];
    return hypot2(ex, ey) <= UV_ON_EDGE ? t : null;
}

/**
 * Clamp, de-duplicate and sanity-check one hole ring. Returns `null`
 * for a ring that cannot contribute a hole (fewer than 3 distinct
 * vertices, or vanishing area).
 *
 * Clamping to `[0, 1]` mirrors `PointLocation`'s ruled inner-loop
 * projection: a well-formed inner loop lies on the patch, so its
 * `(u, v)` pre-image is inside the square up to inversion noise;
 * clamping keeps that noise from pushing a hole vertex outside the
 * outer ring (which `earcut` would resolve as a self-intersection).
 * @internal
 */
export function normalizeRing(raw: readonly UvPoint[]): UvPoint[] | null {
    const ring: UvPoint[] = [];
    for (const [u, v] of raw) {
        const p: UvPoint = [clamp01(u), clamp01(v)];
        const last = ring[ring.length - 1];
        if (last && samePoint(last, p)) continue;
        ring.push(p);
    }
    while (ring.length > 1 && samePoint(ring[0], ring[ring.length - 1])) ring.pop();
    if (ring.length < 3) return null;
    if (Math.abs(signedArea(ring)) < UV_SLIVER_AREA) return null;
    return ring;
}

/** Index `k` of the grid column `[uGrid[k], uGrid[k + 1]]` containing
 * `u`. Values on a grid line resolve to the column to their right,
 * except `u = 1` which resolves to the last column.
 * @internal
 */
export function columnIndex(uGrid: readonly number[], u: number): number {
    const last = uGrid.length - 2;
    if (last < 0) return 0;
    for (let k = 0; k <= last; k++) {
        if (u < uGrid[k + 1]) return k;
    }
    return last;
}

/** Like {@link columnIndex} but for the upper end of a `u`-range: a
 * value exactly on a grid line resolves to the column to its LEFT, so
 * a triangle whose `uMax` lands on a grid line does not spawn a
 * zero-width clip in the next column. */
function columnIndexUpper(uGrid: readonly number[], u: number): number {
    const last = uGrid.length - 2;
    if (last < 0) return 0;
    for (let k = 0; k <= last; k++) {
        if (u <= uGrid[k + 1]) return k;
    }
    return last;
}

/**
 * Clip a convex polygon to the `u`-slab `[lo, hi]` (two half-plane
 * clips, Sutherland–Hodgman). Points exactly on a clip line count as
 * inside, so a polygon already inside the slab is returned unchanged
 * (no new vertices, no drift).
 */
function clipToColumn(poly: readonly UvPoint[], lo: number, hi: number): UvPoint[] {
    const left = clipHalfPlane(poly, lo, true);
    if (left.length < 3) return [];
    const both = clipHalfPlane(left, hi, false);
    return both.length < 3 ? [] : both;
}

/**
 * One Sutherland–Hodgman half-plane clip against the vertical line
 * `u = u0`. `keepGreater` selects the `u ≥ u0` half-plane; otherwise
 * `u ≤ u0`.
 */
function clipHalfPlane(
    poly: readonly UvPoint[],
    u0: number,
    keepGreater: boolean,
): UvPoint[] {
    const inside = (p: UvPoint) => (keepGreater ? p[0] >= u0 : p[0] <= u0);
    const out: UvPoint[] = [];
    const push = (p: UvPoint) => {
        const last = out[out.length - 1];
        if (last && samePoint(last, p)) return;
        out.push(p);
    };
    for (let i = 0; i < poly.length; i++) {
        const cur = poly[i];
        const prev = poly[(i + poly.length - 1) % poly.length];
        const curIn = inside(cur);
        const prevIn = inside(prev);
        if (curIn) {
            if (!prevIn) push(crossingAtU(prev, cur, u0));
            push(cur);
        } else if (prevIn) {
            push(crossingAtU(prev, cur, u0));
        }
    }
    while (out.length > 1 && samePoint(out[0], out[out.length - 1])) out.pop();
    return out;
}

/**
 * Point where segment `p→q` crosses the vertical line `u = u0`.
 *
 * The returned `u` is `u0` EXACTLY (not an interpolation of it) so the
 * point lands on the gateway's rail-sample abscissa and hits its
 * evaluation cache; `v` is interpolated with the endpoints in
 * canonical order so the two triangles incident to an edge produce
 * bitwise-identical crossings (the crack-freeness guarantee). Exported
 * for ADR-026 4c-7: a bump wall standing on a trimmed hole ring splits
 * its bottom rim at the same crossings the hole's clipping makes.
 * @internal
 */
export function crossingAtU(p: UvPoint, q: UvPoint, u0: number): UvPoint {
    const [a, b] = canonicalOrder(p, q);
    const du = b[0] - a[0];
    if (du === 0) return [u0, a[1]];
    const t = (u0 - a[0]) / du;
    return [u0, a[1] + t * (b[1] - a[1])];
}

/** Order two points deterministically (lexicographic in `(u, v)`) so
 * an edge yields the same interpolation regardless of traversal
 * direction. */
function canonicalOrder(p: UvPoint, q: UvPoint): [UvPoint, UvPoint] {
    if (p[0] < q[0]) return [p, q];
    if (p[0] > q[0]) return [q, p];
    return p[1] <= q[1] ? [p, q] : [q, p];
}

/** Shoelace signed area of a `(u, v)` ring.
 * @internal */
export function signedArea(ring: readonly UvPoint[]): number {
    let sum = 0;
    for (let i = 0; i < ring.length; i++) {
        const [x0, y0] = ring[i];
        const [x1, y1] = ring[(i + 1) % ring.length];
        sum += x0 * y1 - x1 * y0;
    }
    return sum / 2;
}

/** Are two `(u, v)` points the same within {@link UV_SAME_POINT}?
 * @internal
 */
export function samePoint(p: UvPoint, q: UvPoint): boolean {
    return Math.abs(p[0] - q[0]) < UV_SAME_POINT && Math.abs(p[1] - q[1]) < UV_SAME_POINT;
}

function clamp01(x: number): number {
    if (!Number.isFinite(x)) return 0;
    return x < 0 ? 0 : x > 1 ? 1 : x;
}

// ─── The lazily-registered column triangulator (the render follow-up) ──────

/** How much each `u`-column of a strip tapers — see {@link columnTaperOf}.
 * @internal */
export type ColumnTaper = (column: number) => number;

/** A trimmed-domain triangulator: {@link triangulateTrimmedUnitSquare}'s
 * signature, plus the strip's column taper (`null` / absent on a strip
 * whose columns do not taper). The clip-based triangulator ignores it.
 * @internal */
export type TrimmedTriangulator = (
    holes: readonly UvPoint[][],
    uGrid: readonly number[],
    outerRing?: readonly UvPoint[],
    taper?: ColumnTaper | null,
    vGrid?: readonly number[] | null,
) => UvTriangle[];

/**
 * A strip's column taper: for column `k`, the length of its top chord
 * (`v = 1`) over its bottom one (`v = 0`). `null` when no column tapers.
 *
 * A column's flat facet is a trapezoid when its two chords differ (a
 * cone), and on a trapezoid a triangle's `(u, v)` winding is not its
 * winding in space (see `triangulateTrimmedByColumnFacing`). A caller
 * that gets a taper triangulates with it and emits the triangles as
 * given; a caller that gets `null` (a cylinder, any strip whose chords
 * match) keeps the plain `(u, v)` triangulation and its own winding
 * rule, byte for byte.
 *
 * A ratio within `TOLERANCES.railSurfaceParam` of 1 is no taper: over a
 * whole column it moves a facet point by less than that fraction of the
 * column's width, which is the slack the grid itself is read with. A
 * column with a collapsed or non-finite chord (a cone's apex) reads 1 —
 * its facet is a triangle, and the `(u, v)` triangulation stands.
 *
 * @param columns Column count (`uGrid.length − 1`).
 * @param corner The strip's point at grid abscissa `i`, on the `v = 1`
 *        rail (`top`) or the `v = 0` one.
 * @internal
 */
export function columnTaperOf(
    columns: number,
    corner: (i: number, top: boolean) => { x: number; y: number; z: number },
): ColumnTaper | null {
    const chord = (i: number, top: boolean): number => {
        const p = corner(i, top);
        const q = corner(i + 1, top);
        return hypot3(q.x - p.x, q.y - p.y, q.z - p.z);
    };
    const ratios: number[] = [];
    let tapered = false;
    for (let k = 0; k < columns; k++) {
        const bottom = chord(k, false);
        const ratio = bottom > 0 ? chord(k, true) / bottom : 1;
        const lambda = ratio > 0 && Number.isFinite(ratio)
            && Math.abs(ratio - 1) > TOLERANCES.railSurfaceParam ? ratio : 1;
        if (lambda !== 1) tapered = true;
        ratios.push(lambda);
    }
    return tapered ? (k) => ratios[k] ?? 1 : null;
}

let columnTriangulator: TrimmedTriangulator | null = null;

/**
 * Called by `./RuledStripColumnTrim.ts` when its module evaluates.
 *
 * That module (the per-column `triangulateTrimmedByColumn`)
 * stays OFF first paint: it rides the lazy chunks that reach it
 * statically — the BSP Boolean, the polyhedral composer and the
 * developed-arc chunk. Registering here lets the render/compose
 * converter (`MeshGLConverter`, which IS on first paint) use it without
 * importing it. The composer registers it at its own module evaluation,
 * so every compose soup takes the per-column path; see
 * {@link triangulateTrimmedPreferred}.
 * @internal
 */
export function registerColumnTriangulator(fn: TrimmedTriangulator | null): void {
    columnTriangulator = fn;
}

/**
 * The per-column triangulator when its chunk has loaded, else the
 * clip-based {@link triangulateTrimmedUnitSquare}. Both cover the same
 * trimmed domain exactly once, keep every triangle inside one `u`
 * column (the chord budget) and leave the caller's ring points where
 * they are; they differ in how many triangles the interior takes.
 * @internal
 */
export function triangulateTrimmedPreferred(
    holes: readonly UvPoint[][],
    uGrid: readonly number[],
    outerRing?: readonly UvPoint[],
    taper?: ColumnTaper | null,
    vGrid?: readonly number[] | null,
): UvTriangle[] {
    return columnTriangulator
        ? columnTriangulator(holes, uGrid, outerRing, taper, vGrid)
        : triangulateTrimmedUnitSquare(holes, uGrid, outerRing);
}

// ─── The lazily-registered grid planner (twisted rail walls) ─────────

/**
 * How finely a rail-pair face's compose grid must be cut to hold the
 * chord budget: `N` samples per side (the grid is `N × N`), and the grid
 * lines `vRows` (indices into `0 … N − 1`, first `0`, last `N − 1`) at
 * which a TRIMMED triangulation of the face must also split its columns
 * — `null` when one row per column holds the budget (every developable
 * wall: its surface is linear in `v` along a ruling and does not twist).
 * @internal
 */
export interface RuledGridPlan {
    N: number;
    vRows: number[] | null;
    /** The rows for the same face gridded at `n ≥ N` samples instead
     * (a neighbor raised the count); absent with `vRows`. */
    rowsFor?: (n: number) => number[];
}

/**
 * A grid planner: from rail A's samples and rail B's samples PAIRED with
 * them (`b[i]` across the ruling from `a[i]`, both at the face's rail
 * count `n0`), the chord budget and whether the face is TRIMMED (it has
 * holes, so it is triangulated in cells rather than as the full grid),
 * the face's {@link RuledGridPlan}.
 * @internal
 */
export type RuledGridPlanner = (
    a: readonly { x: number; y: number; z: number }[],
    b: readonly { x: number; y: number; z: number }[],
    deviation: number,
    trimmed?: boolean,
) => RuledGridPlan;

/**
 * Split a rim edge's `(u, v)` samples at the `u` columns and the rows
 * `vRows` of an `N × N` grid, as the cell triangulation splits it
 * (`RuledStripColumnTrim.densifyAcrossCells`).
 * @internal
 */
export type CellRimSplitter = (uvs: readonly UvPoint[], N: number, vRows: readonly number[]) => UvPoint[];

/**
 * One gridded face as {@link GridHarmonizer} sees it: its id, its loop
 * (whose twins name the faces it shares an edge with), its count and
 * (twisted faces only) its rows and how to re-derive them at a larger
 * count.
 * @internal
 */
export interface GridFace {
    id: string;
    /** The face's loop; each edge's twin face is a possible neighbor. */
    loopHEs: readonly { twin: { face: { id: string } | null } | null }[];
    N: number;
    vRows?: number[] | null;
    rowsFor?: (n: number) => number[];
}

/**
 * Give every gridded face joined (through shared edges) to a twisted one
 * the largest count among them, so a shared edge is sampled once; faces
 * with no twisted face beside them keep their counts. Mutates `faces`.
 * @internal
 */
export type GridHarmonizer = (faces: GridFace[]) => void;

/** The lazily-registered twisted-wall grid machinery.
 * @internal */
export interface RuledGridImpl {
    plan: RuledGridPlanner;
    rim: CellRimSplitter;
    harmonize: GridHarmonizer;
}

let ruledGrid: RuledGridImpl | null = null;

/**
 * Called by `./RuledStripColumnTrim.ts` when its module evaluates (the
 * planner lives in `./RuledTwistGrid.ts`, which rides the same lazy
 * chunks). Until then the compose converter grids every rail face by its
 * rails alone, and the viewport strip (`tessellateRuledFace`) draws it one
 * row deep, as they always did.
 * @internal
 */
export function registerRuledGrid(impl: RuledGridImpl | null): void {
    ruledGrid = impl;
}

/** The registered grid machinery, or `null` before its chunk has loaded.
 * @internal */
export function ruledGridOrNull(): RuledGridImpl | null {
    return ruledGrid;
}
