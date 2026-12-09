/**
 * ADR-026 §G — the `trimmed-rail` face kind's implementation. It rides
 * in the developed-arc evaluator's lazy chunk (`DevelopedArcTrim.ts`
 * registers it as `DEVELOPED_ARC_IMPL.trimmedRail`), off first paint;
 * `TrimmedRailCore.ts` is the eager seam and holds the fallbacks used
 * while it loads.
 *
 * A `trimmed-rail` face is a region of a rail-pair surface carried by
 * value (`math/RailPairSurface.ts`). Everything here works in that
 * surface's own `(u, v)`:
 *
 * - {@link loopUV} places a boundary loop in `(u, v)`;
 * - validator rule 21 ({@link validateTrimmedRailFaces});
 * - the render / compose emitter ({@link session}), which triangulates
 *   the region on the surface's `u`-grid (cut into rows where the surface
 *   does not unroll, {@link planRailFrame}) and publishes every rim sample
 *   so the faces across the rim land on the same points;
 * - the pick ({@link raycastTrimmedRail});
 * - the ADR-043 policy.
 *
 * The BSP gateway and the re-fit import the shared pieces directly (both
 * are lazy already).
 * @internal
 */
import { Vector3, type Ray } from '../math/linear';
import { rayTriangle } from '../math/PinnedThreeMath';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EditAnalysis, TopologyEdit } from './FaceKindInvariantPolicy';
import type { TrimmedRailFaceSurface } from './FaceSurface';
import { tessellateHalfEdge } from './EdgeTessellation';
import { OWN_SIZE_DEVIATION, deviationOf, sizeDeviation, type ChordDeviation } from './RenderDeviation';
import { tessellateArcAdaptive } from '../math/ArcMath';
import { ellipseSegmentCount } from '../math/EllipseMath';
import { tessellateBezierAdaptive } from '../math/BezierMath';
import { tessellateRationalBezierAdaptive } from '../math/RationalBezierMath';
import {
    type RailCurveValue,
    type RailPairValue,
    railPoint,
    railPairPoint,
    railPairPartials,
    railPairScale,
    railPairIsClosed,
    projectToRailPair, rulingCollapsedAt,
    railIsPoint,
} from '../math/RailPairSurface';
import type { UvPoint, UvTriangle } from '../math/RuledStripTrim';
import { triangulateTrimmedByCellOrNull, triangulateTrimmedByColumnFacing } from '../math/RuledStripColumnTrim';
import { planRuledGrid, planRuledRows } from '../math/RuledTwistGrid';
import { TOLERANCES } from '../math/KernelTolerances';
import { RESIDUAL_REL, scaleFor } from '../math/ScaleRelativeTolerance';
import type { TrimmedRailImpl } from './TrimmedRailCore';
import type { RegionMeasure } from './TrimmedPatchCore';
import { addMomentVectors, newMoments, richardsonMoments, type SurfaceMoments } from './SurfaceMoments';
import { TRI_QUAD, cutCurveAreaSamples } from './TrimmedRailAreaSamples';
import { circularRegion } from './CircularRegionMeasure';
import { railViewOf, isRailViewFace } from './RailHostViewBuild';
import { edgeOf } from './RadialRingCore';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';
import { seamVertexTolerance } from './ToleranceOps';
import { vertexTubes } from './ParametricTrim';

// ─── Tolerances ──────────────────────────────────────────────────

/** A boundary vertex is ON the surface within this fraction of its scale.
 * @internal */
export const TRIMMED_RAIL_ON_SURFACE_REL = TOLERANCES.railSurfaceIncidenceRel;

/**
 * A boundary EDGE may stand off the surface by a chord's sagitta: a cut
 * the Boolean made is a chain of chords between on-surface vertices, as
 * dense as the Boolean's `u`-grid (at most 64 columns a rail — 1.24e-3 of
 * the radius on a full circle). Relative to the surface's scale (≥ a
 * diameter), with headroom; an edge that shortcuts across the surface is
 * far outside it.
 * @internal
 */
export const TRIMMED_RAIL_EDGE_SAG_REL = TRIM_EDGE_SAG_REL;

/** Parameter-space slack for "the same point" and for column crossings. */
const UV_EPS = TOLERANCES.railSurfaceParam;

// ─── Frame ───────────────────────────────────────────────────────

/**
 * A rail pair sampled on a uniform `u`-grid of `N` columns' edges.
 * @internal
 */
export interface RailFrame {
    rails: RailPairValue;
    N: number;
    uGrid: number[];
    a: Vector3[];
    b: Vector3[];
    /** `S(u, v)`; on a grid abscissa it is the cached rail samples'
     * blend, so every consumer of one frame lands on the same points. */
    at(u: number, v: number): Vector3;
    /**
     * The rows each column is cut into, as `v` values ascending from `0`
     * to `1`, on a surface that does not unroll ({@link planRailFrame});
     * `null` for one row per column (every developable surface: a
     * cylinder, a cone, a flat quad, a torsal band).
     */
    vGrid: number[] | null;
    /**
     * On a frame with rows, the `(u, v)` each rim sample this frame made
     * ({@link splitLoopRim}) was made at, by the caller's sample handle.
     * {@link placeLoops} reads a sample's place here rather than projecting
     * it back: the projection is good to about `1e-9`, the band a ring
     * point is put on a row within, and a row point read just off its row
     * would be cut again by the cells beside the point the faces across
     * read.
     */
    uvOfSample?: Map<unknown, UvPoint>;
}

/**
 * How much a frame's column `k` tapers: its top chord over its bottom one
 * (1 on a cylinder). Feeds `triangulateTrimmedByColumnFacing`.
 * @internal
 */
export function frameTaper(frame: RailFrame): (k: number) => number {
    return (k) => {
        const bottom = frame.a[k].distanceTo(frame.a[k + 1]);
        return bottom > 0 ? frame.b[k].distanceTo(frame.b[k + 1]) / bottom : 1;
    };
}

/** Samples a rail's size is read from ({@link railValueSize}, {@link railPairSize}). */
const RAIL_SIZE_SAMPLES = 8;

/**
 * The size a rail is tessellated against (`RenderDeviation.ts`): an arc's
 * radius, an ellipse's major radius, otherwise half the box diagonal of
 * its points.
 * @internal
 */
export function railValueSize(c: RailCurveValue): number {
    if (c.type === 'arc') return Math.abs(c.radius);
    if (c.type === 'ellipse') return Math.max(c.axisU.length(), c.axisV.length());
    const pts: Vector3[] = [];
    for (let i = 0; i <= RAIL_SIZE_SAMPLES; i++) pts.push(railPoint(c, i / RAIL_SIZE_SAMPLES));
    return scaleFor(pts) / 2;
}

/**
 * The size of a rail pair's surface: the box diagonal of both rails'
 * points (`RenderDeviation.surfaceSize`'s measure, on the pair).
 * @internal
 */
export function railPairSize(rails: RailPairValue): number {
    const pts: Vector3[] = [];
    for (const c of [rails.railA, rails.railB]) {
        for (let i = 0; i <= RAIL_SIZE_SAMPLES; i++) pts.push(railPoint(c, i / RAIL_SIZE_SAMPLES));
    }
    return Math.max(scaleFor(pts), 2 * railValueSize(rails.railA), 2 * railValueSize(rails.railB));
}

/**
 * The deviation `d` gives the interior of a rail pair's surface.
 * @internal
 */
export function railPairDeviation(rails: RailPairValue, d: ChordDeviation): number {
    return typeof d === 'number' ? d : sizeDeviation(d, railPairSize(rails));
}

/**
 * Columns needed to hold `deviation` on both rails (each at its own size
 * under a rule), clamped to `[lo, hi]` sample counts.
 * @internal
 */
export function railGridCount(rails: RailPairValue, dev: ChordDeviation, lo: number, hi: number): number {
    let n = 2;
    for (const c of [rails.railA, rails.railB]) {
        const deviation = typeof dev === 'number' ? dev : sizeDeviation(dev, railValueSize(c));
        if (c.type === 'arc') n = Math.max(n, tessellateArcAdaptive(c, deviation).length);
        else if (c.type === 'ellipse') n = Math.max(n, ellipseSegmentCount(c, deviation) + 1);
        else if (c.type === 'bezier-cubic') n = Math.max(n, tessellateBezierAdaptive(c, deviation).length);
        else if (c.type === 'rational-bezier-cubic') n = Math.max(n, tessellateRationalBezierAdaptive(c, deviation).length);
        else if (c.type !== 'segment') n = Math.max(n, sampledRailCount(c, deviation, hi));
    }
    return Math.min(hi, Math.max(lo, n));
}

/**
 * ADR-108 K4 — uniform samples a rail with no closed-form count needs (a
 * general-degree Bézier, rational or not; a trim rim): doubled from 8
 * until every chord's midpoint is within `deviation` of the curve's
 * point there, or `cap` is reached.
 */
function sampledRailCount(c: RailCurveValue, deviation: number, cap: number): number {
    for (let segs = 8; ; segs *= 2) {
        if (segs + 1 >= cap) return cap;
        let worst = 0;
        let prev = railPoint(c, 0);
        for (let i = 1; i <= segs && worst <= deviation; i++) {
            const next = railPoint(c, i / segs);
            const mid = railPoint(c, (i - 0.5) / segs);
            worst = Math.max(worst, mid.distanceTo(prev.clone().add(next).multiplyScalar(0.5)));
            prev = next;
        }
        if (worst <= deviation) return segs + 1;
    }
}

/** @internal */
export function makeRailFrame(rails: RailPairValue, N: number): RailFrame {
    const uGrid: number[] = [];
    const a: Vector3[] = [];
    const b: Vector3[] = [];
    for (let i = 0; i < N; i++) {
        const u = i / (N - 1);
        uGrid.push(u);
        a.push(railPoint(rails.railA, u));
        b.push(railPoint(rails.railB, u));
    }
    const at = (u: number, v: number): Vector3 => {
        const f = u * (N - 1);
        const k = Math.round(f);
        if (k >= 0 && k < N && Math.abs(f - k) <= UV_EPS * (N - 1)) {
            return new Vector3().lerpVectors(a[k], b[k], v);
        }
        return railPairPoint(rails, u, v);
    };
    return { rails, N, uGrid, a, b, at, vGrid: null };
}

/**
 * A frame for TRIANGULATING a face on `rails`: {@link makeRailFrame} at
 * `N` columns, cut into rows where the surface does not unroll.
 *
 * One row of triangles per column holds the chord budget only where the
 * surface is linear in `v` along each column. On a surface that twists
 * (a hyperbolic paraboloid, a twisted quad, a band between tilted
 * circles) a cell `Δu × Δv` leaves it by `|S_uv·n̂|·Δu·Δv / 4`, so the
 * frame takes the rows `math/RuledTwistGrid.ts` chooses, as the rail-pair
 * strips do:
 *
 * - `'grid'` (the viewport fill and the compose converter): the square
 *   grid that holds `deviation` with the rails' own sagitta included,
 *   which may raise the column count (`planRuledGrid`, trimmed);
 * - `'rows'` (the BSP gateway): rows at the `N` columns given
 *   (`planRuledRows`: the rails' sagitta is left to the columns and a cell
 *   may be taller than it is wide, both for the Boolean's cost), and more
 *   columns, up to `maxN`, only when rows on every grid line do not hold
 *   the twist.
 *
 * A developable surface measures no twist, so its frame is
 * `makeRailFrame(rails, N)` exactly and everything drawn on it is
 * unchanged.
 * @internal
 */
export function planRailFrame(
    rails: RailPairValue, N: number, deviation: number, how: 'grid' | 'rows', maxN = N,
): RailFrame {
    let frame = makeRailFrame(rails, N);
    if (how === 'rows') {
        let lines = planRuledRows(frame.a, frame.b, deviation);
        // Rows on every grid line may still not hold the twist when the
        // rails asked for few columns (straight rails: the minimum). A
        // trimmed face's columns are its own (its rims are split at them
        // for the faces across), so it takes more, up to `maxN`, doubling
        // so the columns it had stay columns.
        while (lines && lines.length >= frame.N && frame.N < maxN) {
            frame = makeRailFrame(rails, Math.min(maxN, 2 * frame.N - 1));
            lines = planRuledRows(frame.a, frame.b, deviation);
        }
        if (lines && lines.length > 2) frame.vGrid = lines.map((j) => j / (frame.N - 1));
        return frame;
    }
    const plan = planRuledGrid(frame.a, frame.b, deviation, true);
    if (!plan.vRows) return frame;
    // The planner caps its grid; never take fewer columns than the rails
    // asked for.
    const n = Math.max(plan.N, N);
    const rows = n === plan.N ? plan.vRows : plan.rowsFor?.(n) ?? null;
    if (!rows || rows.length <= 2) return frame;
    const out = n === N ? frame : makeRailFrame(rails, n);
    out.vGrid = rows.map((j) => j / (n - 1));
    return out;
}

/**
 * A region of `frame`'s surface, `outer` minus `holes` (rings in its
 * `(u, v)`), triangulated front-facing per column of the frame (see
 * `triangulateTrimmedByColumnFacing`: on a cone a thin triangle's
 * `(u, v)` winding is not its winding in space), and per CELL where the
 * frame has rows (`triangulateTrimmedByCellOrNull`, each cell ear-cut in
 * its share of the column's tapered facet). A ring point on a row stays
 * where it is (the rim split at the rows, {@link splitLoopRim}, put it
 * there); the columns are the fallback when the cells cannot be traced.
 * @internal
 */
export function triangulateOnFrame(
    frame: RailFrame,
    holes: readonly UvPoint[][],
    outer?: readonly UvPoint[],
): UvTriangle[] {
    const taper = frameTaper(frame);
    if (frame.vGrid) {
        const cells = triangulateTrimmedByCellOrNull(holes, frame.uGrid, frame.vGrid, outer, taper);
        if (cells) return cells;
    }
    return triangulateTrimmedByColumnFacing(holes, frame.uGrid, outer, taper);
}

// ─── Loops in (u, v) ─────────────────────────────────────────────

/**
 * `(u, v)` of a closed chain of on-surface points, one per point, read
 * continuously: each point is placed nearest (in `(u, v)`) to the one
 * before it. That is what decides, on a closed band, whether a point on
 * the seam ruling is `u = 0` or `u = 1`. The walk starts at a point
 * clear of the seam.
 * @internal
 */
export function loopUV(rails: RailPairValue, pts: readonly Vector3[]): UvPoint[] {
    const n = pts.length;
    const out: UvPoint[] = new Array(n);
    if (n === 0) return out;
    // A cone's apex has no `u` of its own: the walk does not cross it,
    // since on a closed rim the ruling the loop leaves it along may be
    // the seam it arrived along (S5: a whole cone tip's loop is its rim,
    // the seam up to the apex and the seam back down), and continuity
    // through the apex would read both at one end of the domain.
    const pole = poleSideOf(rails);
    const poleTol = pole ? TRIMMED_RAIL_ON_SURFACE_REL * railPairScale(rails) : 0;
    const isPole = (i: number) => !!pole && pts[i].distanceTo(pole.point) <= poleTol;
    // The walk starts at a point clear of the seam, whose `u` cannot be
    // read at the wrong end. A loop lying all within 0.02 of the seam (a
    // sliver cut off beside it) starts at its point furthest from it: from
    // a point on the seam itself, read at `u = 0` where the loop lies at
    // `u ≈ 1`, the walk would jump a whole turn.
    let anchor = 0;
    let anchorUV = projectToRailPair(rails, pts[0]);
    let clear = -1;
    for (let i = 0; i < n; i++) {
        const uv = i === 0 ? anchorUV : projectToRailPair(rails, pts[i]);
        if (isPole(i) || rulingCollapsedAt(rails, uv.u)) continue; // a pinch (the rails cross) has no `v` to start from
        const off = Math.min(uv.u, 1 - uv.u);
        if (off > clear) {
            anchor = i;
            anchorUV = uv;
            clear = off;
        }
        if (uv.u > 0.02 && uv.u < 0.98) break;
    }
    out[anchor] = [anchorUV.u, anchorUV.v];
    const place = (i: number, from: number) => {
        const uv = projectToRailPair(rails, pts[i], { u: out[from][0], v: out[from][1] });
        out[i] = [uv.u, uv.v];
    };
    // Forward to the apex, back to it, then (a loop through the apex more than once) on between.
    let k = 1;
    for (; k < n; k++) {
        const i = (anchor + k) % n;
        place(i, (i + n - 1) % n);
        if (isPole(i)) break;
    }
    if (k < n) {
        for (let j = 1; j < n; j++) {
            const i = (anchor - j + n) % n;
            if (out[i]) break;
            place(i, (i + 1) % n);
        }
        for (let j = 1; j < n; j++) {
            const i = (anchor + j) % n;
            if (!out[i]) place(i, (i + n - 1) % n);
        }
    }
    return out;
}

/**
 * `(u, v)` of each half-edge's DESTINATION along a loop, read the way the
 * loop arrives at it. The loop is placed through its edges' dense samples,
 * so a whole-turn edge (a rail from the seam vertex back to it) is walked
 * round, and a vertex on a closed band's seam reads `u = 1` at the end of
 * the edge that came round to it and `u = 0` where the loop leaves along
 * the seam again.
 * @internal
 */
export function loopVertexUV(
    rails: RailPairValue,
    loop: readonly HalfEdge[],
    samplesOf: (he: HalfEdge) => readonly Vector3[],
): UvPoint[] {
    const flat: Vector3[] = [];
    const ends: number[] = [];
    for (const he of loop) {
        const s = samplesOf(he);
        for (let i = 0; i + 1 < s.length; i++) flat.push(s[i]);
        ends.push(flat.length - 1);
    }
    const uv = loopUV(rails, flat);
    return loop.map((he, k) => endUV(rails, he.vertex.position, uv[ends[k]]));
}

/**
 * ADR-028 R4 slice 2 — the side of a rail pair's domain that is one point
 * (a cone's apex: `railB`, or `railA`, a point rail), as the `v` it lies
 * at and the point; `null` when neither rail is a point.
 * @internal
 */
function poleSideOf(rails: RailPairValue): { v: 0 | 1; point: Vector3 } | null {
    if (railIsPoint(rails.railB)) return { v: 1, point: rails.railB.a };
    if (railIsPoint(rails.railA)) return { v: 0, point: rails.railA.a };
    return null;
}

/**
 * A ring in `(u, v)` with every corner on a collapsed side opened into
 * that side: a loop reaches a cone's apex at one point, which stands for
 * the whole side `v = side` of the domain from the `u` it arrived at to
 * the `u` it leaves at. Without it the ring cuts the corner of the
 * domain (a cone tip's ring was the triangle under the diagonal, two
 * thirds of its area). `isPole(i)` says ring point `i` is the apex; `src`
 * maps each point of the result to the ring point it came from. A ring
 * with no such corner is returned as it is (the same points).
 *
 * Shared by every reader of a face's loops in `(u, v)`, so a patch with a
 * collapsed row (a sphere's cap, slice 3) can open its pole the same way.
 * @internal
 */
export function openCollapsedSide(
    ring: readonly UvPoint[], side: number, isPole: (i: number) => boolean,
): { ring: UvPoint[]; src: number[] } {
    const n = ring.length;
    const out: UvPoint[] = [];
    const src: number[] = [];
    for (let i = 0; i < n; i++) {
        if (n < 3 || !isPole(i)) { out.push(ring[i]); src.push(i); continue; }
        const uIn = ring[(i + n - 1) % n][0];
        const uOut = ring[(i + 1) % n][0];
        out.push([uIn, side]);
        src.push(i);
        if (Math.abs(uOut - uIn) > UV_EPS) { out.push([uOut, side]); src.push(i); }
    }
    return { ring: out, src };
}

/** {@link openCollapsedSide} for a loop of on-surface points on `rails`. */
function openPoles(rails: RailPairValue, ring: UvPoint[], pts: readonly Vector3[]): { ring: UvPoint[]; src: number[] } {
    const pole = poleSideOf(rails);
    if (!pole) return { ring, src: ring.map((_, i) => i) };
    const tol = TRIMMED_RAIL_ON_SURFACE_REL * railPairScale(rails);
    return openCollapsedSide(ring, pole.v, (i) => pts[i].distanceTo(pole.point) <= tol);
}

/**
 * {@link openCollapsedSide} for a loop read edge by edge (the exact pick's region, `CurveSurfaceIntersection.uvLoop`): the
 * apex has no `u` of its own, so a straight edge into it ends at the `u` it came from and one out of it starts at the `u` it
 * goes to, both on `v = pole`; the stretch of that side between them is `gap[i]` (where the loop reached the apex to where
 * edge `i` leaves it).
 */
function apexEnds(
    rails: RailPairValue, starts: readonly Vector3[], uvsIn: ReadonlyArray<readonly [number, number]>,
    lines: readonly boolean[], turn = 0,
): { from: [number, number][]; to: [number, number][]; gap: ([number, number] | null)[] } | null {
    const pole = poleSideOf(rails);
    const n = uvsIn.length;
    if (!pole || n < 3) return null;
    const tol = TRIMMED_RAIL_ON_SURFACE_REL * railPairScale(rails);
    const at = (i: number) => starts[i % n].distanceTo(pole.point) <= tol;
    const apex = turn ? starts.findIndex((_, i) => at(i)) : -1; // a loop winding `turn` times takes it at its first apex (ABC 00064576)
    const uvs = uvsIn.map((p, i): readonly [number, number] => (apex >= 0 && i > apex ? [p[0] - turn, p[1]] : p));
    const from = uvs.map((p): [number, number] => [p[0], p[1]]);
    const to = uvs.map((_, i): [number, number] => [uvs[(i + 1) % n][0], uvs[(i + 1) % n][1]]);
    for (let i = 0; i < n; i++) {
        if (!lines[i]) continue;
        if (at(i)) from[i] = [uvs[(i + 1) % n][0], pole.v];
        if (at(i + 1)) to[i] = [uvs[i][0], pole.v];
    }
    const gap = from.map((a, i): [number, number] | null => {
        const p = to[(i + n - 1) % n];
        return at(i) && (p[0] !== a[0] || p[1] !== a[1]) ? p : null;
    });
    return { from, to, gap };
}

/** Signed area of a `(u, v)` ring (positive = counter-clockwise).
 * @internal */
export function uvSignedArea(ring: readonly UvPoint[]): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        a += p[0] * q[1] - q[0] * p[1];
    }
    return a / 2;
}

/** Even-odd point-in-ring.
 * @internal */
export function uvInRing(u: number, v: number, ring: readonly UvPoint[]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ui, vi] = ring[i];
        const [uj, vj] = ring[j];
        if ((vi > v) !== (vj > v) && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) inside = !inside;
    }
    return inside;
}

/** Do segments `ab` and `cd` cross at an interior point of both? */
function properCross(a: UvPoint, b: UvPoint, c: UvPoint, d: UvPoint): boolean {
    const o = (p: UvPoint, q: UvPoint, r: UvPoint) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
    const e = 64 * FLOAT64_EPSILON;
    return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
}

function ringIsSimple(ring: readonly UvPoint[]): boolean {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            if (properCross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) return false;
        }
    }
    return true;
}

/**
 * Split a `(u, v)` polyline at every grid column it crosses (the points
 * the column triangulation would otherwise cut into the rim on this side
 * only). Returns the dense list; the inputs are kept as they are.
 * @internal
 */
export function splitAtColumns(uvs: readonly UvPoint[], N: number): UvPoint[] {
    const cells = N - 1;
    const dense: UvPoint[] = [uvs[0]];
    for (let k = 0; k + 1 < uvs.length; k++) {
        const [u0, v0] = uvs[k];
        const [u1, v1] = uvs[k + 1];
        const du = u1 - u0;
        if (Math.abs(du) > UV_EPS) {
            const lo = Math.floor(Math.min(u0, u1) * cells) + 1;
            const hi = Math.ceil(Math.max(u0, u1) * cells) - 1;
            const ks: number[] = [];
            for (let c = lo; c <= hi; c++) if (c > 0 && c < cells) ks.push(c);
            if (du < 0) ks.reverse();
            for (const c of ks) {
                const t = (c / cells - u0) / du;
                if (t <= UV_EPS || t >= 1 - UV_EPS) continue;
                dense.push([c / cells, v0 + (v1 - v0) * t]);
            }
        }
        dense.push(uvs[k + 1]);
    }
    return dense;
}

/**
 * {@link splitAtColumns} on `frame`'s columns, and, where the frame has
 * rows, at every row the polyline crosses as well: the points the cell
 * triangulation ({@link triangulateOnFrame}) would otherwise cut into
 * the rim on this side only. A row crossing is read off the `(u, v)`
 * chord, `v` the row exactly; each one made is added to `rowHits`. The
 * inputs are kept as they are (the same objects).
 * @internal
 */
export function splitAtCells(uvs: readonly UvPoint[], frame: RailFrame, rowHits?: Set<UvPoint>): UvPoint[] {
    const cols = splitAtColumns(uvs, frame.N);
    const rows = frame.vGrid;
    if (!rows) return cols;
    const dense: UvPoint[] = [cols[0]];
    for (let k = 0; k + 1 < cols.length; k++) {
        const [u0, v0] = cols[k];
        const [u1, v1] = cols[k + 1];
        const dv = v1 - v0;
        if (Math.abs(dv) > UV_EPS) {
            const lo = Math.min(v0, v1);
            const hi = Math.max(v0, v1);
            const rs = rows.filter((r) => r > 0 && r < 1 && r > lo && r < hi);
            if (dv < 0) rs.reverse();
            for (const r of rs) {
                const t = (r - v0) / dv;
                if (t <= UV_EPS || t >= 1 - UV_EPS) continue;
                const p: UvPoint = [u0 + (u1 - u0) * t, r];
                rowHits?.add(p);
                dense.push(p);
            }
        }
        dense.push(cols[k + 1]);
    }
    return dense;
}

/** Loop heads of a face: outer first, then the inner loops. */
function loopsOf(mesh: HalfEdgeMesh, face: Face): HalfEdge[][] {
    const out: HalfEdge[][] = [mesh.getFaceHalfEdges(face, 'outer')];
    for (let li = 0; li < face.innerLoops.length; li++) out.push(mesh.getFaceHalfEdges(face, li));
    return out;
}

/** Walk a loop by pointers (no mesh): bounded. */
function walkLoop(head: HalfEdge): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = head;
    for (let i = 0; h && i < 100000; i++) {
        out.push(h);
        h = h.next;
        if (h === head) break;
    }
    return out;
}

/** A loop's dense boundary points (each edge's samples, shared corners
 * once), and where each edge starts in the list. */
function loopPoints(
    loop: readonly HalfEdge[],
    samplesOf: (he: HalfEdge) => readonly Vector3[],
): { pts: Vector3[]; starts: number[] } {
    const pts: Vector3[] = [];
    const starts: number[] = [];
    for (const he of loop) {
        const s = samplesOf(he);
        starts.push(pts.length);
        for (let i = 0; i + 1 < s.length; i++) pts.push(s[i]);
    }
    return { pts, starts };
}

// ─── Validator rule 21 ───────────────────────────────────────────

/**
 * 21. `trimmed-rail` faces (ADR-026 §G). The face is the region of its
 * by-value rail-pair surface `S` bounded by its loops. Checks:
 *
 *   (a) the rails are finite and span a surface (non-zero scale, no
 *       collapsed rail pair);
 *   (b) every boundary vertex lies on `S` within
 *       {@link TRIMMED_RAIL_ON_SURFACE_REL} of its scale, widened by its tolerance or trim tube;
 *   (c) every boundary edge stays within a chord's sagitta of `S`
 *       ({@link TRIMMED_RAIL_EDGE_SAG_REL}) — an edge may be a chord
 *       between two on-surface vertices, never a shortcut across the
 *       surface;
 *   (d) in `(u, v)`: the outer loop is simple and counter-clockwise (the
 *       face's front is `S_u × S_v`), every inner loop is simple,
 *       clockwise and inside the outer loop.
 * @internal
 */
export function validateTrimmedRailFaces(mesh: HalfEdgeMesh, only?: Face, lentVertexTubes?: ReadonlyMap<Vertex, number>): string[] {
    const errors: string[] = []; let tubes: Map<Vertex, number> | undefined; // each vertex's trim tube (ADR-041(b)), read once
    for (const [fid, face] of mesh.faces) {
        const s = face.surface;
        if (s.kind !== 'trimmed-rail') continue;
        if (only && face !== only) continue;
        const rails = s.rails;
        const scale = railPairScale(rails);
        let finite = Number.isFinite(scale) && scale > TOLERANCES.zeroVectorLength;
        for (const u of [0, 0.5, 1]) {
            const pa = railPoint(rails.railA, u), pb = railPoint(rails.railB, u);
            if (![pa.x, pa.y, pa.z, pb.x, pb.y, pb.z].every(Number.isFinite)) finite = false;
        }
        if (!finite) {
            errors.push(`Face ${fid}: trimmed-rail rails are degenerate or non-finite`);
            continue;
        }
        if (!face.outerLoop) continue; // rule 2
        const onTol = TRIMMED_RAIL_ON_SURFACE_REL * scale;
        const sagTol = TRIMMED_RAIL_EDGE_SAG_REL * scale;
        const loops = loopsOf(mesh, face);
        const rings: UvPoint[][] = [];
        let broken = false;
        for (const loop of loops) {
            for (const he of loop) {
                const d = projectToRailPair(rails, he.vertex.position).dist;
                const tol = onTol + seamVertexTolerance(he.vertex, tubes ??= vertexTubes(mesh, lentVertexTubes)); // ADR-126 D8; as wide as its widest trim tube, as rule 27 reads
                if (!(d <= tol)) {
                    errors.push(`Face ${fid}: trimmed-rail boundary vertex ${he.vertex.id} is ${d.toExponential(2)} off the face's surface (tol ${tol.toExponential(2)})`);
                    broken = true;
                }
            }
            // Tessellated at the edge's own render deviation, and never
            // coarser than half the sag tolerance, so a curve lying exactly
            // on the surface is judged, not its chords' sagitta (found by the tool fuzzer, `line-trimmed-rail-off-surface`, when the
            // render deviation was an absolute 0.005: 4.56e-3 against
            // 4.27e-3 on a wall under 2.5 across).
            const { pts } = loopPoints(loop, (he) => tessellateHalfEdge(he, Math.min(deviationOf(he), sagTol / 2), mesh));
            for (let i = 0; i < pts.length && !broken; i++) {
                const mid = new Vector3().addVectors(pts[i], pts[(i + 1) % pts.length]).multiplyScalar(0.5);
                const d = projectToRailPair(rails, mid).dist;
                if (!(d <= sagTol)) {
                    errors.push(
                        `Face ${fid}: trimmed-rail boundary leaves the face's surface by ` +
                        `${d.toExponential(2)} (tol ${sagTol.toExponential(2)})`,
                    );
                    broken = true;
                }
            }
            if (broken) break;
            rings.push(openPoles(rails, loopUV(rails, pts), pts).ring);
        }
        if (broken || rings.length === 0) continue;
        const outer = rings[0];
        if (outer.length < 3 || !(uvSignedArea(outer) > 0)) {
            errors.push(
                `Face ${fid}: trimmed-rail outer loop is not counter-clockwise in (u, v) ` +
                `(signed area ${uvSignedArea(outer).toExponential(2)})`,
            );
            continue;
        }
        if (!ringIsSimple(outer)) {
            errors.push(`Face ${fid}: trimmed-rail outer loop self-intersects in (u, v)`);
            continue;
        }
        for (let li = 1; li < rings.length; li++) {
            const ring = rings[li];
            if (ring.length < 3 || !(uvSignedArea(ring) < 0)) {
                errors.push(`Face ${fid}: trimmed-rail innerLoops[${li - 1}] is not clockwise in (u, v)`);
            } else if (!ringIsSimple(ring)) {
                errors.push(`Face ${fid}: trimmed-rail innerLoops[${li - 1}] self-intersects in (u, v)`);
            } else if (!uvInRing(ring[0][0], ring[0][1], outer)) {
                errors.push(`Face ${fid}: trimmed-rail innerLoops[${li - 1}] lies outside the outer loop in (u, v)`);
            }
        }
    }
    return errors;
}

// ─── Render / compose emitter ────────────────────────────────────

const MIN_RENDER_COLUMNS = 8;

/** The frame the viewport fill and the compose converter triangulate a
 * face on: its rails' columns at `deviation`, cut into rows where the
 * surface twists ({@link planRailFrame}). */
function renderFrame(rails: RailPairValue, deviation: ChordDeviation): RailFrame {
    const N = railGridCount(rails, deviation, MIN_RENDER_COLUMNS, 4096);
    return planRailFrame(rails, N, railPairDeviation(rails, deviation), 'grid');
}

/**
 * Split one loop's rim edges at the grid columns they cross (and at the
 * rows, on a frame that has them). `T` is the
 * caller's sample handle (a vertex index for the converter, a point for
 * the BSP gateway). Returns the new sample list for every edge that
 * changed; an edge `skip` names is left alone. `fresh` says the edge's
 * samples are its own default ones (nobody has published a list for it).
 * @internal
 */
export function splitLoopRim<T>(
    frame: RailFrame,
    loop: readonly HalfEdge[],
    samplesOf: (he: HalfEdge) => readonly T[],
    posOf: (s: T) => Vector3,
    mintAt: (u: number, v: number) => T,
    skip: (he: HalfEdge) => boolean,
    fresh: (he: HalfEdge) => boolean,
): Map<HalfEdge, T[]> {
    const out = new Map<HalfEdge, T[]>();
    if (frame.vGrid) {
        const made = (frame.uvOfSample ??= new Map());
        const mint = mintAt;
        mintAt = (u, v) => {
            const sample = mint(u, v);
            made.set(sample, [u, v]);
            return sample;
        };
    }
    const per = loop.map((he) => samplesOf(he));
    const flat: Vector3[] = [];
    const starts: number[] = [];
    per.forEach((s) => {
        starts.push(flat.length);
        for (let i = 0; i + 1 < s.length; i++) flat.push(posOf(s[i]));
    });
    if (flat.length < 2) return out;
    // Place the whole loop first: continuity decides the seam side.
    const uv = loopUV(frame.rails, flat);
    const pole = poleSideOf(frame.rails);
    const poleTol = TRIMMED_RAIL_ON_SURFACE_REL * railPairScale(frame.rails);
    loop.forEach((he, e) => {
        if (skip(he)) return;
        const s = per[e];
        const n = s.length;
        if (n < 2) return;
        const edgeUV: UvPoint[] = [];
        for (let i = 0; i < n; i++) edgeUV.push(uv[(starts[e] + i) % flat.length]);
        // The edge's last point is the next edge's first; read it at the
        // END of this edge (a seam edge ends where it is, not where the
        // loop goes next).
        edgeUV[n - 1] = endUV(frame.rails, posOf(s[n - 1]), edgeUV[n - 2]);
        // An end at a cone's apex has no `u` of its own: it is read at the
        // `u` of the edge's other end, so a ruling into the apex is not
        // split across columns as if it were a diagonal of the domain.
        if (pole) {
            if (posOf(s[0]).distanceTo(pole.point) <= poleTol) edgeUV[0] = [edgeUV[1][0], pole.v];
            if (posOf(s[n - 1]).distanceTo(pole.point) <= poleTol) edgeUV[n - 1] = [edgeUV[n - 2][0], pole.v];
        }
        // A curved edge along a section `v = const` (a rail, a restored
        // section arc) that nobody has sampled yet is sampled AT the
        // columns, and nowhere else: its own evenly spaced samples fall
        // between columns, on the true curve, and would crease every
        // column they land in (its facet is flat, they are a sagitta off
        // it). The face across the edge reads this list.
        const v0 = edgeUV[0][1];
        const alongSection = he.curve.type !== 'line' && he.curve.type !== 'surface-trim' && fresh(he)
            && edgeUV.every((p) => Math.abs(p[1] - v0) <= UV_EPS);
        // (A section crosses no row: `splitAtCells` is `splitAtColumns` there.)
        if (alongSection) {
            const dense = splitAtCells([edgeUV[0], edgeUV[n - 1]], frame);
            const samples: T[] = [s[0]];
            for (let i = 1; i + 1 < dense.length; i++) samples.push(mintAt(dense[i][0], dense[i][1]));
            samples.push(s[n - 1]);
            out.set(he, samples);
            return;
        }
        // ADR-106 Q4 — a plane curve on the surface (a plane's cut: an
        // ellipse, or a `surface-intersection` edge on the plane) is sampled
        // the same way, at the
        // columns: each crossing is where that column's ruling meets the
        // curve's plane, ON the curve. Its own samples would fall between
        // the columns (on a cone they are not at them), a sagitta off the
        // flat facet, and the triangles between them and the crossings lie
        // in the plane, facing either way. Every ruling meets the plane
        // once, so `u` runs one way along the curve.
        const plane = curvePlane(he);
        if (plane && fresh(he) && uRunsOneWay(edgeUV)) {
            const ends = splitAtColumns([edgeUV[0], edgeUV[n - 1]], frame.N);
            const onCurve: UvPoint[] = ends.map((p, i) =>
                i === 0 || i === ends.length - 1 ? p : [p[0], rulingMeetsPlane(frame, p, plane)]);
            // On a frame with rows, the curve is also split where it crosses
            // each row: at the `u` where that row meets the plane.
            const rowHits = new Set<UvPoint>();
            const dense = frame.vGrid ? splitAtCells(onCurve, frame, rowHits) : onCurve;
            const samples: T[] = [s[0]];
            for (let i = 1; i + 1 < dense.length; i++) {
                const p = dense[i];
                const u = rowHits.has(p) ? rowMeetsPlane(frame, p, plane, dense[i - 1][0], dense[i + 1][0]) : p[0];
                samples.push(mintAt(u, p[1]));
            }
            samples.push(s[n - 1]);
            out.set(he, samples);
            return;
        }
        const rowHits = new Set<UvPoint>();
        const dense = splitAtCells(edgeUV, frame, rowHits);
        if (dense.length === n) return;
        const samples: T[] = [];
        let k = 0;
        for (let i = 0; i < dense.length; i++) {
            const p = dense[i];
            if (k < n && p === edgeUV[k]) samples.push(s[k++]);
            else if (plane && rowHits.has(p)) {
                samples.push(mintAt(rowMeetsPlane(frame, p, plane, dense[i - 1][0], dense[i + 1][0]), p[1]));
            } else samples.push(mintAt(p[0], plane ? rulingMeetsPlane(frame, p, plane) : p[1]));
        }
        out.set(he, samples);
    });
    return out;
}

/** Does `u` only increase, or only decrease, along the samples? */
function uRunsOneWay(uv: readonly UvPoint[]): boolean {
    let sign = 0;
    for (let i = 1; i < uv.length; i++) {
        const d = uv[i][0] - uv[i - 1][0];
        if (Math.abs(d) <= UV_EPS) continue;
        if (sign !== 0 && Math.sign(d) !== sign) return false;
        sign = Math.sign(d);
    }
    return sign !== 0;
}

/**
 * The plane a curved edge lies in, when it is a plane curve: an arc's or
 * an ellipse's, or that of a `surface-intersection` edge one of whose two
 * surfaces is a plane standing as flat rails (ADR-106 Q4: a plane's cut of
 * a wall). A point on it and its unit normal.
 */
function curvePlane(he: HalfEdge): { c: Vector3; n: Vector3 } | null {
    const c = he.curve;
    if (c.type === 'arc') return { c: c.center, n: c.normal };
    if (c.type === 'ellipse') {
        const n = new Vector3().crossVectors(c.axisU, c.axisV);
        return n.lengthSq() > 0 ? { c: c.center, n: n.normalize() } : null;
    }
    if (c.type === 'surface-intersection') {
        for (const s of c.surfaces) {
            if (s.railA.type !== 'segment' || s.railB.type !== 'segment') continue;
            const a = s.railA.a;
            const n = new Vector3().subVectors(s.railA.b, a).cross(new Vector3().subVectors(s.railB.a, a));
            const far = new Vector3().subVectors(s.railB.b, a);
            if (!(n.lengthSq() > 0)) continue;
            n.normalize();
            // Flat: the fourth corner in the plane of the other three.
            if (Math.abs(n.dot(far)) <= UV_EPS * far.length()) return { c: a, n };
        }
    }
    return null;
}

/**
 * `v` where the ruling at `p`'s `u` (a column, on the frame's own samples)
 * meets `plane`; `p`'s own `v` when it does not meet it inside the patch.
 */
function rulingMeetsPlane(frame: RailFrame, p: UvPoint, plane: { c: Vector3; n: Vector3 }): number {
    const A = frame.at(p[0], 0), B = frame.at(p[0], 1);
    const D = new Vector3().subVectors(B, A);
    const den = plane.n.dot(D);
    if (!(Math.abs(den) > TOLERANCES.ruledIntersectionNearTangentSin * D.length())) return p[1];
    const v = plane.n.dot(new Vector3().subVectors(plane.c, A)) / den;
    return v >= -UV_EPS && v <= 1 + UV_EPS ? Math.min(1, Math.max(0, v)) : p[1];
}

/**
 * `u` where the row through `p` (`v = p[1]`, a row of the frame) meets
 * `plane`, between `uLo` and `uHi` (the rim points either side of `p`);
 * `p`'s own `u` (its `(u, v)` chord's) when the row does not meet the
 * plane there. The row counterpart of {@link rulingMeetsPlane}: a plane
 * curve split at a row is split ON the curve.
 */
function rowMeetsPlane(
    frame: RailFrame, p: UvPoint, plane: { c: Vector3; n: Vector3 }, uLo: number, uHi: number,
): number {
    const v = p[1];
    const g = (u: number) => plane.n.dot(new Vector3().subVectors(frame.at(u, v), plane.c));
    let a = Math.min(uLo, uHi);
    let b = Math.max(uLo, uHi);
    let ga = g(a);
    const gb = g(b);
    if (!(ga * gb <= 0) || !(b > a)) return p[0];
    // Bisection: the bracket is a column or less, and the row is a smooth
    // curve that crosses the plane once in it.
    for (let i = 0; i < 64 && b - a > 4 * FLOAT64_EPSILON; i++) {
        const m = (a + b) / 2;
        const gm = g(m);
        if (ga * gm <= 0) b = m;
        else { a = m; ga = gm; }
    }
    return (a + b) / 2;
}

/**
 * A face's loops in `(u, v)`, from the samples its edges ended up with
 * (outer first). `sampleAt` maps each ring point back to its sample, so
 * the triangulation lands on the very points the neighbors read.
 * `null` when a loop is degenerate or the outer loop is not
 * counter-clockwise.
 * @internal
 */
export function placeLoops<T>(
    frame: RailFrame,
    loops: readonly (readonly HalfEdge[])[],
    samplesOf: (he: HalfEdge) => readonly T[],
    posOf: (s: T) => Vector3,
): { rings: UvPoint[][]; sampleAt: Map<string, T> } | null {
    const sampleAt = new Map<string, T>();
    const rings: UvPoint[][] = [];
    for (const loop of loops) {
        const flat: Vector3[] = [];
        const flatS: T[] = [];
        for (const he of loop) {
            const s = samplesOf(he);
            for (let i = 0; i + 1 < s.length; i++) { flat.push(posOf(s[i])); flatS.push(s[i]); }
        }
        if (flat.length < 3) return null;
        const placed = loopUV(frame.rails, flat);
        if (frame.uvOfSample) {
            flatS.forEach((sample, i) => {
                const made = frame.uvOfSample!.get(sample);
                // On a closed band one sample is two places: a point on the
                // seam is `u = 0` on one side of the ring and `u = 1` on the
                // other. Keep the side the loop's own placement chose.
                if (made) placed[i] = [made[0] + Math.round(placed[i][0] - made[0]), made[1]];
            });
        }
        // A loop through a cone's apex reaches it at one sample, which
        // stands for the whole collapsed side (every point of it is that
        // sample).
        const { ring: uv, src } = openPoles(frame.rails, snapRing(placed, frame.N, frame.vGrid), flat);
        uv.forEach((p, i) => sampleAt.set(`${p[0]}|${p[1]}`, flatS[src[i]]));
        rings.push(uv);
    }
    if (rings.length === 0 || !(uvSignedArea(rings[0]) > 0)) return null;
    return { rings, sampleAt };
}

/** `(u, v)` of an edge's end point, read nearest the sample before it. */
function endUV(rails: RailPairValue, p: Vector3, prev: UvPoint): UvPoint {
    const r = projectToRailPair(rails, p, { u: prev[0], v: prev[1] });
    return [r.u, r.v];
}

/**
 * Put a ring's points that sit within rounding of a grid line exactly on
 * it, and its `v` within rounding of a rail (or of a row, `vGrid`) exactly
 * on it — so the
 * column triangulation reads a published crossing as the grid point it
 * is, and returns it bit for bit.
 * @internal
 */
export function snapRing(ring: readonly UvPoint[], N: number, vGrid: readonly number[] | null = null): UvPoint[] {
    const cells = N - 1;
    return ring.map(([u, v]) => {
        const k = Math.round(u * cells);
        const su = Math.abs(u * cells - k) <= UV_EPS * cells ? k / cells : u;
        let sv = Math.abs(v) <= UV_EPS ? 0 : Math.abs(v - 1) <= UV_EPS ? 1 : v;
        // …and onto a row of a frame that has rows: the rim split at the
        // rows put a point there, which the cell triangulation must read as
        // on the row (it cuts the ring again at any row it finds crossed).
        if (vGrid && sv === v) {
            for (const r of vGrid) {
                if (Math.abs(v - r) <= UV_EPS) { sv = r; break; }
            }
        }
        return [su, sv] as UvPoint;
    });
}

// ─── Pick ────────────────────────────────────────────────────────

interface PickCache {
    sig: string;
    frame: RailFrame;
    rings: UvPoint[][];
}
const pickCache = new WeakMap<Face, PickCache>();

function pickSignature(face: Face): string {
    let sig = '';
    const heads = face.outerLoop ? [face.outerLoop, ...face.innerLoops] : [];
    for (const head of heads) {
        for (const he of walkLoop(head)) {
            const p = he.vertex.position;
            sig += `${he.id}:${p.x},${p.y},${p.z};`;
        }
        sig += '|';
    }
    return sig;
}

function pickRings(face: Face, s: TrimmedRailFaceSurface): PickCache {
    const sig = pickSignature(face);
    let c = pickCache.get(face);
    if (!c || c.sig !== sig) {
        const frame = renderFrame(s.rails, OWN_SIZE_DEVIATION);
        const rings: UvPoint[][] = [];
        for (const head of face.outerLoop ? [face.outerLoop, ...face.innerLoops] : []) {
            const { pts } = loopPoints(walkLoop(head), (he) => tessellateHalfEdge(he, deviationOf(he)));
            // An unplaceable inner ring is kept (empty) so ring 0 stays the outer one.
            rings.push(pts.length >= 3 ? openPoles(s.rails, loopUV(s.rails, pts), pts).ring : []);
        }
        c = { sig, frame, rings };
        pickCache.set(face, c);
    }
    return c;
}

/**
 * ADR-026 §G slice 3 — point-in-face for a `trimmed-rail` face: the point
 * must lie on the carried surface (to the kind's incidence band, on the
 * surface's own scale), inside the outer `(u, v)` ring and outside every
 * inner ring. On a closed band the point is also tried one period either
 * side, since the outer ring is read continuously and may sit past `u = 1`.
 */
function containsPoint(face: Face, point: Vector3): 'inside' | 'outside' | 'indeterminate' {
    const s = face.surface;
    if (s.kind !== 'trimmed-rail' || !face.outerLoop) return 'outside';
    const { rings } = pickRings(face, s);
    if (rings.length === 0 || rings[0].length < 3) return 'indeterminate';
    const uv = projectToRailPair(s.rails, point);
    const scale = railPairScale(s.rails);
    if (railPairPoint(s.rails, uv.u, uv.v).distanceTo(point) > RESIDUAL_REL * scale) return 'outside';
    const shifts = railsAreClosed(s.rails) ? [0, 1, -1] : [0];
    for (const k of shifts) {
        const u = uv.u + k;
        if (!uvInRing(u, uv.v, rings[0])) continue;
        let inHole = false;
        for (let i = 1; i < rings.length && !inHole; i++) {
            if (rings[i].length >= 3 && uvInRing(u, uv.v, rings[i])) inHole = true;
        }
        if (!inHole) return 'inside';
    }
    return 'outside';
}

/**
 * The first point where `ray` meets a `trimmed-rail` face: the ray is
 * cast against the surface's own strip, each hit's `(u, v)` is read off
 * its triangle, and a hit counts only inside the outer loop and outside
 * every inner loop. `null` when the face is not a `trimmed-rail`.
 */
function raycastTrimmedRail(face: Face, ray: Ray, out: Vector3): boolean | null {
    const s = face.surface;
    if (s.kind !== 'trimmed-rail' || !face.outerLoop) return null;
    const { frame, rings } = pickRings(face, s);
    if (rings.length === 0) return false;
    const hit = new Vector3();
    let best = Infinity;
    const N = frame.N;
    const tryTri = (
        pa: Vector3, pb: Vector3, pc: Vector3,
        ua: UvPoint, ub: UvPoint, uc: UvPoint,
    ): void => {
        if (!rayTriangle(ray, pa, pb, pc, false, hit)) return;
        const d = hit.distanceTo(ray.origin);
        if (d >= best) return;
        // Barycentric (u, v) of the hit.
        const e0 = new Vector3().subVectors(pb, pa), e1 = new Vector3().subVectors(pc, pa);
        const e2 = new Vector3().subVectors(hit, pa);
        const d00 = e0.dot(e0), d01 = e0.dot(e1), d11 = e1.dot(e1), d20 = e2.dot(e0), d21 = e2.dot(e1);
        const den = d00 * d11 - d01 * d01;
        if (den === 0) return;
        const wb = (d11 * d20 - d01 * d21) / den;
        const wc = (d00 * d21 - d01 * d20) / den;
        const wa = 1 - wb - wc;
        const u = wa * ua[0] + wb * ub[0] + wc * uc[0];
        const v = wa * ua[1] + wb * ub[1] + wc * uc[1];
        if (!uvInRing(u, v, rings[0])) return;
        for (let i = 1; i < rings.length; i++) if (uvInRing(u, v, rings[i])) return;
        best = d;
        out.copy(hit);
    };
    // The surface's own strip, in cells where it has rows (a surface that
    // twists sags off one row per column by its twist).
    const vGrid = frame.vGrid;
    for (let i = 0; i + 1 < N; i++) {
        const u0 = frame.uGrid[i], u1 = frame.uGrid[i + 1];
        if (!vGrid) {
            tryTri(frame.a[i], frame.a[i + 1], frame.b[i + 1], [u0, 0], [u1, 0], [u1, 1]);
            tryTri(frame.a[i], frame.b[i + 1], frame.b[i], [u0, 0], [u1, 1], [u0, 1]);
            continue;
        }
        for (let j = 0; j + 1 < vGrid.length; j++) {
            const v0 = vGrid[j], v1 = vGrid[j + 1];
            const p00 = frame.at(u0, v0), p10 = frame.at(u1, v0), p11 = frame.at(u1, v1), p01 = frame.at(u0, v1);
            tryTri(p00, p10, p11, [u0, v0], [u1, v0], [u1, v1]);
            tryTri(p00, p11, p01, [u0, v0], [u1, v1], [u0, v1]);
        }
    }
    return best < Infinity;
}

// ─── Standalone fill and area ────────────────────────────────────

/** The face's `(u, v)` triangles on a grid holding `deviation`. */
function uvTriangles(
    mesh: HalfEdgeMesh,
    face: Face,
    deviation: ChordDeviation,
    rows: boolean,
    samplesOf: (he: HalfEdge) => Vector3[] = (he) => tessellateHalfEdge(he, deviation, mesh),
): { frame: RailFrame; tris: Array<[UvPoint, UvPoint, UvPoint]> } | null {
    if (face.surface.kind !== 'trimmed-rail' || !face.outerLoop) return null;
    // The area integrates the true surface over each `(u, v)` triangle, so
    // it needs no rows; the fill draws the triangles, so it does.
    const frame = rows
        ? renderFrame(face.surface.rails, deviation)
        : makeRailFrame(face.surface.rails, railGridCount(face.surface.rails, deviation, MIN_RENDER_COLUMNS, 4096));
    const placed = placeLoops<Vector3>(
        frame, loopsOf(mesh, face), samplesOf, (p) => p,
    );
    if (!placed) return null;
    const [outer, ...holes] = placed.rings;
    const tris: Array<[UvPoint, UvPoint, UvPoint]> = [];
    // Front-facing order (see `triangulateTrimmedByColumnFacing`): on a
    // cone a triangle's `(u, v)` area may be negative, and the tiling's
    // SIGNED `(u, v)` areas still sum to the region's.
    for (const t of triangulateOnFrame(frame, holes, outer)) tris.push([t.a, t.b, t.c]);
    return { frame, tris };
}

function fillTriangles(mesh: HalfEdgeMesh, face: Face, deviation: ChordDeviation): number[] | null {
    const r = uvTriangles(mesh, face, deviation, true);
    if (!r) return null;
    const out: number[] = [];
    for (const t of r.tris) for (const p of t) {
        const q = r.frame.at(p[0], p[1]);
        out.push(q.x, q.y, q.z);
    }
    return out;
}

/** The area's chords: a sixteenth of each curve's render deviation, a quarter of that for `regionMeasure`'s second pass. */
const AREA_DEVIATION: ChordDeviation = Object.freeze({ cap: Infinity, fraction: 1 / 16 });
const AREA_DEVIATION_FINE: ChordDeviation = Object.freeze({ cap: Infinity, fraction: 1 / 64 });

function surfaceArea(mesh: HalfEdgeMesh, face: Face): number | null {
    return regionMeasure(mesh, face, null)?.area ?? null;
}

/**
 * `∬ |S_u × S_v|`, `∬ S_u × S_v` and `∬ (S − o) · (S_u × S_v)` over the
 * face's region in one pass, each on the signed `(u, v)` tiling (see
 * `uvTriangles`); the vector integrals are oriented by `S_u × S_v`, not
 * by the face (`TrimmedRailImpl.flux`).
 */
function regionMeasure(mesh: HalfEdgeMesh, face: Face, origin: Vector3 | null): RegionMeasure | null {
    // The integrand is integrated on the true surface; what is left is
    // the boundary's chords, whose `(u, v)` slivers shrink with the chord
    // sag. A quarter of the deviation quarters them, so `(4·fine −
    // coarse) / 3` cancels the leading term (Richardson).
    const coarse = tiledMeasure(mesh, face, AREA_DEVIATION, origin);
    const fine = coarse && tiledMeasure(mesh, face, AREA_DEVIATION_FINE, origin);
    if (!coarse || !fine) return coarse;
    const x = (f: number, c: number): number => (4 * f - c) / 3;
    return {
        area: x(fine.area, coarse.area),
        flux: x(fine.flux, coarse.flux),
        vectorArea: fine.vectorArea.multiplyScalar(4).sub(coarse.vectorArea).divideScalar(3),
    };
}

/** The face's {@link SurfaceMoments} about `origin` as {@link regionMeasure} (oriented by `S_u × S_v`). */
function regionMoments(mesh: HalfEdgeMesh, face: Face, origin: Vector3): SurfaceMoments | null {
    const coarse = newMoments();
    if (!tiledMeasure(mesh, face, AREA_DEVIATION, origin, coarse)) return null;
    const fine = newMoments();
    return tiledMeasure(mesh, face, AREA_DEVIATION_FINE, origin, fine) ? richardsonMoments(fine, coarse) : coarse;
}

/** {@link regionMeasure} on one tiling; each sample also added to `sink` when given. */
function tiledMeasure(
    mesh: HalfEdgeMesh, face: Face, deviation: ChordDeviation, origin: Vector3 | null, sink?: SurfaceMoments,
): RegionMeasure | null {
    if (face.surface.kind !== 'trimmed-rail') return null;
    const rails = face.surface.rails;
    const pass = deviation === AREA_DEVIATION_FINE ? 2 : 1;
    const samplesOf = (he: HalfEdge) => cutCurveAreaSamples(mesh, he, deviation, AREA_DEVIATION, pass);
    const circle = circularRegion(rails); // A cylinder or cone: Green's theorem on the loops, no tiling.
    if (circle) {
        const placed = placeLoops({ rails, N: 2, vGrid: null } as RailFrame, loopsOf(mesh, face), samplesOf, (p) => p);
        return placed && circle(placed.rings, origin, sink);
    }
    const r = uvTriangles(mesh, face, deviation, false, samplesOf);
    if (!r) return null;
    const o = origin ?? new Vector3();
    const vectorArea = new Vector3();
    const n = new Vector3();
    let area = 0, flux = 0;
    for (const [a, b, c] of r.tris) {
        const jac = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        let sumA = 0, sumF = 0;
        for (const [l1, l2, w] of TRI_QUAD) {
            const u = a[0] + l1 * (b[0] - a[0]) + l2 * (c[0] - a[0]);
            const v = a[1] + l1 * (b[1] - a[1]) + l2 * (c[1] - a[1]);
            const { su, sv } = railPairPartials(rails, u, v);
            n.crossVectors(su, sv);
            const len = n.length();
            sumA += w * len;
            if (origin) {
                vectorArea.addScaledVector(n, 0.5 * jac * w);
                const p = railPairPoint(rails, u, v).sub(o);
                sumF += w * p.dot(n);
                // The area sums signed `jac` (the tiling is signed), as above.
                if (sink) addMomentVectors(sink, p, n.multiplyScalar(0.5 * jac * w), 0.5 * jac * w * len);
            }
        }
        area += 0.5 * jac * sumA;
        flux += 0.5 * jac * sumF;
    }
    return { area, flux, vectorArea };
}

// ─── ADR-043 policy ──────────────────────────────────────────────

const ZERO = TOLERANCES.zeroVectorLength;

function onFace(face: Face, pred: (h: HalfEdge) => boolean): boolean {
    const heads = face.outerLoop ? [face.outerLoop, ...face.innerLoops] : [...face.innerLoops];
    return heads.some((head) => walkLoop(head).some(pred));
}

/**
 * The ADR-043 policy for `trimmed-rail`. The face's one invariant is
 * surface incidence: its boundary vertices stay on the surface it
 * carries. Moving one on its own lifts the face off that surface.
 */
function analyzeEdit(face: Face, edit: TopologyEdit): EditAnalysis {
    const permit = (userExplanation: string): EditAnalysis =>
        ({ resultKind: 'trimmed-rail', brokenInvariants: [], permitted: 'permit', userExplanation });
    const reject = (detail: string): EditAnalysis => ({
        resultKind: 'trimmed-rail',
        brokenInvariants: [{ invariant: 'rail-surface-incidence', severity: 'error', detail }],
        permitted: 'reject',
        userExplanation:
            'This would pull a curved face off the surface it lies on. Move the whole solid instead.',
    });
    switch (edit.kind) {
        case 'translate-vertex':
            return edit.delta.length() > ZERO && onFace(face, (h) => h.vertex === edit.vertex)
                ? reject('A boundary vertex would leave the rail-pair surface.')
                : permit('The vertex stays on the surface.');
        case 'translate-edge':
            return edit.delta.length() > ZERO && onFace(face, (h) => edgeOf(h) === edgeOf(edit.edge))
                ? reject('A boundary edge would leave the rail-pair surface.')
                : permit('The edge stays on the surface.');
        case 'translate-face':
            return edit.delta.length() > ZERO && edit.face === face
                ? reject('The face would leave the rail-pair surface.')
                : permit('The face stays on the surface.');
        case 'rotate-face':
            return edit.face === face && Math.abs(edit.angle) > ZERO
                ? reject('The face would leave the rail-pair surface.')
                : permit('The face stays on the surface.');
        case 'collapse-edge':
            return onFace(face, (h) => edgeOf(h) === edgeOf(edit.edge))
                ? reject('Collapsing a boundary edge moves its vertex off the rail-pair surface.')
                : permit('The edge is not on this face.');
        case 'split-face-by-edge':
            return {
                resultKind: 'trimmed-rail',
                brokenInvariants: [],
                permitted: 'confirm',
                userExplanation: 'Both halves stay on the curved surface; the new edge is a chord across it.',
            };
        default:
            return permit('The face stays on its surface.');
    }
}

/** A closed surface's loops never cross `u = 0`: exported for the re-fit.
 * @internal */
export function railsAreClosed(rails: RailPairValue): boolean {
    return railPairIsClosed(rails, TRIMMED_RAIL_ON_SURFACE_REL * railPairScale(rails));
}

/** Everything but `offset`, which `DevelopedArcTrim` adds (`TrimmedRailOffset`
 * imports this module).
 * @internal */
export const TRIMMED_RAIL_IMPL: Omit<TrimmedRailImpl, 'offset'> = {
    validateTrimmedRailFaces,
    analyzeEdit,
    raycast: raycastTrimmedRail,
    contains: containsPoint,
    railView: railViewOf,
    isRailView: isRailViewFace,
    fill: fillTriangles,
    area: surfaceArea,
    flux: (mesh, face, origin) => regionMeasure(mesh, face, origin),
    moments: regionMoments,
    loopUV,
    apexEnds,
};
