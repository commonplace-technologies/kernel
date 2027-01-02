/**
 * Per-column trimmed-strip triangulation for the BSP
 * tessellation gateway.
 *
 * A separate module from `./RuledStripTrim.ts` (which is on first
 * paint) so this code rides only in lazily-loaded chunks: the BSP
 * Boolean, the polyhedral composer and the developed-arc chunk. When it
 * evaluates it registers itself with `RuledStripTrim` so the render /
 * compose converter uses it too (the render follow-up). It reuses that module's ring
 * normalization, crossing arithmetic and stage-1.5 repair, so the two
 * agree on every shared number.
 *
 * @see ./RuledStripTrim.ts
 * @see ../bsp/TessellationGateway.ts
 */

import { earcut } from './earcut';
import {
    triangulateTrimmedUnitSquare,
    signedArea,
    splitCoarseAtRingVertices,
    edgeParameterIfOn,
    normalizeRing,
    columnIndex,
    crossingAtU,
    samePoint,
    UV_SLIVER_AREA,
    UV_SAME_POINT,
    COLUMN_CROSSING_EPS,
    registerColumnTriangulator,
    registerRuledGrid,
    type ColumnTaper,
    type UvPoint,
    type UvTriangle,
    isRepairableSliver,
} from './RuledStripTrim';
import { harmonizeGridCounts, planRuledGrid } from './RuledTwistGrid';
import { splitOverlapsOnLines } from './GridLineOverlaps';
import * as libm from './fdlibm';

/**
 * Triangulate a trimmed `(u, v)` domain — the unit square (or
 * `outerRing`) minus `holes` — ONE `u`-COLUMN AT A TIME, emitting no
 * triangle whose `u`-extent spans more than one `uGrid` column.
 *
 * **Why not {@link triangulateTrimmedUnitSquare}.** That function earcuts
 * the WHOLE domain first and clips afterwards. `earcut` fans a hole
 * ring's vertices out to the square's four corners, so most of its
 * coarse triangles span the full `u` domain, and clipping each one to
 * every column it crosses multiplies the count by the column count: a
 * monogon cylinder carrying an r = 1.5 developed-circle decal went from
 * 128 wall triangles to 4,240, and the BSP Boolean cost is
 * superlinear in that. Here the columns come FIRST: each column's share
 * of the domain is traced as a polygon (with holes) and earcut on its
 * own, so a column clear of every ring is exactly the untrimmed strip's
 * two triangles and a column carrying a ring costs what its share of
 * the ring costs.
 *
 * **The chord budget still holds, and for the same reason.** The surface
 * is exactly linear in `v`, so a triangle's chord error is governed by
 * its `u`-extent alone; every triangle emitted here lies inside one
 * `[uGrid[k], uGrid[k + 1]]` column by construction.
 *
 * **Rim crossings are computed ONCE per ring edge.** Every ring edge is
 * pre-split at each grid line it crosses, via the same canonical-order
 * {@link crossingAtU} the clip-based path uses, from the edge's ORIGINAL
 * endpoints. Two consequences: the two columns either side of a crossing
 * reference the identical point (the clip-based path chained its second
 * clip off the first crossing, so interior crossings agreed only to an
 * ulp), and any other face triangulating the SAME ring numbers through
 * this function — a `host-patch` disc and the wall it sits in (ADR-026
 * 4c-4) — splits its rim at bitwise-identical points.
 *
 * **Crack-freeness between columns.** Every point either column places
 * on a shared grid line is a ring point lying on that line (a crossing,
 * or a ring vertex that happens to sit on it), and both columns split
 * their side of the line at ALL of those points. Within a column, stage
 * 1.5 ({@link splitCoarseAtRingVertices}) repairs any earcut edge that
 * runs through a boundary vertex.
 *
 * **Fallback.** Anything the column tracer cannot resolve — rings that
 * touch each other, a ring vertex on the domain boundary it cannot
 * place, an area that does not reconcile — returns the clip-based
 * {@link triangulateTrimmedUnitSquare} result instead: slower, never
 * wrong. {@link triangulateTrimmedByColumnOrNull} exposes the `null`.
 *
 * @param holes Hole rings in `(u, v)` (see
 *        {@link triangulateTrimmedUnitSquare}; same normalization).
 * @param uGrid Ascending grid abscissae spanning `[0, 1]`.
 * @param outerRing Optional domain boundary; defaults to the unit square.
 * @internal
 */
export function triangulateTrimmedByColumn(
    holes: readonly UvPoint[][],
    uGrid: readonly number[],
    outerRing?: readonly UvPoint[],
): UvTriangle[] {
    return triangulateTrimmedByColumnOrNull(holes, uGrid, outerRing)
        ?? triangulateTrimmedUnitSquare(holes, uGrid, outerRing);
}

// The render follow-up — make it the render/compose converter's triangulator too,
// from whichever lazy chunk loads this module first (see
// `registerColumnTriangulator`).
registerColumnTriangulator(triangulateTrimmedStrip);
// …and the twist-aware grid planner the converter sizes a wall that does
// not unroll by (see `./RuledTwistGrid.ts`).
registerRuledGrid({ plan: planRuledGrid, rim: densifyAcrossCells, harmonize: harmonizeGridCounts });

/**
 * The per-column triangulation of a strip, front-facing where the strip
 * tapers: {@link triangulateTrimmedByColumnFacing} under a `taper` (see
 * `columnTaperOf`), {@link triangulateTrimmedByColumn} unchanged without
 * one. Under a taper the triangles come back in front-facing order and
 * the caller emits them as given; without one the caller keeps the
 * `(u, v)` winding rule it always had.
 * @internal
 */
export function triangulateTrimmedStrip(
    holes: readonly UvPoint[][],
    uGrid: readonly number[],
    outerRing?: readonly UvPoint[],
    taper?: ColumnTaper | null,
    vGrid?: readonly number[] | null,
): UvTriangle[] {
    if (vGrid && vGrid.length > 2) {
        const cells = triangulateTrimmedByCellOrNull(holes, uGrid, vGrid, outerRing, taper ?? undefined);
        if (cells) return cells;
    }
    return taper
        ? triangulateTrimmedByColumnFacing(holes, uGrid, outerRing, taper)
        : triangulateTrimmedByColumn(holes, uGrid, outerRing);
}

/**
 * How far the traced columns' total area may drift from the domain's
 * before the tiling is distrusted (and the clip-based path used). It
 * only has to absorb summation noise and the slivers dropped at
 * {@link UV_SLIVER_AREA} each; a genuinely missing or doubled piece is a
 * real triangle, orders of magnitude larger.
 */
const COLUMN_AREA_SLACK = 1000 * UV_SAME_POINT;

/** A directed boundary segment of the trimmed domain, oriented with the
 * domain on its LEFT. */
interface DirectedSeg {
    readonly p: UvPoint;
    readonly q: UvPoint;
}

/**
 * {@link triangulateTrimmedByColumn} without the fallback: `null` when
 * the column tracer cannot resolve the input.
 * @internal
 */
export function triangulateTrimmedByColumnOrNull(
    holes: readonly UvPoint[][],
    uGrid: readonly number[],
    outerRing?: readonly UvPoint[],
    taper?: (column: number) => number,
): UvTriangle[] | null {
    const columns = uGrid.length - 1;
    if (columns < 1) return null;

    // ── Rings, oriented with the domain on the LEFT ────────────────
    // The outer boundary runs counter-clockwise, every hole clockwise.
    const square: UvPoint[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const isSquare = !(outerRing && outerRing.length >= 3);
    const outer = isSquare ? square : snapToGrid(normalizeRing(outerRing), uGrid);
    if (!outer) return [];
    const rings: UvPoint[][] = [orient(outer, true)];
    let expectedArea = Math.abs(signedArea(outer));
    for (const raw of holes) {
        const ring = snapToGrid(normalizeRing(raw), uGrid);
        if (!ring) continue;
        rings.push(orient(ring, false));
        expectedArea -= Math.abs(signedArea(ring));
    }

    // ── Pre-split every ring edge at the grid lines it crosses ─────
    // (and the unit square's edges at any hole vertex clamped onto them,
    // so a hole touching a rail cancels against it edge for edge).
    const gridIndex = new Map<number, number>();
    uGrid.forEach((u, j) => gridIndex.set(u, j));
    const touches: UvPoint[] = [];
    if (isSquare) {
        for (let r = 1; r < rings.length; r++) {
            for (const p of rings[r]) {
                if (p[0] === 0 || p[0] === 1 || p[1] === 0 || p[1] === 1) touches.push(p);
            }
        }
    }
    const segs: DirectedSeg[] = [];
    for (let r = 0; r < rings.length; r++) {
        const ring = rings[r];
        for (let i = 0; i < ring.length; i++) {
            const p = ring[i];
            const q = ring[(i + 1) % ring.length];
            const pts: UvPoint[] = [p];
            const lo = Math.min(p[0], q[0]);
            const hi = Math.max(p[0], q[0]);
            const cross: UvPoint[] = [];
            for (let k = firstGridAbove(uGrid, lo); k < uGrid.length && uGrid[k] < hi; k++) {
                cross.push(crossingAtU(p, q, uGrid[k]));
            }
            if (q[0] < p[0]) cross.reverse();
            pts.push(...cross);
            if (r === 0 && isSquare && touches.length > 0) {
                // A square edge is axis-aligned: order the touch points
                // along it and merge them with the grid crossings.
                const on = touches.filter((w) => edgeParameterIfOn(p, q, w) !== null);
                if (on.length > 0) {
                    const all = [...cross, ...on];
                    all.sort((x, y) => (edgeParameter(p, q, x) - edgeParameter(p, q, y)));
                    pts.length = 1;
                    for (const w of all) if (!samePoint(pts[pts.length - 1], w)) pts.push(w);
                }
            }
            pts.push(q);
            for (let j = 0; j + 1 < pts.length; j++) {
                if (samePoint(pts[j], pts[j + 1])) continue;
                segs.push({ p: pts[j], q: pts[j + 1] });
            }
        }
    }

    // ── Cancel coincident opposite segments (a hole along a rail) ──
    // Pieces on one grid line are first split at each other's ends, so a
    // ring that doubles back along a line (a rim whose first samples lie
    // on the seam ruling it starts from) cancels piece for piece.
    const split = splitOverlapsOnLines(segs, gridIndex);
    const segKey = (p: UvPoint, q: UvPoint) => `${p[0]},${p[1]}>${q[0]},${q[1]}`;
    const segSet = new Map<string, number>();
    for (const s of split) segSet.set(segKey(s.p, s.q), (segSet.get(segKey(s.p, s.q)) ?? 0) + 1);
    const live = split.filter((s) => !segSet.has(segKey(s.q, s.p)));
    const onRing = new Set<string>();
    for (const s of live) { onRing.add(segKey(s.p, s.q)); onRing.add(segKey(s.q, s.p)); }

    // ── Assign segments to columns; collect grid-line points ───────
    const byColumn: DirectedSeg[][] = Array.from({ length: columns }, () => []);
    const linePoints: UvPoint[][] = Array.from({ length: uGrid.length }, () => []);
    const allPoints: UvPoint[] = [];
    for (const s of live) {
        allPoints.push(s.p);
        const lo = Math.min(s.p[0], s.q[0]);
        const hi = Math.max(s.p[0], s.q[0]);
        let k: number;
        if (lo < hi) {
            k = columnIndex(uGrid, lo);
            if (hi > uGrid[k + 1]) return null; // not split — cannot happen
        } else {
            const j = gridIndex.get(lo);
            if (j === undefined) {
                k = columnIndex(uGrid, lo);
            } else {
                // A ruling-aligned segment ON a grid line belongs to the
                // column its domain side faces: downward = domain to the
                // right, upward = domain to the left.
                k = s.q[1] < s.p[1] ? j : j - 1;
                if (k < 0 || k >= columns) return null;
            }
        }
        byColumn[k].push(s);
    }
    for (const p of allPoints) {
        const j = gridIndex.get(p[0]);
        if (j !== undefined) linePoints[j].push(p);
    }
    for (const pts of linePoints) pts.sort((a, b) => a[1] - b[1]);

    const inDomain = (p: UvPoint): boolean => {
        let inside = false;
        for (const ring of rings) if (pointInRing(p, ring)) inside = !inside;
        return inside;
    };

    // ── Per column: trace, earcut, repair ──────────────────────────
    const out: UvTriangle[] = [];
    let emittedArea = 0;
    for (let k = 0; k < columns; k++) {
        const u0 = uGrid[k];
        const u1 = uGrid[k + 1];
        const colSegs = byColumn[k].slice();
        // Side pieces of the column, between consecutive points on each
        // grid line, where the domain lies against them.
        for (const [j, downward] of [[k, true], [k + 1, false]] as const) {
            const pts = linePoints[j];
            for (let i = 0; i + 1 < pts.length; i++) {
                const a = pts[i];
                const b = pts[i + 1];
                if (samePoint(a, b)) continue;
                if (onRing.has(segKey(a, b))) continue;
                if (!inDomain([uGrid[j], (a[1] + b[1]) / 2])) continue;
                colSegs.push(downward ? { p: b, q: a } : { p: a, q: b });
            }
        }
        if (colSegs.length === 0) {
            // Nothing bounds this column: wholly inside or outside.
            if (inDomain([(u0 + u1) / 2, 0.5])) return null;
            continue;
        }
        if (isSquare && isClearColumn(colSegs, u0, u1)) {
            // The untrimmed strip's own two triangles for this column.
            out.push({ a: [u0, 0], b: [u1, 0], c: [u1, 1] });
            out.push({ a: [u0, 0], b: [u1, 1], c: [u0, 1] });
            emittedArea += u1 - u0;
            continue;
        }
        const loops = traceLoops(colSegs);
        if (!loops) return null;
        const lambda = taper ? taper(k) : 1;
        const pieces = lambda === 1 || !(lambda > 0) || !Number.isFinite(lambda)
            ? triangulateLoops(loops)
            : triangulateLoopsTapered(loops, u0, lambda);
        if (!pieces) return null;
        for (const t of pieces) {
            out.push(t);
            // Signed under a taper: a triangle the flat facet sees as
            // counter-clockwise can be clockwise in `(u, v)`, and the
            // column's tiling still sums to its `(u, v)` area.
            const area = signedArea([t.a, t.b, t.c]);
            emittedArea += taper ? area : Math.abs(area);
        }
    }

    // The traced columns must tile the domain exactly.
    if (Math.abs(emittedArea - expectedArea) > COLUMN_AREA_SLACK * Math.max(1, expectedArea)) return null;
    return out;
}

/**
 * Move any ring vertex within {@link UV_SAME_POINT} of a grid line ONTO
 * it. Otherwise the crossing an incident edge makes with that line would
 * be a near-duplicate of the vertex itself (a circle's extreme sample at
 * `0.5 − 6e-17` against the line `u = 0.5`) and chain the ring through a
 * zero-length piece. The move is below the de-duplication slack, and it
 * is a pure function of the ring's numbers, so two faces handed the same
 * ring (a wall and the disc in its hole) snap it identically.
 */
function snapToGrid(ring: UvPoint[] | null, uGrid: readonly number[]): UvPoint[] | null {
    if (!ring) return null;
    const out: UvPoint[] = [];
    for (const p of ring) {
        const q = snapPointToGrid(p, uGrid);
        const last = out[out.length - 1];
        if (last && samePoint(last, q)) continue;
        out.push(q);
    }
    while (out.length > 1 && samePoint(out[0], out[out.length - 1])) out.pop();
    return out.length >= 3 ? out : null;
}

/**
 * One ring point as {@link triangulateTrimmedByColumn} sees it: moved
 * onto a grid line it lies within {@link UV_SAME_POINT} of, unchanged
 * otherwise. Exported so a face that meets a trimmed strip's rim without
 * being triangulated here (the ADR-026 4c-7 bump wall, whose bottom rail
 * IS the host's hole ring) splits that rim from the same numbers.
 * @internal
 */
export function snapPointToGrid(p: UvPoint, uGrid: readonly number[]): UvPoint {
    const k = firstGridAbove(uGrid, p[0]);
    for (const j of [k - 1, k]) {
        if (j >= 0 && j < uGrid.length && p[0] !== uGrid[j]
            && Math.abs(p[0] - uGrid[j]) < UV_SAME_POINT) {
            return [uGrid[j], p[1]];
        }
    }
    return p;
}

/** Return `ring` wound counter-clockwise (`ccw`) or clockwise. */
function orient(ring: readonly UvPoint[], ccw: boolean): UvPoint[] {
    const out = ring.slice();
    if ((signedArea(out) > 0) !== ccw) out.reverse();
    return out;
}

/** Smallest index `k` with `uGrid[k] > u`. */
function firstGridAbove(uGrid: readonly number[], u: number): number {
    let lo = 0;
    let hi = uGrid.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (uGrid[mid] > u) hi = mid; else lo = mid + 1;
    }
    return lo;
}

/** Parameter of `w`'s projection on segment `p → q`. */
function edgeParameter(p: UvPoint, q: UvPoint, w: UvPoint): number {
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    return ((w[0] - p[0]) * dx + (w[1] - p[1]) * dy) / (dx * dx + dy * dy);
}

/** Even-odd containment of `p` in `ring` (half-open crossing rule). */
function pointInRing(p: UvPoint, ring: readonly UvPoint[]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if ((yi > p[1]) !== (yj > p[1])) {
            const x = xj + ((p[1] - yj) * (xi - xj)) / (yi - yj);
            if (p[0] < x) inside = !inside;
        }
    }
    return inside;
}

/** Is this column bounded by nothing but its own four sides (the two
 * rail pieces of the unit square and one full-height piece per line)? */
function isClearColumn(segs: readonly DirectedSeg[], u0: number, u1: number): boolean {
    if (segs.length !== 4) return false;
    const want = new Set([
        `${u0},0>${u1},0`, `${u1},0>${u1},1`, `${u1},1>${u0},1`, `${u0},1>${u0},0`,
    ]);
    for (const s of segs) {
        if (!want.delete(`${s.p[0]},${s.p[1]}>${s.q[0]},${s.q[1]}`)) return false;
    }
    return want.size === 0;
}

/**
 * Chain a column's directed boundary segments into closed loops. At a
 * vertex with more than one way on (the domain pinched to a point, e.g.
 * a ring touching the column's side), take the sharpest LEFT turn, which
 * keeps each loop around a single region. `null` on a dead end.
 */
function traceLoops(segs: readonly DirectedSeg[]): UvPoint[][] | null {
    const key = (p: UvPoint) => `${p[0]},${p[1]}`;
    const outgoing = new Map<string, number[]>();
    segs.forEach((s, i) => {
        const k = key(s.p);
        const list = outgoing.get(k);
        if (list) list.push(i); else outgoing.set(k, [i]);
    });
    const used = new Array<boolean>(segs.length).fill(false);
    const loops: UvPoint[][] = [];
    for (let start = 0; start < segs.length; start++) {
        if (used[start]) continue;
        const loop: UvPoint[] = [];
        let cur = start;
        for (let guard = 0; guard <= segs.length; guard++) {
            used[cur] = true;
            const s = segs[cur];
            loop.push(s.p);
            if (key(s.q) === key(segs[start].p)) break;
            const options = (outgoing.get(key(s.q)) ?? []).filter((i) => !used[i]);
            if (options.length === 0) return null;
            let best = options[0];
            if (options.length > 1) {
                const din = [s.q[0] - s.p[0], s.q[1] - s.p[1]];
                let bestTurn = -Infinity;
                for (const i of options) {
                    const o = segs[i];
                    const dout = [o.q[0] - o.p[0], o.q[1] - o.p[1]];
                    const turn = libm.atan2(
                        din[0] * dout[1] - din[1] * dout[0],
                        din[0] * dout[0] + din[1] * dout[1],
                    );
                    if (turn > bestTurn) { bestTurn = turn; best = i; }
                }
            }
            cur = best;
            if (guard === segs.length) return null;
        }
        loops.push(loop);
    }
    return loops;
}

/**
 * {@link triangulateTrimmedByColumn} for a strip whose columns TAPER (a
 * cone: each column's flat facet is a trapezoid, its top chord `taper(k)`
 * times its bottom one), with every triangle returned in FRONT-facing
 * order — counter-clockwise as the flat facet sees it.
 *
 * On a trapezoid a straight line of the facet is not a straight line of
 * `(u, v)`: the facet point at `(u, v)` sits at `x = (u − u₀)·(1 + (λ − 1)·v)`
 * across the column, so a chord from a wide rung to a narrow one runs
 * ahead of the `(u, v)` line between its ends. A thin triangle that is
 * counter-clockwise in `(u, v)` can therefore be CLOCKWISE in space — the
 * emitted facet faces into the solid, which closes as a soup and is
 * unsound as a BSP splitter (found by ADR-026 §G slice 4 on a notched
 * frustum: one such needle misclassified the whole notch as solid). Here
 * each column is ear-cut in the facet's own coordinates `(x, v)`, so the
 * triangles are consistent in space; callers emit them as given and must
 * NOT re-orient by `(u, v)` area. `taper(k) = 1` (a cylinder) is the
 * `(u, v)` triangulation unchanged.
 * @internal
 */
export function triangulateTrimmedByColumnFacing(
    holes: readonly UvPoint[][],
    uGrid: readonly number[],
    outerRing: readonly UvPoint[] | undefined,
    taper: (column: number) => number,
): UvTriangle[] {
    const facing = triangulateTrimmedByColumnOrNull(holes, uGrid, outerRing, taper);
    if (facing) return facing;
    // The clip-based fallback works in `(u, v)` only; front = counter-clockwise there.
    return triangulateTrimmedUnitSquare(holes, uGrid, outerRing).map((t) =>
        (signedArea([t.a, t.b, t.c]) >= 0 ? t : { a: t.a, b: t.c, c: t.b }));
}

/**
 * {@link triangulateLoops} in a tapered column's facet coordinates
 * `(x, v)`, `x = (u − u0)·(1 + (λ − 1)·v)`; triangles come back in `(u, v)`,
 * each counter-clockwise in the facet.
 */
function triangulateLoopsTapered(loops: readonly UvPoint[][], u0: number, lambda: number): UvTriangle[] | null {
    const back = new Map<UvPoint, UvPoint>();
    const warp = (p: UvPoint): UvPoint => {
        const w: UvPoint = [(p[0] - u0) * (1 + (lambda - 1) * p[1]), p[1]];
        back.set(w, p);
        return w;
    };
    const unwarp = (w: UvPoint): UvPoint => {
        const known = back.get(w);
        if (known) return known;
        const k = 1 + (lambda - 1) * w[1];
        return [u0 + (k !== 0 ? w[0] / k : 0), w[1]];
    };
    const pieces = triangulateLoops(loops.map((l) => l.map(warp)));
    if (!pieces) return null;
    return pieces.map((t) => {
        const ccw = signedArea([t.a, t.b, t.c]) >= 0;
        return { a: unwarp(t.a), b: unwarp(ccw ? t.b : t.c), c: unwarp(ccw ? t.c : t.b) };
    });
}

/**
 * Earcut a column's traced loops: each counter-clockwise loop is a
 * region, each clockwise loop a hole inside one of them. Stage 1.5
 * repairs any triangle edge that runs through a boundary vertex.
 */
function triangulateLoops(loops: readonly UvPoint[][]): UvTriangle[] | null {
    const outers: UvPoint[][] = [];
    const inner: UvPoint[][] = [];
    for (const l of loops) {
        const a = signedArea(l);
        if (Math.abs(a) < UV_SLIVER_AREA) continue;
        (a > 0 ? outers : inner).push(l);
    }
    const holesOf: UvPoint[][][] = outers.map(() => []);
    for (const h of inner) {
        const owner = outers.findIndex((o) => pointInRing(h[0], o));
        if (owner < 0) return null;
        holesOf[owner].push(h);
    }
    const out: UvTriangle[] = [];
    outers.forEach((o, oi) => {
        const flat: number[] = [];
        const points: UvPoint[] = [];
        for (const p of o) { flat.push(p[0], p[1]); points.push(p); }
        const starts: number[] = [];
        for (const h of holesOf[oi]) {
            starts.push(flat.length / 2);
            for (const p of h) { flat.push(p[0], p[1]); points.push(p); }
        }
        const idx = earcut(flat, starts.length > 0 ? starts : undefined, 2);
        const coarse: UvTriangle[] = [];
        for (let i = 0; i < idx.length; i += 3) {
            const t: UvTriangle = { a: points[idx[i]], b: points[idx[i + 1]], c: points[idx[i + 2]] };
            if (isRepairableSliver(t)) continue;
            coarse.push(t);
        }
        out.push(...splitCoarseAtRingVertices(coarse, points));
    });
    return out;
}

// ─── Cells: columns split into rows (a wall that does not unroll) ─────

/**
 * {@link triangulateTrimmedByColumnOrNull} with every column ALSO split
 * at the rows `vGrid`, so no emitted triangle spans more than one
 * `uGrid × vGrid` cell.
 *
 * **Why.** One row per column holds the chord budget only where the
 * surface is linear in `v` along each column, i.e. where it does not
 * twist: a developable wall. On a wall that does not unroll the cell
 * `Δu × Δv` leaves the surface by `|S_uv·n̂|·Δu·Δv / 4`, so a triangle
 * spanning the column's height sags by the twist (`./RuledTwistGrid.ts`
 * chooses the rows that hold it).
 *
 * **Same contracts as the columns.** Every ring edge is pre-split ONCE,
 * from its original endpoints, at each `u` line ({@link crossingAtU}) and
 * each `v` line ({@link crossingAtV}) it crosses, so two faces handed the
 * same ring (a wall and the disc in its hole) split their rim at the same
 * points; the pieces of each cell are traced, earcut and repaired as a
 * column's are; a cell clear of every ring is the untrimmed grid's own
 * two triangles, `(u₀, v₀), (u₁, v₀), (u₁, v₁)` and `(u₀, v₀), (u₁, v₁),
 * (u₀, v₁)`. Ring points within {@link UV_SAME_POINT} of a line are moved
 * onto it first, in both directions. Under a `taper` each cell is
 * ear-cut in its share of the column's tapered facet, so the triangles
 * come back front-facing, as the columns' do.
 *
 * `null` when the cells cannot be traced or do not tile the domain; the
 * caller then takes the column triangulation (which keeps every rim
 * point, so the faces across the rim still meet it).
 * @internal
 */
export function triangulateTrimmedByCellOrNull(
    holes: readonly UvPoint[][],
    uGrid: readonly number[],
    vGrid: readonly number[],
    outerRing?: readonly UvPoint[],
    taper?: (column: number) => number,
): UvTriangle[] | null {
    const columns = uGrid.length - 1;
    const rows = vGrid.length - 1;
    if (columns < 1 || rows < 1) return null;

    const square: UvPoint[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const isSquare = !(outerRing && outerRing.length >= 3);
    const outer = isSquare ? square : snapToCells(normalizeRing(outerRing), uGrid, vGrid);
    if (!outer) return [];
    const rings: UvPoint[][] = [orient(outer, true)];
    let expectedArea = Math.abs(signedArea(outer));
    for (const raw of holes) {
        const ring = snapToCells(normalizeRing(raw), uGrid, vGrid);
        if (!ring) continue;
        rings.push(orient(ring, false));
        expectedArea -= Math.abs(signedArea(ring));
    }

    // ── Pre-split every ring edge at the u and v lines it crosses ──
    const uIndex = new Map<number, number>();
    uGrid.forEach((u, j) => uIndex.set(u, j));
    const vIndex = new Map<number, number>();
    vGrid.forEach((v, j) => vIndex.set(v, j));
    const touches: UvPoint[] = [];
    if (isSquare) {
        for (let r = 1; r < rings.length; r++) {
            for (const p of rings[r]) {
                if (p[0] === 0 || p[0] === 1 || p[1] === 0 || p[1] === 1) touches.push(p);
            }
        }
    }
    const segs: DirectedSeg[] = [];
    for (let r = 0; r < rings.length; r++) {
        const ring = rings[r];
        for (let i = 0; i < ring.length; i++) {
            const p = ring[i];
            const q = ring[(i + 1) % ring.length];
            const cross = cellLineCrossings(p, q, uGrid, vGrid);
            if (r === 0 && isSquare) {
                for (const w of touches) if (edgeParameterIfOn(p, q, w) !== null) cross.push(w);
            }
            cross.sort((x, y) => edgeParameter(p, q, x) - edgeParameter(p, q, y));
            const pts: UvPoint[] = [p];
            for (const w of cross) if (!samePoint(pts[pts.length - 1], w)) pts.push(w);
            if (pts.length > 1 && samePoint(pts[pts.length - 1], q)) pts.pop();
            pts.push(q);
            for (let j = 0; j + 1 < pts.length; j++) {
                if (samePoint(pts[j], pts[j + 1])) continue;
                segs.push({ p: pts[j], q: pts[j + 1] });
            }
        }
    }

    // ── Cancel coincident opposite segments (a hole along a rail) ──
    const segKey = (p: UvPoint, q: UvPoint) => `${p[0]},${p[1]}>${q[0]},${q[1]}`;
    const segSet = new Set<string>();
    for (const s of segs) segSet.add(segKey(s.p, s.q));
    const live = segs.filter((s) => !segSet.has(segKey(s.q, s.p)));
    const onRing = new Set<string>();
    for (const s of live) { onRing.add(segKey(s.p, s.q)); onRing.add(segKey(s.q, s.p)); }

    // ── Assign segments to cells ───────────────────────────────────
    const byCell: DirectedSeg[][] = Array.from({ length: columns * rows }, () => []);
    const stripOf = (
        grid: readonly number[], index: ReadonlyMap<number, number>, lo: number, hi: number,
        leftFacing: boolean,
    ): number | null => {
        if (lo < hi) {
            const k = columnIndex(grid, lo);
            return hi > grid[k + 1] ? null : k;
        }
        const j = index.get(lo);
        if (j === undefined) return columnIndex(grid, lo);
        const k = leftFacing ? j : j - 1;
        return k < 0 || k >= grid.length - 1 ? null : k;
    };
    for (const s of live) {
        // A segment along a `u` line faces the column on its domain side:
        // running down (−v) the domain is at +u. Along a `v` line, running
        // +u the domain is at +v.
        const k = stripOf(uGrid, uIndex, Math.min(s.p[0], s.q[0]), Math.max(s.p[0], s.q[0]), s.q[1] < s.p[1]);
        const r = stripOf(vGrid, vIndex, Math.min(s.p[1], s.q[1]), Math.max(s.p[1], s.q[1]), s.q[0] > s.p[0]);
        if (k === null || r === null) return null;
        byCell[k * rows + r].push(s);
    }

    // ── Points on each grid line: ring points on it, and the nodes ──
    const uLine: UvPoint[][] = uGrid.map((u) => vGrid.map((v): UvPoint => [u, v]));
    const vLine: UvPoint[][] = vGrid.map((v) => uGrid.map((u): UvPoint => [u, v]));
    for (const s of live) {
        const j = uIndex.get(s.p[0]);
        if (j !== undefined) uLine[j].push(s.p);
        const r = vIndex.get(s.p[1]);
        if (r !== undefined) vLine[r].push(s.p);
    }
    const sortDedupe = (pts: UvPoint[], axis: 0 | 1): UvPoint[] => {
        pts.sort((a, b) => a[axis] - b[axis]);
        const out: UvPoint[] = [];
        for (const p of pts) if (!out.length || out[out.length - 1][axis] !== p[axis]) out.push(p);
        return out;
    };
    const uPts = uLine.map((pts) => sortDedupe(pts, 1));
    const vPts = vLine.map((pts) => sortDedupe(pts, 0));

    // ── Domain membership, by scanline (pointInRing's rule, all rings) ─
    const scan = new Map<number, number[]>();
    const inDomain = (p: UvPoint): boolean => {
        let xs = scan.get(p[1]);
        if (!xs) {
            xs = [];
            for (const ring of rings) {
                for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
                    const [xi, yi] = ring[i];
                    const [xj, yj] = ring[j];
                    if ((yi > p[1]) !== (yj > p[1])) xs.push(xj + ((p[1] - yj) * (xi - xj)) / (yi - yj));
                }
            }
            xs.sort((a, b) => a - b);
            scan.set(p[1], xs);
        }
        // Crossings strictly to the right of `p`.
        let lo = 0;
        let hi = xs.length;
        while (lo < hi) {
            const m = (lo + hi) >> 1;
            if (xs[m] > p[0]) hi = m; else lo = m + 1;
        }
        return ((xs.length - lo) & 1) === 1;
    };

    // Pieces of line `pts` (sorted along `axis`) within `[lo, hi]` where
    // the domain lies against them, oriented `forward` along the axis or
    // against it.
    const sidePieces = (
        pts: readonly UvPoint[], axis: 0 | 1, lo: number, hi: number, forward: boolean, out: DirectedSeg[],
    ): void => {
        let i = firstAtLeast(pts, axis, lo);
        for (; i + 1 < pts.length && pts[i + 1][axis] <= hi; i++) {
            const a = pts[i];
            const b = pts[i + 1];
            if (samePoint(a, b) || onRing.has(segKey(a, b))) continue;
            const m: UvPoint = axis === 1 ? [a[0], (a[1] + b[1]) / 2] : [(a[0] + b[0]) / 2, a[1]];
            if (!inDomain(m)) continue;
            out.push(forward ? { p: a, q: b } : { p: b, q: a });
        }
    };

    // ── Per cell: trace, earcut, repair ────────────────────────────
    const out: UvTriangle[] = [];
    let emittedArea = 0;
    for (let k = 0; k < columns; k++) {
        const u0 = uGrid[k];
        const u1 = uGrid[k + 1];
        const lambda = taper ? taper(k) : 1;
        for (let r = 0; r < rows; r++) {
            const v0 = vGrid[r];
            const v1 = vGrid[r + 1];
            const cellSegs = byCell[k * rows + r].slice();
            sidePieces(uPts[k], 1, v0, v1, false, cellSegs);
            sidePieces(uPts[k + 1], 1, v0, v1, true, cellSegs);
            sidePieces(vPts[r], 0, u0, u1, true, cellSegs);
            sidePieces(vPts[r + 1], 0, u0, u1, false, cellSegs);
            if (cellSegs.length === 0) continue;
            if (isClearCell(cellSegs, u0, u1, v0, v1)) {
                out.push({ a: [u0, v0], b: [u1, v0], c: [u1, v1] });
                out.push({ a: [u0, v0], b: [u1, v1], c: [u0, v1] });
                emittedArea += (u1 - u0) * (v1 - v0);
                continue;
            }
            const loops = traceLoops(cellSegs);
            if (!loops) return null;
            // The cell's share of the column's tapered facet: chords at
            // `v0` and `v1` in the ratio the column's `λ` gives them.
            const cellLambda = lambda === 1 || !(lambda > 0) || !Number.isFinite(lambda)
                ? 1
                : (1 + (lambda - 1) * v1) / (1 + (lambda - 1) * v0);
            const pieces = cellLambda === 1 || !(cellLambda > 0) || !Number.isFinite(cellLambda)
                ? triangulateLoops(loops)
                : triangulateCellTapered(loops, u0, v0, v1, cellLambda);
            if (!pieces) return null;
            for (const t of pieces) {
                out.push(t);
                const area = signedArea([t.a, t.b, t.c]);
                emittedArea += taper ? area : Math.abs(area);
            }
        }
    }

    if (Math.abs(emittedArea - expectedArea) > COLUMN_AREA_SLACK * Math.max(1, expectedArea)) return null;
    return out;
}

/**
 * Where segment `p → q` crosses the `u` lines `uGrid` and the `v` lines
 * `vGrid` strictly between its ends, each point put on the lines it is
 * within {@link UV_SAME_POINT} of; `u` crossings first, then `v`, unsorted.
 * The pre-split {@link triangulateTrimmedByCellOrNull} makes of every
 * ring edge.
 */
function cellLineCrossings(p: UvPoint, q: UvPoint, uGrid: readonly number[], vGrid: readonly number[]): UvPoint[] {
    const cross: UvPoint[] = [];
    const ulo = Math.min(p[0], q[0]);
    const uhi = Math.max(p[0], q[0]);
    for (let k = firstGridAbove(uGrid, ulo); k < uGrid.length && uGrid[k] < uhi; k++) {
        cross.push(snapPointToCells(crossingAtU(p, q, uGrid[k]), uGrid, vGrid));
    }
    const vlo = Math.min(p[1], q[1]);
    const vhi = Math.max(p[1], q[1]);
    for (let k = firstGridAbove(vGrid, vlo); k < vGrid.length && vGrid[k] < vhi; k++) {
        cross.push(snapPointToCells(crossingAtV(p, q, vGrid[k]), uGrid, vGrid));
    }
    return cross;
}

/**
 * A ring edge `p → q` as {@link triangulateTrimmedByCellOrNull} splits
 * it: the points where it crosses the cell lines, in order from `p`,
 * without `p`, `q` or repeats, from the same arithmetic. A face across
 * the rim (the BSP gateway's flat pane, a bump wall) that publishes these
 * points meets the cells' rim exactly. `p` and `q` must already be put on
 * the cell lines they lie near ({@link snapPointToCells}), as the
 * triangulation puts its ring.
 * @internal
 */
export function splitAtCellLines(p: UvPoint, q: UvPoint, uGrid: readonly number[], vGrid: readonly number[]): UvPoint[] {
    const cross = cellLineCrossings(p, q, uGrid, vGrid);
    cross.sort((x, y) => edgeParameter(p, q, x) - edgeParameter(p, q, y));
    const out: UvPoint[] = [];
    let last = p;
    for (const w of cross) {
        if (samePoint(last, w)) continue;
        out.push(w);
        last = w;
    }
    if (out.length > 0 && samePoint(out[out.length - 1], q)) out.pop();
    return out;
}

/**
 * Point where segment `p→q` crosses the horizontal line `v = v0`: the
 * `v` is `v0` exactly, the `u` interpolated with the endpoints in a
 * canonical order (lexicographic in `(v, u)`), so the segment crosses at
 * the same point whichever way it is walked. The row counterpart of
 * {@link crossingAtU}.
 * @internal
 */
export function crossingAtV(p: UvPoint, q: UvPoint, v0: number): UvPoint {
    const [a, b] = p[1] < q[1] || (p[1] === q[1] && p[0] <= q[0]) ? [p, q] : [q, p];
    const dv = b[1] - a[1];
    if (dv === 0) return [a[0], v0];
    const t = (v0 - a[1]) / dv;
    return [a[0] + t * (b[0] - a[0]), v0];
}

/**
 * One ring point as {@link triangulateTrimmedByCellOrNull} sees it:
 * moved onto a `u` line and onto a `v` line it lies within
 * {@link UV_SAME_POINT} of. A face that publishes the rim the cells
 * split (the compose converter's trimmed grids) applies the same move,
 * so the triangulation finds every rim point where it was published.
 * @internal
 */
export function snapPointToCells(p: UvPoint, uGrid: readonly number[], vGrid: readonly number[]): UvPoint {
    const a = snapPointToGrid(p, uGrid);
    const t = snapPointToGrid([a[1], a[0]], vGrid);
    return t[0] === a[1] ? a : [a[0], t[0]];
}

function snapToCells(ring: UvPoint[] | null, uGrid: readonly number[], vGrid: readonly number[]): UvPoint[] | null {
    if (!ring) return null;
    const out: UvPoint[] = [];
    for (const p of ring) {
        const q = snapPointToCells(p, uGrid, vGrid);
        const last = out[out.length - 1];
        if (last && samePoint(last, q)) continue;
        out.push(q);
    }
    while (out.length > 1 && samePoint(out[0], out[out.length - 1])) out.pop();
    return out.length >= 3 ? out : null;
}

/** Smallest index `i` with `pts[i][axis] >= x` (`pts` sorted on `axis`). */
function firstAtLeast(pts: readonly UvPoint[], axis: 0 | 1, x: number): number {
    let lo = 0;
    let hi = pts.length;
    while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (pts[m][axis] >= x) hi = m; else lo = m + 1;
    }
    return lo;
}

/** Is this cell bounded by nothing but its own four sides? */
function isClearCell(segs: readonly DirectedSeg[], u0: number, u1: number, v0: number, v1: number): boolean {
    if (segs.length !== 4) return false;
    const want = new Set([
        `${u0},${v0}>${u1},${v0}`, `${u1},${v0}>${u1},${v1}`, `${u1},${v1}>${u0},${v1}`, `${u0},${v1}>${u0},${v0}`,
    ]);
    for (const s of segs) {
        if (!want.delete(`${s.p[0]},${s.p[1]}>${s.q[0]},${s.q[1]}`)) return false;
    }
    return want.size === 0;
}

/**
 * {@link triangulateLoopsTapered} for one cell `[v0, v1]` of a tapered
 * column: the cell's own `v` is rescaled to `[0, 1]` and its chord ratio
 * is `lambda`. Triangle corners come back as the very points the loops
 * carried (a repair's centroid is mapped back by the inverse rescale).
 */
function triangulateCellTapered(
    loops: readonly UvPoint[][], u0: number, v0: number, v1: number, lambda: number,
): UvTriangle[] | null {
    const h = v1 - v0;
    const back = new Map<UvPoint, UvPoint>();
    const local = loops.map((l) => l.map((p) => {
        const w: UvPoint = [p[0], (p[1] - v0) / h];
        back.set(w, p);
        return w;
    }));
    const pieces = triangulateLoopsTapered(local, u0, lambda);
    if (!pieces) return null;
    const home = (w: UvPoint): UvPoint => back.get(w) ?? [w[0], v0 + w[1] * h];
    return pieces.map((t) => ({ a: home(t.a), b: home(t.b), c: home(t.c) }));
}

/**
 * Split a rim edge's `(u, v)` samples at every `u` column line and every
 * row `vRows` (grid-line indices) of an `N × N` grid it crosses, in walk
 * order — the rim a trimmed triangulation in cells
 * (`triangulateTrimmedByCellOrNull`) splits, published so the face across
 * the rim meets the same points. A crossing within
 * {@link COLUMN_CROSSING_EPS} of a sample is that sample; a point within
 * {@link UV_SAME_POINT} of a line is put on it (the triangulation's own move), so the
 * cells find every published point where it was published.
 * @internal
 */
export function densifyAcrossCells(uvs: readonly UvPoint[], N: number, vRows: readonly number[]): UvPoint[] {
    const cells = N - 1;
    const g = (k: number) => k / cells;
    const rows = vRows.map(g);
    const snap = (p: UvPoint): UvPoint => {
        let [u, v] = p;
        const ku = Math.round(u * cells);
        if (u !== g(ku) && Math.abs(u - g(ku)) < UV_SAME_POINT) u = g(ku);
        for (const r of rows) {
            if (v !== r && Math.abs(v - r) < UV_SAME_POINT) { v = r; break; }
        }
        return u === p[0] && v === p[1] ? p : [u, v];
    };
    const dense: UvPoint[] = [snap(uvs[0])];
    for (let k = 0; k + 1 < uvs.length; k++) {
        const [u0, v0] = uvs[k];
        const [u1, v1] = uvs[k + 1];
        const du = u1 - u0;
        const dv = v1 - v0;
        const hits: Array<[number, UvPoint]> = [];
        if (Math.abs(du) > COLUMN_CROSSING_EPS) {
            const lo = Math.floor(Math.min(u0, u1) * cells) + 1;
            const hi = Math.ceil(Math.max(u0, u1) * cells) - 1;
            for (let c = Math.max(lo, 1); c <= Math.min(hi, cells - 1); c++) {
                const t = (g(c) - u0) / du;
                if (t <= COLUMN_CROSSING_EPS || t >= 1 - COLUMN_CROSSING_EPS) continue;
                hits.push([t, [g(c), v0 + dv * t]]);
            }
        }
        if (Math.abs(dv) > COLUMN_CROSSING_EPS) {
            for (const r of rows) {
                if (r <= 0 || r >= 1 || r <= Math.min(v0, v1) || r >= Math.max(v0, v1)) continue;
                const t = (r - v0) / dv;
                if (t <= COLUMN_CROSSING_EPS || t >= 1 - COLUMN_CROSSING_EPS) continue;
                hits.push([t, [u0 + du * t, r]]);
            }
        }
        hits.sort((a, b) => a[0] - b[0]);
        for (const [, p] of hits) {
            const q = snap(p);
            const last = dense[dense.length - 1];
            if (samePoint(last, q)) continue;
            dense.push(q);
        }
        const end = snap(uvs[k + 1]);
        const last = dense[dense.length - 1];
        if (samePoint(last, end)) dense[dense.length - 1] = end;
        else dense.push(end);
    }
    return dense;
}
