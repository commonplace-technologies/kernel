/**
 * A vertex the imprint puts on a `trimmed-patch` face's boundary edge, at
 * a point of the edge's curve. Rule 27(b) holds a boundary vertex to the
 * patch within the on-surface band (`TRIMMED_PATCH_ON_SURFACE_REL`), and
 * rule 27(c) lets the edge's curve stand off the patch by a chord's
 * sagitta between its ends. A vertex split into the curve's interior
 * stands off as the curve does there: NIST CTC 05's fillet edges, read
 * from STEP as Bézier curves along the patch's boundary, stand 1e-9 off
 * it, against a band of 1.25e-10. The vertex records that standoff as
 * its own tolerance (ADR-126 D2, D8: a tolerant vertex lies within its
 * tolerance of the face), so the rule reads what the edge already
 * allowed. A standoff past the edge's sagitta band is left for the rule
 * to report.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import type { Vector3 } from '../math/linear';
import type { TrimmedPatchFaceSurface, TrimmedRailFaceSurface } from './FaceSurface';
import { distanceToRailPair, projectToRailPair } from '../math/RailPairEval';
import { railPairScale } from '../math/RailPairScale';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { gridScale, projectToGrid } from '../math/GridSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';
import { setEdgeTolerance, setVertexTolerance } from './ToleranceOps';
import { distanceToNearestRail, liesOnRail } from './TrimmedRailOnRail';
import { hasRails } from './FaceSurface';
import { railEndBand } from './RailPairOfFace';
import { FLATNESS_CAP_WELDS, outlinePlane } from './FaceFlatness';
import { scaleFor } from '../math/ScaleRelativeTolerance';

/**
 * After `v` was split into the edge of `h`: on each `trimmed-patch` face
 * beside the edge that `v` stands off by more than the on-surface band
 * (and within the edge's sagitta band), the standoff becomes `v`'s
 * tolerance. So does its standoff from a flat face beside the edge, more
 * than that face's own band and within the welds' cap of `tol`, the band
 * that put it on the edge: a face 7 mm across, its curved side cut at a
 * corner solved 1.5e-7 off its plane on a part 130 mm across, held no
 * point any more, and the cut's next curves were skipped on it as outside
 * (ABC 00067966).
 * @internal
 */
export function tolerateSplitOffPatch(mesh: HalfEdgeMesh, h: HalfEdge, v: Vertex, tol: number): void {
    let gap = 0;
    for (const f of [h.face, h.twin?.face]) {
        const s = f?.surface;
        if (f && s?.kind === 'planar') {
            const pl = outlinePlane(mesh, f, tol);
            const d = pl ? Math.abs(pl.n.dot(v.position) - pl.d) : 0;
            if (d > TOLERANCES.facePlanarity * scaleFor(mesh.getFaceVertices(f, 'outer').map((c) => c.position))) gap = Math.max(gap, d);
            continue;
        }
        if (s?.kind !== 'trimmed-patch') continue;
        let scale = NaN;
        try { scale = gridScale(s.patch); } catch { continue; }
        if (!(scale > 0)) continue;
        const d = projectToGrid(s.patch, v.position).dist;
        if (d > TOLERANCES.railSurfaceIncidenceRel * scale && d <= TRIM_EDGE_SAG_REL * scale) gap = Math.max(gap, d);
    }
    if (gap > (v.tol ?? 0)) setVertexTolerance(v, gap);
    tolerateSplitOffRail(h, v);
}

/**
 * After an imprint split the tolerant edge of `h` at `v`: a wall built on
 * the edge as its rail borders the pieces as long as they run along that
 * rail (`liesOnRail`, validator rule 35). A cut's end is on the patch
 * across the edge, whose own boundary the edge may leave by more than its
 * tolerance (ABC 00064677: 1.3e-7 against 3.3e-8), and the pieces run to
 * it. Within the edge's sagitta band both pieces take that distance as
 * their tolerance.
 */
function tolerateSplitOffRail(h: HalfEdge, v: Vertex): void {
    if (h.tol === undefined) return;
    for (const x of [h, h.twin]) {
        const face = x?.face, s = face?.surface;
        if (!x || !face || s?.kind !== 'trimmed-rail') continue;
        const pieces = [x, x.vertex === v ? x.next : x.prev].filter((p): p is HalfEdge => !!p && (p.vertex === v || p.twin?.vertex === v));
        if (pieces.every((p) => liesOnRail(face, p))) continue;
        const gap = distanceToNearestRail(s.rails, v.position);
        if (!(gap > h.tol && gap <= TRIM_EDGE_SAG_REL * railPairScale(s.rails))) continue;
        const was = pieces.map((p) => p.tol);
        pieces.forEach((p) => setEdgeTolerance(p, gap));
        if (!pieces.every((p) => liesOnRail(face, p))) pieces.forEach((p, i) => setEdgeTolerance(p, was[i]));
    }
}

/**
 * After `splitEdge` put `v` on a straight edge of a `trimmed-rail` face:
 * rule 21 lets the edge stand off the face's surface by a chord's
 * sagitta between its corners, and a vertex split into the chord stands
 * off as the chord does there (fuzz hunt bucket 0cd1dc38f7: a line drawn
 * across a nearly flat cone strip, 4.6e-9 off it at the split, against a
 * band of 3.1e-9). The standoff, more than the on-surface band and within
 * the sagitta band, becomes `v`'s tolerance, as
 * {@link tolerateSplitOffPatch} does on a `trimmed-patch` face.
 * @internal
 */
export function tolerateSplitOffRails(h: HalfEdge, v: Vertex): void {
    let gap = 0;
    for (const f of [h.face, h.twin?.face]) {
        const s = f?.surface;
        if (s?.kind !== 'trimmed-rail') continue;
        const scale = railPairScale(s.rails);
        if (!(scale > 0)) continue;
        const d = distanceToRailPair(s.rails, v.position);
        if (d > TOLERANCES.railSurfaceIncidenceRel * scale && d <= TRIM_EDGE_SAG_REL * scale) gap = Math.max(gap, d);
    }
    if (gap > (v.tol ?? 0)) setVertexTolerance(v, gap);
}

/**
 * A charted intersection edge (`patch-intersection`, `surface-intersection`)
 * put between `vA` and `vB` whose ends still miss them once solved onto
 * them (`chartOntoEnds`): the vertex lies on the edge the cut ended at but
 * not on both of the chart's surfaces (ABC 0007 00070288: a wall × patch
 * cut ending 9.6e-10 off the floor's line edge it splits; ends welded at
 * an unflat face's edge, `weldEndsInTubes`). A miss within the welds'
 * cap of `reach`, the band that put the end on the vertex, becomes the
 * vertex's tolerance (ADR-126 D8), so the end check reads what the cut allowed.
 * Returns `curve`.
 * @internal
 */
export function tolerateChartEndMiss(curve: EdgeCurve, vA: Vertex, vB: Vertex, reach: number): EdgeCurve {
    if (!(reach > 0) || (curve.type !== 'patch-intersection' && curve.type !== 'surface-intersection')) return curve;
    const ends = curve.type === 'patch-intersection'
        ? [curve.points[0], curve.points[curve.points.length - 1]]
        : surfaceIntersectionImplOrNull()?.pointsAt(curve, [0, 1]);
    if (!ends || ends.length !== 2) return curve;
    const [first, last] = ends;
    const forward = first.distanceToSquared(vA.position) + last.distanceToSquared(vB.position)
        <= first.distanceToSquared(vB.position) + last.distanceToSquared(vA.position);
    const pairs: Array<[Vertex, number]> = forward
        ? [[vA, first.distanceTo(vA.position)], [vB, last.distanceTo(vB.position)]]
        : [[vB, first.distanceTo(vB.position)], [vA, last.distanceTo(vA.position)]];
    // The band the end check reads an end in: for a `surface-intersection`
    // edge, validator rule 37's, of the surfaces' size. Not of the vertex's
    // distance from the origin, which turns a miss into no miss when the
    // solids are moved away from it (OCCT `bop*_simple` ZF1 turned and
    // moved: a 6.2e-9 miss against a band of 6e-9 read as 6e-8).
    const band = (v: Vertex): number => TOLERANCES.railSurfaceIncidenceRel * (curve.type === 'surface-intersection'
        ? Math.max(railPairScale(curve.surfaces[0]), railPairScale(curve.surfaces[1]))
        : v.position.length());
    for (const [v, miss] of pairs) {
        if (miss > band(v) && miss <= FLATNESS_CAP_WELDS * reach && miss > (v.tol ?? 0)) setVertexTolerance(v, miss);
    }
    return curve;
}

/**
 * A face the imprint carries by value as a `trimmed-patch` (from a
 * `nurbs-surface-bicubic` face, whose corners no rule holds to the
 * surface): each corner off the patch by more than the on-surface band
 * records that standoff as its tolerance. A corner is where the face's
 * edges end, so it may stand as far off as {@link tolerateSplitOffPatch}
 * lets a point of those edges stand: rule 21's chord sag (ABC 00069950: a
 * circle's corners 1.37e-11 off its NURBS cylinder, at a band of
 * 1.366e-11; ABC 00062776: a corner 4.12e-11 off, at 1.53e-11, where the
 * face's own edges run up to it 4.1e-11 off the patch). Returns `s`.
 * @internal
 */
export function tolerateCornersOffPatch(f: Face, s: TrimmedPatchFaceSurface): TrimmedPatchFaceSurface {
    if (f.surface.kind !== 'nurbs-surface-bicubic') return s; // a trimmed patch already held its corners
    let scale = NaN;
    try { scale = gridScale(s.patch); } catch { return s; }
    tolerateCorners(f, scale, (p) => projectToGrid(s.patch, p).dist, undefined, TRIM_EDGE_SAG_REL * scale);
    return s;
}

/**
 * A face the imprint carries by value as a `trimmed-rail` (from a `ruled`
 * or `developable-bezier` face, whose corners the rule held to its own
 * rails): each corner off the rail pair by more than the on-surface band,
 * by no more than rounding, records that standoff as its tolerance, as
 * {@link tolerateCornersOffPatch} does (ABC 00060088: a ruled wall's
 * corner 3.86e-13 off its rails, at a band of 3.69e-13). Returns `s`.
 * @internal
 */
export function tolerateCornersOffRails(f: Face, s: TrimmedRailFaceSurface): TrimmedRailFaceSurface {
    const was = f.surface;
    if (was.kind === 'trimmed-rail') return s; // a trimmed rail face already held its corners
    // A corner at a rail's end stood off its rails as far as rule 31 lets
    // the rail's curve end off it (ABC 0007 00077020: a cylinder wall's
    // arcs 3e-11 off their vertices, a band of 8e-12, more than the
    // rounding bands below): that band is its allowance too.
    const ends = new Map<Vertex, number>();
    if (hasRails(was)) {
        for (const r of [was.railA, was.railB]) {
            const b = railEndBand(r);
            for (const v of [r.vertex, r.twin?.vertex]) if (v) ends.set(v, Math.max(ends.get(v) ?? 0, b));
        }
    }
    tolerateCorners(f, railPairScale(s.rails), (p) => projectToRailPair(s.rails, p).dist, ends);
    return s;
}

/**
 * Each corner of `f` within `reach` of its surface (at `dist`; by default
 * {@link CORNER_ROUNDING_BANDS} bands), or within its allowance in `ends`,
 * takes its standoff as tolerance.
 */
function tolerateCorners(f: Face, scale: number, dist: (p: Vector3) => number, ends?: ReadonlyMap<Vertex, number>, reach?: number): void {
    if (!(scale > 0)) return;
    const band = TOLERANCES.railSurfaceIncidenceRel * scale, cap = reach ?? CORNER_ROUNDING_BANDS * band;
    for (const start of [f.outerLoop, ...f.innerLoops]) {
        let h = start;
        for (let n = 0; h && n < CORNER_WALK_BOUND; n++) {
            const v = h.vertex, d = dist(v.position);
            if (d > band && d <= Math.max(cap, ends?.get(v) ?? 0) && d > (v.tol ?? 0)) setVertexTolerance(v, d);
            h = h.next;
            if (h === start) break;
        }
    }
}

/**
 * How many on-surface bands off its rails a corner may stand and still
 * read as rounding; one further off stays refused, as it was.
 */
const CORNER_ROUNDING_BANDS = 2;

/** Corners a loop walk visits at most. */
const CORNER_WALK_BOUND = 100000;
