/**
 * The one reader of how far apart two things may stand at an edge or a
 * vertex and still be judged touching: every validator rule that asks "is
 * this end at its vertex?", "is this vertex on its face?" or "is this
 * curve on its face?" reads its widening here, and so does the imprint
 * when it moves a seam's end onto a vertex.
 *
 * Three stored records widen a band, each for its own reason:
 *
 * - an entity tolerance (ADR-126 D2): `HalfEdge.tol`, the radius of a tube
 *   about the edge's curve; a vertex's is its own where it stores one, else
 *   the largest of its edges' (a vertex's is never below its edges', as in
 *   Jackson's local tolerances);
 * - a trim tube (ADR-041(b), amended 2026-11-13): `paramTrim.tolerance`,
 *   how far a trimmed edge's 3D curve may stand off its trim on the
 *   surface; a vertex stands in twice the widest tube of its edges, or the
 *   one its seam partner on the other solid lent it during a Boolean
 *   (`lendSeamTubes`);
 * - a glue gap (ADR-308): `HalfEdge.glued`, the gap a glued seam's two
 *   sides may stand apart by. No operation reads it to decide coincidence;
 *   the validator reads it at a vertex, where a glued corner may stand off
 *   the faces at it by the gap.
 *
 * Three families of question read them, each through its own readers:
 *
 * - is this one with that? (two vertices one point, rule 36; two faces
 *   lying on each other, rules 20 and 36, and the imprint's coplanar and
 *   cosurface bands; a tolerance an entity keeps, rule 35): the entity
 *   tolerance alone, {@link vertexTolerance}, {@link edgeTolerance},
 *   {@link loopTolerance}. A trim tube or a glue gap never makes two
 *   things one;
 * - is this end at its vertex, is this vertex on its face? (rules 21(b),
 *   24, 27(b), 28, 31, 37, 38, 39): {@link vertexCheckBand}; the imprint,
 *   moving a seam's end onto a vertex, reads {@link vertexBand}, the same
 *   band without the glue gap;
 * - is this curve on its face? (rules 21(c), 24, 27(c)):
 *   {@link edgeCheckBand}, and {@link chordCheckBand} for a chord of a
 *   loop's points; is this point on that edge? (the imprint, a point from
 *   either face): {@link edgeTube}.
 *
 * Before this module each rule combined these on its own, and two rules
 * answered one question two ways (rule 39 read an ellipse's end without
 * the vertex tolerance rule 31 read at an arc's; rule 24 read a vertex's
 * own tolerance, not its edges'; rule 37 read no trim tube at a
 * surface-intersection edge's end). `TouchBand.audit.test.ts` keeps every
 * validator rule reading these records through here.
 *
 * On the first-paint path (the validator is): it imports only the mesh's
 * types and the ring walk.
 *
 * @see ADR-126, ADR-041, ADR-308
 * @internal
 */
import { checkWork } from '../WorkLimits';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { RingLap } from './VertexRingWalk';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';

/** What the edges at a vertex carry: their widest tolerance, trim tube and glue gap. */
interface RingRecords { tol: number; tube: number; glue: number }

const NONE: RingRecords = Object.freeze({ tol: 0, tube: 0, glue: 0 });

/**
 * One walk of `v`'s stored ring (ADR-109), reading every edge at it. Stops
 * where the ring circles without coming back (`RingLap`), so a ring that
 * does not close (the validator's business) cannot hang a read.
 */
function ringRecords(v: Vertex): RingRecords {
    const start = v.halfEdge;
    if (!start) return NONE;
    let tol = 0, tube = 0, glue = 0;
    const lap = new RingLap(start);
    let h: HalfEdge | null = start;
    while (h) {
        if (h.tol !== undefined && h.tol > tol) tol = h.tol;
        const g = h.glued ?? h.twin?.glued;
        if (g !== undefined && g > glue) glue = g;
        const ta = h.paramTrim?.tolerance, tb = h.twin?.paramTrim?.tolerance;
        if (ta !== undefined && ta > tube) tube = ta;
        if (tb !== undefined && tb > tube) tube = tb;
        h = h.rotationNext;
        if (h === start || (h && lap.circled(h))) break;
    }
    return tol === 0 && tube === 0 && glue === 0 ? NONE : { tol, tube, glue };
}

// ─── Entity tolerance (ADR-126 D2) ────────────────────────────────────

/**
 * The largest edge tolerance at a vertex, 0 where every edge is exact.
 * @internal
 */
export function largestEdgeTolerance(v: Vertex): number {
    return ringRecords(v).tol;
}

/**
 * This edge's tolerance; 0 when it is exact.
 * @internal
 */
export function edgeTolerance(h: HalfEdge): number {
    return h.tol ?? 0;
}

/**
 * This vertex's tolerance: its own where it stores one, else the largest
 * of its edges'; 0 when it and they are exact.
 * @internal
 */
export function vertexTolerance(v: Vertex): number {
    return Math.max(v.tol ?? 0, ringRecords(v).tol);
}

/**
 * The widest tolerance of the half-edges `hes` and of the vertices they
 * end at ({@link vertexTolerance}): how far a face (or loop) of them is
 * placed only to within. 0 when all are exact.
 * @internal
 */
export function loopTolerance(hes: Iterable<HalfEdge>): number {
    let tol = 0;
    for (const h of hes) tol = Math.max(tol, h.tol ?? 0, vertexTolerance(h.vertex));
    return tol;
}

/**
 * Whether any edge or vertex of the mesh carries a tolerance.
 * @internal
 */
export function meshHasTolerance(mesh: HalfEdgeMesh): boolean {
    for (const h of mesh.halfEdges.values()) if (h.tol !== undefined) return true;
    for (const v of mesh.vertices.values()) if (v.tol !== undefined) return true;
    return false;
}

/**
 * The largest tolerance of any edge or vertex of `meshes`; 0 when all are
 * exact. ADR-126 D7: the BSP fallback welds at it.
 * @internal
 */
export function largestTolerance(meshes: readonly HalfEdgeMesh[]): number {
    let tol = 0;
    for (const m of meshes) {
        for (const h of m.halfEdges.values()) if (h.tol !== undefined && h.tol > tol) tol = h.tol;
        for (const v of m.vertices.values()) if (v.tol !== undefined && v.tol > tol) tol = v.tol;
    }
    return tol;
}

// ─── Trim tube (ADR-041(b)) ───────────────────────────────────────────

/**
 * The widest trim tube at `v`: the largest `paramTrim.tolerance` of either
 * half of any edge at it, or what `lent` lends it, whichever is wider; 0
 * where there is neither. ({@link vertexBand} counts it twice: a vertex
 * covers the tube on both sides of it.)
 * @internal
 */
export function vertexTube(v: Vertex, lent?: ReadonlyMap<Vertex, number>): number {
    return Math.max(ringRecords(v).tube, lent?.get(v) ?? 0);
}

/**
 * The tube about an edge, for a point that may come from either face at
 * it: its tolerance, or the wider trim tube of its two halves (an imported
 * trimmed face's, ADR-041(b) 2026-10-20); 0 for an exact edge. The
 * imprint's on-edge tests widen by it (`ImprintTubes.tubeOf`).
 * @internal
 */
export function edgeTube(h: HalfEdge): number {
    return Math.max(h.tol ?? 0, h.paramTrim?.tolerance ?? 0, h.twin?.paramTrim?.tolerance ?? 0);
}

// ─── The bands ────────────────────────────────────────────────────────

/**
 * The band a curve's end may stand off `v` in, and `v` off the faces at
 * it, beyond the faces' own relative bands: twice its widest trim tube
 * plus its tolerance (ADR-041(b) amended; ADR-126 D8). Read by the
 * imprint when it moves a seam's end onto a vertex; the validator reads
 * {@link vertexCheckBand}, which is never narrower. 0 at an exact vertex.
 * `lent` is the Boolean's lent tubes (`lendSeamTubes`), when it has any.
 * @internal
 */
export function vertexBand(v: Vertex, lent?: ReadonlyMap<Vertex, number>): number {
    // A checkpoint of a verb its caller may stop (`WorkLimits.ts`): read for every seam the imprint checks.
    checkWork();
    const r = ringRecords(v);
    return 2 * Math.max(r.tube, lent?.get(v) ?? 0) + Math.max(v.tol ?? 0, r.tol);
}

/**
 * The band every validator rule allows at `v`, beyond its own relative
 * band: for a curve's end at `v` (rules 28, 31, 37, 38, 39), and for `v`
 * on each face at it (rules 21(b), 24, 27(b)). {@link vertexBand},
 * with the gap of a glued seam at `v` (ADR-308) read as a tolerance:
 * `2 · tube + max(tolerance, glue gap)`. 0 at an exact, unglued vertex.
 * @internal
 */
export function vertexCheckBand(v: Vertex, lent?: ReadonlyMap<Vertex, number>): number {
    const r = ringRecords(v);
    return 2 * Math.max(r.tube, lent?.get(v) ?? 0) + Math.max(v.tol ?? 0, r.tol, r.glue);
}

/**
 * The band every validator rule allows a half-edge's curve off its face,
 * beyond its own relative band: the edge's tolerance or this half's trim
 * tube, whichever is wider (rules 24 and 27). Never wider than
 * {@link vertexCheckBand} at either end. 0 at an exact, untrimmed edge.
 * @internal
 */
export function edgeCheckBand(h: HalfEdge): number {
    return Math.max(h.tol ?? 0, h.paramTrim?.tolerance ?? 0);
}

/**
 * The band a chord `i → i + 1` of a face loop's points may stand off the
 * face by, beyond the rule's own (rule 21(c)): its edge's
 * ({@link edgeCheckBand}), and where either end is one of the loop's
 * corners, that corner's ({@link vertexCheckBand}), as the corner itself
 * may. `starts[k]` is where `loop[k]`'s points begin, at its origin; `n`
 * is the number of points. Read only for a chord already off, so an exact
 * loop pays nothing.
 * @internal
 */
export function chordCheckBand(
    loop: readonly HalfEdge[], starts: readonly number[], i: number, n: number, lent?: ReadonlyMap<Vertex, number>,
): number {
    let band = 0, owner = -1;
    const j = (i + 1) % n;
    for (let k = 0; k < starts.length; k++) {
        if (starts[k] <= i) owner = k;
        if (starts[k] !== i && starts[k] !== j) continue;
        const origin = loop[(k + loop.length - 1) % loop.length].vertex;
        band = Math.max(band, vertexCheckBand(origin, lent));
    }
    return owner >= 0 ? Math.max(band, edgeCheckBand(loop[owner])) : band;
}

/**
 * ADR-309 D2: whether `p` stands clear of both ends of `h` by `band` plus
 * each end's own band, as the sew joins ends: where an edge may be cut at
 * `p` rather than `p` taken as the end.
 * @internal
 */
export function clearOfEnds(h: HalfEdge, p: { distanceTo(q: Vertex['position']): number }, band: number): boolean {
    const o = h.twin?.vertex;
    return !!o && p.distanceTo(o.position) > band + vertexBand(o) && p.distanceTo(h.vertex.position) > band + vertexBand(h.vertex);
}

/**
 * ADR-309 D2: whether corners `a` and `b` are one point: within `band`
 * plus each one's own band, the same anywhere in space (a band that grows
 * with the distance from the origin joins corners far out that it keeps
 * apart near it).
 * @internal
 */
export function cornersMeet(a: Vertex, b: Vertex, band: number): boolean {
    return a === b || a.position.distanceTo(b.position) <= band + vertexBand(a) + vertexBand(b);
}

/** Coordinates carry rounding of a few ulps of their size. */
const COORD_ULPS = 64 * FLOAT64_EPSILON;

/**
 * The scale `TOLERANCES.radialJoinRel` is read against when joining a use
 * onto an edge: `max(1, length)`, the same anywhere in space (ADR-309),
 * and no less than the rounding the points' coordinates carry. It was
 * `max(1, |p|, length)`, a band that grew with the distance from the
 * origin: 1e5 out it joined uses 1e-4 off an edge that it keeps apart
 * near the origin.
 * @internal
 */
export function joinScale(length: number, ...points: ReadonlyArray<{ length(): number }>): number {
    let s = Math.max(1, length);
    for (const p of points) s = Math.max(s, p.length() * COORD_ULPS / TOLERANCES.radialJoinRel);
    return s;
}
