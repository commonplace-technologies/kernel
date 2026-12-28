/**
 * ADR-108 K4 — the grid kinds on their own cells, and the `trimmed-patch`
 * face kind. Rides in the developed-arc chunk (registered as
 * `DEVELOPED_ARC_IMPL.gridPatch`), off first paint; `TrimmedPatchCore.ts`
 * is the eager seam.
 *
 * A grid-kind face (`tangent-developable`, `rational-bezier-bicubic-patch`,
 * `nurbs-surface-bicubic`) and a `trimmed-patch` face (a region of one,
 * carried by value) are emitted the same way:
 *
 *  1. the face's loops are placed in the surface's unit domain, from the
 *     samples its edges carry (`placeGridLoops`; each sample projected
 *     onto the surface, read on from the one before it);
 *  2. every rim segment is split at the cell lines it crosses, and the
 *     split samples are published on the EDGE, so the face across reads
 *     the same points (`splitGridRim`);
 *  3. the region is triangulated cell by cell (`GridRegionTrim`), each
 *     triangle inside one cell, so the chord budget holds both ways.
 *
 * A face whose outer loop runs clockwise in `(u, v)` faces `−(S_u × S_v)`;
 * its triangles are wound the other way.
 *
 * Also here: validator rule 27, the ADR-043 policy for `trimmed-patch`,
 * the standalone fill, the area, and point-in-face. The BSP gateway imports
 * the shared pieces directly (it is lazy already).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EditAnalysis, TopologyEdit } from './FaceKindInvariantPolicy';
import { sampleHalfEdgeUniform, tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf, edgeDeviation, sizeDeviation, type ChordDeviation } from './RenderDeviation';
import {
    type GridSurfaceValue,
    gridScale,
    gridSurfaceEval,
    gridPieceLines,
    isGridSurface,
} from '../math/GridSurface';
import { projectToSurface } from '../math/CurveSurfaceSolve';
import { projectFromSeed } from '../math/SurfaceProjectionRefine';
import {
    evenGrid,
    gridCrossings,
    mergeGridLines,
    snapToGridLines,
    triangulateGridRegion,
} from '../math/GridRegionTrim';
import type { UvPoint, UvTriangle } from '../math/RuledStripTrim';
import { insideLongRingUv, insideRingUv as uvInRing, shoelaceAreaUv as ringArea } from '../math/PlanarPolygon';
import { uvBentPolyline } from './TrimmedPatchUvChords';
import { nearLoopsOf } from './TrimmedPatchNearLoops';
import { edgeReader, newEdgeReads, unitIn, type EdgeReads } from './TrimmedPatchEdgeReads';
import type { ParametricTrimCurve } from './ParametricTrim';
import { edgeCheckBand, edgeTolerance, vertexCheckBand, vertexTube } from './TouchBand';
import { TOLERANCES } from '../math/KernelTolerances';
import { RESIDUAL_REL, scaleFor } from '../math/ScaleRelativeTolerance';
import type { GridPatchImpl, RegionMeasure } from './TrimmedPatchCore';
import {
    M_Q, M_VEC, addMomentSample, addMomentVectors, axpyMoments, newMoments, richardsonMoments, type SurfaceMoments,
} from './SurfaceMoments';
import { openGridPole } from './TrimmedPatchPole';
import { onRim, resetRimParams, rimAtFraction, rimCrossing } from './TrimmedPatchRimCrossing';
import { GRID_UV_SNAP, neighborLineReach, onNeighborLine, mergedSample, straightenIsoEdges } from './IsoEdgeStraighten';
import { uLinesFromWall } from './FixedSideCover';
import { evenGridWithin, gridCountsWithin, uvBoxOf, type UvBox } from './GridLinesWithin';
import { sameTrimValue, trimDeviation, trimEndTolerance, trimUVsOf, usableTrim, usableTrims } from './ParametricTrimEval';
import { recordBoundaryTrims } from './GridBoundaryTrim';
import { gridPoles, projectNearPole, vertexDistanceToGrid } from './TrimmedPatchProjection';
import { bandPairs, cuspPairs, ringIsSimple, tangentCusps, untangleRing } from './TrimmedPatchCusp';
import { KeyWriter } from '../math/FaceContentKey';
import { RING_DIGEST, sameRingKey, writeRingKey } from './TrimmedPatchRingKey';
import { surfacePartialsInto, surfacePointInto } from '../math/SurfaceEvalInto';
import { RENDER_CELL_ASPECT, TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';
import { say, sentences } from '../messages/say'; import * as libm from '../math/fdlibm';

// ─── Tolerances ──────────────────────────────────────────────────────

/** A boundary vertex is ON the surface within this fraction of its scale.
 * @internal */
const TRIMMED_PATCH_ON_SURFACE_REL = TOLERANCES.railSurfaceIncidenceRel;

/** A boundary edge may stand off the surface by a chord's sagitta
 * (relative to the surface's scale), as rule 21 allows a rail pair's.
 * @internal */
const TRIMMED_PATCH_EDGE_SAG_REL = TRIM_EDGE_SAG_REL;

/** {@link GRID_UV_SNAP}: a ring point this close to a cell line is on it. */
const SNAP = GRID_UV_SNAP;
const MIN_RENDER_CELLS = 4;
const MAX_RENDER_CELLS = 128;
/** `gridCellCounts`' options for the render and area cells: the cap is on
 * the whole grid's cells, and a cell sags at most {@link RENDER_CELL_ASPECT}
 * of its width. */
const RENDER_CELL_SHAPE = { cells: true, aspect: RENDER_CELL_ASPECT };
/** Samples per edge for a face's extent ({@link trimmedPatchCellDeviation}). */
const EXTENT_SAMPLES = 9;

// ─── The surface of a face ───────────────────────────────────────────

/** The grid surface a face is emitted on: its own descriptor, or a
 * `trimmed-patch` face's `patch`. `null` for any other face.
 * @internal */
export function gridSurfaceOfFace(face: Face): GridSurfaceValue | null {
    const s = face.surface;
    if (s.kind === 'trimmed-patch') return s.patch;
    return isGridSurface(s) ? s : null;
}

/** Is the surface linear in `v` (one cell suffices that way)? A tangent
 * developable `c(t) + s·c′(t)` is. */
function linearInV(g: GridSurfaceValue): boolean {
    return g.kind === 'tangent-developable';
}

/**
 * Extra cell lines for a grid face: `u` / `v` lines that must be grid
 * lines, and, where they come from a FIXED neighbor's samples along a
 * domain side ({@link fixedSideLines}), the span of each such run in that
 * direction: no even line is drawn strictly inside a span, since it would
 * meet the side between two of the neighbor's samples.
 * @internal
 */
export interface GridExtraLines {
    u: number[];
    v: number[];
    uFixed?: readonly (readonly [number, number])[];
    vFixed?: readonly (readonly [number, number])[];
}

/** The even lines of `grid` not strictly inside any of `spans`. */
function outsideFixedSpans(grid: readonly number[], spans: GridExtraLines['uFixed']): number[] {
    if (!spans || spans.length === 0) return [...grid];
    return grid.filter((x) => !spans.some(([a, b]) => x > a + SNAP && x < b - SNAP));
}

/**
 * The cell lines of a grid surface for a chord budget: even in each
 * direction (one cell in `v` where the surface is linear in `v`), plus any
 * `extra` lines (where a fixed neighbor's samples must be grid points),
 * with no even line inside a fixed run's span.
 * `shape`: `gridCellCounts`' options; `within`, the face's box, to count the cap over it.
 * @internal
 */
export function gridLinesFor(
    g: GridSurfaceValue,
    deviation: number,
    lo: number,
    hi: number,
    extra: GridExtraLines = { u: [], v: [] },
    shape: { cells?: boolean; aspect?: number } = {}, within: UvBox | null = null,
): { uGrid: number[]; vGrid: number[] } {
    const [nu, nv] = gridCountsWithin(g, deviation, lo, hi, shape, within);
    // ADR-028 R4 slice 3 — a revolved patch beside a wall that fixed its rim samples takes
    // its `u` cells from those samples alone: an even line between two of them would cut the
    // rim where the wall has no point. The walls of one revolve sample their circles at one
    // count (`shareGridCounts`), so the samples on both rims agree (`uLinesFromWall`).
    if (uLinesFromWall(g, extra)) {
        return { uGrid: mergeGridLines([0, 1], extra.u), vGrid: mergeGridLines(evenGridWithin(nv, within?.v), extra.v) };
    }
    return {
        uGrid: mergeGridLines(outsideFixedSpans(evenGridWithin(nu, within?.u), extra.uFixed), extra.u),
        vGrid: mergeGridLines(outsideFixedSpans(linearInV(g) ? evenGrid(1) : evenGridWithin(nv, within?.v), extra.vFixed), extra.v),
    };
}

// ─── Loops in the unit domain ────────────────────────────────────────

/**
 * Unit `(u, v)` of a closed chain of on-surface points, each projected
 * from the one before it (the first from a coarse search).
 * @internal
 */
export function gridLoopUV(g: GridSurfaceValue, pts: readonly Vector3[]): UvPoint[] {
    return keptUV(g, [], [pts], () => searchGridLoopUV(g, pts));
}

function searchGridLoopUV(g: GridSurfaceValue, pts: readonly Vector3[]): UvPoint[] {
    const s = gridSurfaceEval(g);
    const du = s.u1 - s.u0, dv = s.v1 - s.v0;
    const out: UvPoint[] = [];
    // A cap's pole has no `u` of its own (ADR-028 R4 slice 3): the point
    // after it is found by the coarse search, not from the pole's `u`,
    // which near the pole moves the point by almost nothing.
    const poles = gridPoles(g);
    let prev: { u: number; v: number } | undefined;
    for (const p of pts) {
        const q = prev || poles.length === 0 ? projectToSurface(s, p, prev) : projectNearPole(g, p, 0);
        prev = poles.some((pole) => pole.at(p)) ? undefined : { u: q.u, v: q.v };
        const x = Math.min(1, Math.max(0, (q.u - s.u0) / du));
        const y = Math.min(1, Math.max(0, (q.v - s.v0) / dv));
        out.push([x, y]);
    }
    return out;
}

/**
 * Unit `(u, v)` of a loop's points: each half-edge's points but its last,
 * in order. A half-edge that carries a trim its face can use (ADR-006
 * addendum, `ParametricTrim.ts`) is read along the trim; any other point
 * is projected onto the surface from the one before it, as
 * {@link gridLoopUV} does (which is all a loop with no trim gets).
 * @internal
 */
function loopUV(g: GridSurfaceValue, loop: readonly HalfEdge[], per: readonly (readonly Vector3[])[]): UvPoint[] {
    const trims = usableTrims(loop, g);
    if (trims.every((t) => !t)) {
        const flat: Vector3[] = [];
        for (const pts of per) for (let i = 0; i + 1 < pts.length; i++) flat.push(pts[i]);
        return gridLoopUV(g, flat);
    }
    return keptUV(g, trims, per, () => searchLoopUV(g, trims, per));
}

/**
 * Loops placed on their surfaces ({@link loopUV}, {@link gridLoopUV}),
 * kept per surface evaluator: `gridSurfaceEval` keeps one per surface
 * while every number of the surface is the same, so a surface edited in
 * place reads afresh. An answer is reused when the trims are the same
 * values (a copy's too: `sameTrimValue`) and every point is the same number. Each point placed is a
 * search of the surface (a trim's nearest parameter, or a projection),
 * tens of evaluations, and a face is placed again by every tessellation
 * of it: an edit's check measures the whole solid's volume, and a closed
 * band's reach (`ClosedBandReach.ts`) is twenty such checks, each placing
 * every face the slide did not touch as it was.
 */
const KEPT_UV = new WeakMap<object, Array<{ trims: readonly (ParametricTrimCurve | null)[]; key: Float64Array; uv: UvPoint[] }>>();

/** Placements {@link KEPT_UV} keeps per surface: a face's loops, read at a few chord budgets. */
const KEPT_UV_PER_SURFACE = 16;

function keptUV(
    g: GridSurfaceValue,
    trims: readonly (ParametricTrimCurve | null)[],
    per: readonly (readonly Vector3[])[],
    search: () => UvPoint[],
): UvPoint[] {
    const surf = gridSurfaceEval(g);
    let n = per.length;
    for (const pts of per) n += 3 * pts.length;
    const key = new Float64Array(n);
    let k = 0;
    for (const pts of per) {
        key[k++] = pts.length;
        for (const p of pts) { key[k++] = p.x; key[k++] = p.y; key[k++] = p.z; }
    }
    const list = KEPT_UV.get(surf) ?? [];
    const hit = list.find((e) => sameTrims(e.trims, trims) && sameNumbers(e.key, key));
    if (hit) return hit.uv.map((q) => [q[0], q[1]]);
    const uv = search();
    if (list.length >= KEPT_UV_PER_SURFACE) list.shift();
    list.push({ trims: [...trims], key, uv: uv.map((q) => [q[0], q[1]]) });
    KEPT_UV.set(surf, list);
    return uv;
}

function sameTrims(a: readonly (ParametricTrimCurve | null)[], b: readonly (ParametricTrimCurve | null)[]): boolean {
    return a.length === b.length && a.every((t, i) => sameTrimValue(t, b[i]));
}

/** Equal numbers, `NaN` matching `NaN`. */
function sameNumbers(a: Float64Array, b: Float64Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(a[i] !== a[i] && b[i] !== b[i])) return false;
    return true;
}

function searchLoopUV(g: GridSurfaceValue, trims: readonly (ParametricTrimCurve | null)[], per: readonly (readonly Vector3[])[]): UvPoint[] {
    const out: UvPoint[] = [];
    // The evaluator once: each lookup compares every number of the surface.
    const s = gridSurfaceEval(g);
    let prev: { u: number; v: number } | undefined;
    per.forEach((pts, e) => {
        const trim = trims[e];
        if (pts.length < 2) return;
        if (trim) {
            const uv = trimUVsOf(g, trim, pts);
            for (let i = 0; i + 1 < uv.length; i++) out.push(unitIn(s, uv[i]));
            prev = { u: uv[uv.length - 1][0], v: uv[uv.length - 1][1] };
            return;
        }
        for (let i = 0; i + 1 < pts.length; i++) {
            const q = projectToSurface(s, pts[i], prev);
            prev = { u: q.u, v: q.v };
            out.push(unitIn(s, [q.u, q.v]));
        }
    });
    return out;
}

/** The point of the surface at unit `(x, y)`.
 * @internal */
export function gridPointAtUnit(g: GridSurfaceValue, x: number, y: number): Vector3 {
    return unitPointOf(g)(x, y);
}

/** {@link gridPointAtUnit} with the evaluator looked up once, for a
 * caller that reads many points of one surface. */
function unitPointOf(g: GridSurfaceValue): (x: number, y: number) => Vector3 {
    const s = gridSurfaceEval(g);
    return (x, y) => s.point(s.u0 + x * (s.u1 - s.u0), s.v0 + y * (s.v1 - s.v0));
}


/** Loops of a face: outer first, then inner. */
function loopsOf(mesh: HalfEdgeMesh, face: Face): HalfEdge[][] {
    const out: HalfEdge[][] = [mesh.getFaceHalfEdges(face, 'outer')];
    for (let li = 0; li < face.innerLoops.length; li++) out.push(mesh.getFaceHalfEdges(face, li));
    return out;
}

/** A placed face: its rings (outer first) and the sample at each ring point.
 * @internal */
export interface PlacedGridLoops<T> {
    rings: UvPoint[][];
    sampleAt: Map<string, T>;
    /** The outer ring runs clockwise: the face faces `−(S_u × S_v)`. */
    reversed: boolean;
    /** The `v`-sides the surface collapses to a point along (a revolved
     * cap's pole, a sphere's two; ADR-028 R4 slice 3), if any. */
    collapsedV?: readonly (0 | 1)[];
}

/**
 * A face's loops in the unit domain, from the samples its edges ended up
 * with, each ring point snapped onto a cell line it lies within rounding of.
 * With `neighborLines`, also {@link onNeighborLine}: for the Boolean's
 * fill only, whose weld and zip take in a sample the ring then drops; the
 * render soup has neither, and the face across would crack there. A sample
 * `uvOf` places (a crossing this face's own rim split minted) is put where
 * it was minted, not read back by projection. `isoWanderRel` is
 * `straightenIsoEdges`' wander fraction (its default when not given).
 * `null` when a loop is degenerate.
 * @internal
 */
export function placeGridLoops<T>(
    g: GridSurfaceValue,
    loops: readonly (readonly HalfEdge[])[],
    samplesOf: (he: HalfEdge) => readonly T[],
    posOf: (s: T) => Vector3,
    uGrid: readonly number[],
    vGrid: readonly number[],
    uvOf?: (s: T) => UvPoint | undefined,
    neighborLines = false,
    isoWanderRel?: number,
): PlacedGridLoops<T> | null {
    const sampleAt = new Map<string, T>();
    const rings: UvPoint[][] = [];
    for (const loop of loops) {
        const flat: Vector3[] = [];
        const flatS: T[] = [];
        const per: Vector3[][] = [];
        const starts: number[] = [];
        for (const he of loop) {
            const s = samplesOf(he);
            per.push(s.map(posOf));
            starts.push(flat.length);
            for (let i = 0; i + 1 < s.length; i++) { flat.push(posOf(s[i])); flatS.push(s[i]); }
        }
        if (flat.length < 3) return null;
        // A loop through a cap's pole reaches it at one sample, which
        // stands for the whole collapsed side (ADR-028 R4 slice 3).
        const straight = straightenIsoEdges(
            loopUV(g, loop, per).map((p, i) => uvOf?.(flatS[i]) ?? snapToGridLines(p, uGrid, vGrid, SNAP)),
            starts,
            isoWanderRel,
        );
        const placedUV = neighborLines ? onNeighborLine(straight, uGrid, vGrid) : straight;
        const { ring: raw, src } = openGridPole(g, placedUV, flat, uGrid);
        // Points a hair apart (two vertices the Boolean left at one place,
        // a crossing the converter merged with the vertex beside it) are
        // one ring point.
        const uv: UvPoint[] = [];
        raw.forEach((p, i) => {
            const last = uv[uv.length - 1];
            if (last && Math.abs(last[0] - p[0]) <= SNAP && Math.abs(last[1] - p[1]) <= SNAP) return;
            uv.push(p);
            sampleAt.set(`${p[0]}|${p[1]}`, flatS[src[i]]);
        });
        while (uv.length > 1 && Math.abs(uv[0][0] - uv[uv.length - 1][0]) <= SNAP && Math.abs(uv[0][1] - uv[uv.length - 1][1]) <= SNAP) uv.pop();
        if (uv.length < 3) return null;
        // Where the loop crosses itself as rule 27(d) lets it (a narrow face's two sides a hair the wrong way
        // round), the region is traced from the ring with the crossing undone.
        rings.push(untangleRing(uv, (p) => p));
    }
    if (rings.length === 0) return null;
    const a = ringArea(rings[0]);
    if (!(Math.abs(a) > 0)) return null;
    const poles = gridPoles(g);
    return { rings, sampleAt, reversed: a < 0, ...(poles.length ? { collapsedV: poles.map((p) => p.v) } : {}) };
}

/**
 * Split one loop's rim edges at the cell lines they cross. Returns the
 * new sample list for every edge that changed; an edge `skip` names is
 * left as it is.
 *
 * Each crossing is minted by `mintAt(point, uv)` at `uv` on the cell
 * line. `point` is on the face's surface there when that is on the edge
 * (a rim along a cell line, or the same surface across: both faces then
 * mint the same point), else the edge's own crossing of the line
 * ({@link rimCrossing}), else the edge's point as far between the two
 * samples, by parameter, as the line is between their `(u, v)`
 * ({@link rimAtFraction}: the trim and the projection of the edge can
 * disagree by more than a cell line's step). Not the surface point: the straight `(u, v)`
 * segment between two rim samples is not the image of the rim, so the
 * surface point sits off the rim, into this face, by the segment's sag.
 * Read by the face across, such a point folds the rim back on itself
 * (each face then covers a sliver past it, an edge four triangles share),
 * and a sample a hair from it on the same rim makes a T-junction.
 * @internal
 */
export function splitGridRim<T>(
    g: GridSurfaceValue,
    loop: readonly HalfEdge[],
    samplesOf: (he: HalfEdge) => readonly T[],
    posOf: (s: T) => Vector3,
    mintAt: (point: Vector3, uv: UvPoint) => T,
    skip: (he: HalfEdge) => boolean,
    uGrid: readonly number[],
    vGrid: readonly number[],
): Map<HalfEdge, T[]> {
    resetRimParams();
    try {
        return splitGridRimOnce(g, loop, samplesOf, posOf, mintAt, skip, uGrid, vGrid);
    } finally {
        // Emptied on the way out too: it holds the mesh's half-edges, and
        // held past the call it kept the last mesh read alive (a whole copy
        // of a large part per corpus push, ABC 00067529, 2026-11-16).
        resetRimParams();
    }
}

function splitGridRimOnce<T>(
    g: GridSurfaceValue,
    loop: readonly HalfEdge[],
    samplesOf: (he: HalfEdge) => readonly T[],
    posOf: (s: T) => Vector3,
    mintAt: (point: Vector3, uv: UvPoint) => T,
    skip: (he: HalfEdge) => boolean,
    uGrid: readonly number[],
    vGrid: readonly number[],
): Map<HalfEdge, T[]> {
    const out = new Map<HalfEdge, T[]>();
    const per = loop.map((he) => samplesOf(he));
    const flat: Vector3[] = [];
    const starts: number[] = [];
    per.forEach((s) => {
        starts.push(flat.length);
        for (let i = 0; i + 1 < s.length; i++) flat.push(posOf(s[i]));
    });
    if (flat.length < 2) return out;
    const uv = loopUV(g, loop, per.map((s) => s.map(posOf))).map((p) => snapToGridLines(p, uGrid, vGrid, SNAP));
    const poles = gridPoles(g);
    const reach = neighborLineReach(uGrid, vGrid);
    loop.forEach((he, e) => {
        if (skip(he)) return;
        const s = per[e];
        const n = s.length;
        if (n < 2) return;
        const edgeUV: UvPoint[] = [];
        for (let i = 0; i < n; i++) edgeUV.push(uv[(starts[e] + i) % flat.length]);
        // An end at a cap's pole has no `u` of its own: it is read at the
        // `u` of the edge's other end, so a meridian into the pole is not
        // split across cells as if it ran along the collapsed side.
        for (const pole of poles) {
            if (pole.at(posOf(s[0]))) edgeUV[0] = [edgeUV[1][0], pole.v];
            if (pole.at(posOf(s[n - 1]))) edgeUV[n - 1] = [edgeUV[n - 2][0], pole.v];
        }
        const samples: T[] = [s[0]];
        let changed = false;
        for (let i = 0; i + 1 < n; i++) {
            const a = edgeUV[i], b = edgeUV[i + 1];
            const p = posOf(s[i]), q = posOf(s[i + 1]);
            const crossings = gridCrossings(a, b, uGrid, vGrid, SNAP);
            const onSurface = crossings.map((c) => gridPointAtUnit(g, c[0], c[1]));
            // Where the edge's own crossing is not found (its trim and the
            // surface's projection of it disagree there), the rim point as
            // far along the segment, by parameter, as the crossing is along
            // `a → b`: on the edge, so the face across meets it.
            const alongRim = (k: number): Vector3 | null => {
                const c = crossings[k];
                const j = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 0 : 1;
                return rimAtFraction(he, p, q, (c[j] - a[j]) / (b[j] - a[j]));
            };
            const ordered = (pts: readonly Vector3[]): boolean => {
                const dir = q.clone().sub(p);
                const along = pts.map((x) => x.clone().sub(p).dot(dir));
                return along.every((t, k) => t > (k > 0 ? along[k - 1] : 0) && t < dir.lengthSq());
            };
            let points = onSurface.map((x, k) => (onRim(he, x, p, q) ? x : rimCrossing(g, he, p, q, a, b, crossings[k], uGrid) ?? alongRim(k) ?? x));
            // The edge's own crossings must run from `p` to `q` in the order
            // the cell lines do; two lines met a hair apart can come out the
            // other way round, and the rim would double back: then the
            // segment takes the rim points at the lines' fractions of it, or
            // failing those the surface points.
            if (!ordered(points)) {
                const byFraction = crossings.map((_, k) => alongRim(k));
                points = byFraction.every((x): x is Vector3 => x !== null) && ordered(byFraction) ? byFraction : onSurface;
            }
            // A crossing the placed ring would merge with a sample takes
            // its place, or is not minted beside a vertex (`mergedSample`).
            let dropQ = false;
            for (let k = 0; k < crossings.length; k++) {
                const at = mergedSample(crossings[k], a, b, uGrid, vGrid, reach);
                if (at === 'p') { if (i > 0 && samples.length > 1) samples[samples.length - 1] = mintAt(points[k], crossings[k]); }
                else if (at !== 'q' || i + 1 < n - 1) { samples.push(mintAt(points[k], crossings[k])); dropQ ||= at === 'q'; }
                changed = true;
            }
            if (dropQ) { edgeUV[i + 1] = crossings[crossings.length - 1]; continue; }
            samples.push(s[i + 1]);
        }
        if (changed) out.set(he, samples);
    });
    return out;
}

/**
 * The face's triangles in the unit domain, counter-clockwise as the FACE
 * sees them (reversed when the face is), each inside one cell.
 * @internal
 */
export function gridTriangles(placed: PlacedGridLoops<unknown>, uGrid: readonly number[], vGrid: readonly number[]): Array<[UvPoint, UvPoint, UvPoint]> {
    const rings = placed.reversed ? placed.rings.map((r) => r.slice().reverse()) : placed.rings;
    const [outer, ...holes] = rings;
    const tris = (vGrid.length === 2 && holes.length === 0 && zipper(outer)) || triangulateGridRegion(holes, uGrid, vGrid, outer, placed.collapsedV);
    return tris.map((t) => (placed.reversed ? [t.a, t.c, t.b] : [t.a, t.b, t.c]) as [UvPoint, UvPoint, UvPoint]);
}

/**
 * A whole domain that is one cell high (a surface linear in `v`, the
 * tangent developable) between its two `v`-sides, zipped from the points
 * on them alone: no cell line crosses a side, so a side whose samples a
 * strip beside it fixed (an extruded slab's wall, at its own count) is
 * met point for point. `null` unless every ring point is on a domain side.
 */
function zipper(outer: readonly UvPoint[]): UvTriangle[] | null {
    if (!outer.every((p) => p[1] === 0 || p[1] === 1 || p[0] === 0 || p[0] === 1)) return null;
    const pick = (v: number) => {
        const out: UvPoint[] = [];
        for (const p of outer) if (p[1] === v && !out.some((q) => q[0] === p[0])) out.push(p);
        return out.sort((a, b) => a[0] - b[0]);
    };
    const b = pick(0), t = pick(1);
    if (b.length < 2 || t.length < 2 || b[0][0] !== 0 || t[0][0] !== 0 || b[b.length - 1][0] !== 1 || t[t.length - 1][0] !== 1) return null;
    const out: UvTriangle[] = [];
    let i = 0, j = 0;
    while (i + 1 < b.length || j + 1 < t.length) {
        if (i + 1 < b.length && (j + 1 >= t.length || b[i + 1][0] <= t[j + 1][0])) {
            out.push({ a: b[i], b: b[i + 1], c: t[j] });
            i++;
        } else {
            out.push({ a: b[i], b: t[j + 1], c: t[j] });
            j++;
        }
    }
    return out;
}

// ─── Render / compose emitter ────────────────────────────────────────

/**
 * The cell lines the viewport and the compose emitter cut a grid face on
 * at `deviation`: `trimmedPatchCellDeviation`, between the render cell
 * bounds, with `extra` lines kept (plan 2026-11-24 T3, the MeshGL
 * emitter's grid rule).
 * @internal
 */
export function renderGridLines(
    mesh: HalfEdgeMesh, face: Face, g: GridSurfaceValue, deviation: ChordDeviation,
    extra: GridExtraLines,
): { uGrid: number[]; vGrid: number[] } {
    const within = uvBoxOf(faceRings(face, g)); // The cap is on the face's own cells (`GridLinesWithin.ts`).
    return gridLinesFor(g, trimmedPatchCellDeviation(mesh, face, deviation), MIN_RENDER_CELLS, MAX_RENDER_CELLS, extra, RENDER_CELL_SHAPE, within);
}

/**
 * The chord budget a face's CELLS are cut for: a given length as it is,
 * or under a rule the face's own render deviation, of its own extent (the
 * bounding-box diagonal of its loops, not its surface's, so a small piece
 * of a large surface is cut for its own size). The scale-relative floor
 * this took under the old absolute deviation (`gridRenderDeviationRel`,
 * 2e-4 of the extent) is retired: the own deviation (1e-3 of it) is above
 * it at every extent.
 *
 * Only the cells: the face's edges are sampled at their own deviation
 * (`samplesOf`, `fillTriangles`), and the cell-line crossings are
 * published on the edges, so the face across reads the same samples.
 * @internal
 */
export function trimmedPatchCellDeviation(mesh: HalfEdgeMesh, face: Face, deviation: ChordDeviation): number {
    if (typeof deviation === 'number') return deviation;
    const pts: Vector3[] = [];
    for (const loop of loopsOf(mesh, face)) for (const he of loop) pts.push(...sampleHalfEdgeUniform(he, EXTENT_SAMPLES, mesh));
    return sizeDeviation(deviation, scaleFor(pts));
}

// ─── Standalone fill and area ────────────────────────────────────────

/**
 * The face's surface cut into cells for the chord budget `cellDeviation`
 * gives it, its loops tessellated by `polyline` (within that budget unless
 * given), as `(u, v)` triangles. With `atPieces` (the area) the cells
 * also break at the surface's knot lines, so no cell straddles two pieces,
 * and the triangles cover the region's `(u, v)` whole: the fill's pole ear
 * (`cutPoleEar`) leaves out the sliver from the pole to its meridian,
 * flat in space but not in the integral (OCCT `bcut_simple/A2`: half a cell
 * beside each pole, a sphere's trimmed quarter 1.6e-6 of its area short).
 */
function uvTriangles(
    mesh: HalfEdgeMesh,
    face: Face,
    cellDeviation: (g: GridSurfaceValue) => number,
    polyline: (he: HalfEdge, cells: number) => Vector3[] = (he, cells) => tessellateHalfEdge(he, cells, mesh),
    atPieces = false,
): { g: GridSurfaceValue; tris: Array<[UvPoint, UvPoint, UvPoint]> } | null {
    const g = gridSurfaceOfFace(face);
    if (!g || !face.outerLoop) return null;
    const cells = cellDeviation(g);
    const { uGrid, vGrid } = gridLinesFor(g, cells, MIN_RENDER_CELLS, MAX_RENDER_CELLS, atPieces ? gridPieceLines(g) : undefined, RENDER_CELL_SHAPE);
    const loops = loopsOf(mesh, face);
    // Rings split at the cell lines first (no neighbor to publish to).
    // The area keeps an edge that wanders off a parameter line where it
    // is: put on the line, a rim wandering by `ISO_EDGE_WANDER_REL` of its
    // run moves the region by that fraction of the run's square (ABC
    // 00068511: 1e-4 of a fillet face's area).
    const placed0 = placeGridLoops<Vector3>(g, loops, (he) => polyline(he, cells), (p) => p, uGrid, vGrid, undefined, false, atPieces ? 0 : undefined);
    if (!placed0) return null;
    const placed: PlacedGridLoops<Vector3> = {
        ...placed0,
        ...(atPieces ? { collapsedV: undefined } : {}),
        rings: placed0.rings.map((r) => {
            const out: UvPoint[] = [];
            for (let i = 0; i < r.length; i++) out.push(r[i], ...gridCrossings(r[i], r[(i + 1) % r.length], uGrid, vGrid, SNAP));
            return out;
        }),
    };
    return { g, tris: gridTriangles(placed, uGrid, vGrid) };
}

function fillTriangles(mesh: HalfEdgeMesh, face: Face, deviation: ChordDeviation): number[] | null {
    // The cells as the viewport cuts them; the loops at `deviation`.
    const cells = trimmedPatchCellDeviation(mesh, face, deviation);
    const g = gridSurfaceOfFace(face);
    const r = uvTriangles(mesh, face, () => cells, (he) => uvBentPolyline(mesh, [g], he, edgeDeviation(deviation, he)));
    if (!r) return null;
    const out: number[] = [];
    // A cell corner is a corner of up to six triangles: read it once.
    const at = unitPointOf(r.g);
    const seen = new Map<string, Vector3>();
    for (const t of r.tris) for (const p of t) {
        const k = `${p[0]}|${p[1]}`;
        let q = seen.get(k);
        if (!q) { q = at(p[0], p[1]); seen.set(k, q); }
        out.push(q.x, q.y, q.z);
    }
    return out;
}

/** Degree-4 symmetric quadrature on a triangle (6 points). */
const TRI_QUAD: ReadonlyArray<readonly [number, number, number]> = (() => {
    const a1 = 0.445948490915965, w1 = 0.223381589678011;
    const a2 = 0.091576213509771, w2 = 0.109951743655322;
    return [
        [a1, a1, w1], [a1, 1 - 2 * a1, w1], [1 - 2 * a1, a1, w1],
        [a2, a2, w2], [a2, 1 - 2 * a2, w2], [1 - 2 * a2, a2, w2],
    ] as const;
})();

/** The cells the area is integrated on: a fraction of the surface's scale. */
const areaCellDeviation = (g: GridSurfaceValue): number => TOLERANCES.gridAreaDeviationRel * gridScale(g);

/**
 * A loop edge for the area, within the same fraction of the edge's own
 * span when that is finer than the cells: a trimmed piece may be bounded
 * by loops far smaller than its surface, and its area's error is its
 * boundary's. The span is read off the lesser-id half of the pair, so an
 * edge two pieces of one surface share is cut alike on both, and their
 * areas still sum to the whole's. An edge whose `(u, v)` pre-image is
 * curved (`refines`) is cut at `fraction` of that.
 */
function areaPolyline(mesh: HalfEdgeMesh, he: HalfEdge, cells: number, fraction: number, refines: boolean, uvChords = 0): Vector3[] {
    const ref = he.twin && he.twin.id < he.id ? he.twin : he;
    const span = scaleFor(tessellateHalfEdge(ref, cells, mesh));
    const deviation = span > 0 ? Math.min(cells, TOLERANCES.gridAreaDeviationRel * span) : cells;
    // The region is integrated over the edge's `(u, v)` pre-image, which
    // the chords cut, not over the edge in space: an edge all but straight
    // in space may bow in `(u, v)` (ABC 00068511: a trim edge on a fillet
    // band, one chord at every deviation, its chord 15 % of the sliver's
    // region short). When its pre-image asks for more chords than its sag
    // in space, it is cut evenly in its parameter at that count, times
    // `1/√fraction` (a whole number), so the Richardson step's sags stand
    // in its ratio.
    if (refines && uvChords > 1 && uvChords >= tessellateHalfEdge(he, deviation, mesh).length - 1) {
        return sampleHalfEdgeUniform(he, uvChords * Math.round(1 / Math.sqrt(fraction)) + 1, mesh);
    }
    const c = he.curve;
    if (c.type !== 'arc' || !refines || !(deviation < c.radius)) return tessellateHalfEdge(he, (refines ? fraction : 1) * deviation, mesh);
    // An arc's chord count is a whole number: cut at exactly `1/√fraction`
    // times the count at `deviation` (the budget below rounds up to `n`),
    // so the Richardson step's chord sags stand in its ratio.
    const sweep = Math.abs(c.sweepAngle), n = Math.ceil(sweep / (2 * libm.acos(1 - deviation / c.radius))) * Math.round(1 / Math.sqrt(fraction));
    return tessellateHalfEdge(he, c.radius * (1 - libm.cos(sweep / (2 * n - 1))), mesh);
}

function surfaceArea(mesh: HalfEdgeMesh, face: Face): number | null {
    return regionMeasure(mesh, face, null)?.area ?? null;
}

/**
 * `∬ |S_u × S_v|`, `∬ S_u × S_v` and `∬ (S − o) · (S_u × S_v)` over the
 * face's region in one pass (the vector integrals oriented by the region's
 * `(u, v)` winding, not by the face; see `GridPatchImpl.flux`), the vector
 * integrals with the edges' gap strips ({@link edgeGapStrips}) when an
 * origin is given.
 */
function regionMeasure(mesh: HalfEdgeMesh, face: Face, origin: Vector3 | null): RegionMeasure | null {
    const m = tiledRegionMeasure(mesh, face, origin);
    if (!m || !origin) return m;
    const gap = newMoments();
    if (!edgeGapStrips(mesh, face, origin, gap)) return m;
    m.flux += gap[M_Q];
    m.vectorArea.x += gap[M_VEC]; m.vectorArea.y += gap[M_VEC + 1]; m.vectorArea.z += gap[M_VEC + 2];
    return m;
}

/** {@link regionMeasure} without the edges' gap strips. */
function tiledRegionMeasure(mesh: HalfEdgeMesh, face: Face, origin: Vector3 | null): RegionMeasure | null {
    // A whole patch's boundary is its square's sides, which chord exactly.
    if (face.surface.kind !== 'trimmed-patch') return tiledMeasure(mesh, face, origin, 1);
    // The integrand is the true surface's; what is left is the chords of
    // the edges whose pre-image is curved (`straightInUV`), whose `(u, v)`
    // slivers shrink with the chord sag. A quarter
    // of the deviation quarters them, so `(4·fine − coarse) / 3` cancels
    // the leading term (Richardson). The coarse pass is already a quarter
    // of the area's deviation: from the full deviation the sequence is not
    // yet in its asymptotic range.
    const reads = newEdgeReads();
    const coarse = tiledMeasure(mesh, face, origin, 1 / 4, undefined, reads);
    const fine = coarse && tiledMeasure(mesh, face, origin, 1 / 16, undefined, reads);
    if (!coarse || !fine) return coarse;
    const x = (f: number, c: number): number => (4 * f - c) / 3;
    return {
        area: x(fine.area, coarse.area),
        flux: x(fine.flux, coarse.flux),
        vectorArea: fine.vectorArea.multiplyScalar(4).sub(coarse.vectorArea).divideScalar(3),
    };
}

/**
 * The face's {@link SurfaceMoments} about `origin` on the same tilings as
 * {@link regionMeasure}, oriented as it is (by `S_u × S_v`), its edges'
 * gap strips included.
 */
function regionMoments(mesh: HalfEdgeMesh, face: Face, origin: Vector3): SurfaceMoments | null {
    const coarse = newMoments();
    const reads = newEdgeReads();
    if (!tiledMeasure(mesh, face, origin, face.surface.kind === 'trimmed-patch' ? 1 / 4 : 1, coarse, reads)) return null;
    let m = coarse;
    if (face.surface.kind === 'trimmed-patch') {
        const fine = newMoments();
        if (tiledMeasure(mesh, face, origin, 1 / 16, fine, reads)) m = richardsonMoments(fine, coarse);
    }
    edgeGapStrips(mesh, face, origin, m);
    return m;
}

/** Samples per edge along its gap strip in the coarse pass (see {@link edgeGapStrips}). */
const GAP_STRIP_SAMPLES = 64;

/**
 * Add to `sink` the oriented moments (the vector area and the volume
 * entries, not the area) of the strips between each of the face's edges
 * and the edge's image on the face's surface, in the region integral's
 * `S_u × S_v` frame.
 *
 * The region integral covers the surface up to the edges' projections
 * onto it (`loopUV`), held to the patch's domain. An edge read from a file
 * may lie off its face's surface by the file's tolerance, or run past the
 * patch's side (CTC 02's B-spline tubes: up to 1.5e-5 m), and the faces
 * either side of it project it onto different surfaces. Without the strip
 * from the image to the edge, a closed shell's faces do not close
 * (`Σ ∬ dA⃗ ≠ 0`) and its volume moves with the origin; with it, every
 * face is bounded by its edges themselves. The strip is ruled from the
 * image to the edge and flat between samples. Its area is the file's gap,
 * not the part's, so the area entries are left alone. `false` when the
 * face's loops cannot be placed (nothing is added).
 */
function edgeGapStrips(mesh: HalfEdgeMesh, face: Face, origin: Vector3, sink: SurfaceMoments): boolean {
    // Flat between samples, the strip's sides are chords of the edge and
    // of its image, whose sags nearly cancel: what is left is quartered by
    // twice the samples, so `(4·fine − coarse) / 3` cancels it (one pass).
    const coarse = newMoments(), fine = newMoments();
    if (!gapStrips(mesh, face, origin, GAP_STRIP_SAMPLES, coarse, fine)) return false;
    axpyMoments(sink, 1, richardsonMoments(fine, coarse));
    return true;
}

/** Both passes of {@link edgeGapStrips}: `2·segments` per edge to `fineOut`, every other sample's to `coarseOut`. */
function gapStrips(mesh: HalfEdgeMesh, face: Face, origin: Vector3, segments: number, coarseOut: SurfaceMoments, fineOut: SurfaceMoments): boolean {
    const g = gridSurfaceOfFace(face);
    if (!g) return false;
    const at = unitPointOf(g);
    const strips = [newMoments(), newMoments()];
    let sign = 0;
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3(), e = new Vector3();
    const tri = (strip: SurfaceMoments, pa: Vector3, pb: Vector3, pc: Vector3): void => {
        a.subVectors(pa, origin); b.subVectors(pb, origin); c.subVectors(pc, origin);
        n.subVectors(b, a).cross(e.subVectors(c, a)).multiplyScalar(0.5);
        if (!(n.lengthSq() > 0)) return;
        for (const [l1, l2, w] of TRI_QUAD) {
            const l0 = 1 - l1 - l2;
            addMomentSample(
                strip,
                l0 * a.x + l1 * b.x + l2 * c.x, l0 * a.y + l1 * b.y + l2 * c.y, l0 * a.z + l1 * b.z + l2 * c.z,
                w * n.x, w * n.y, w * n.z, 0,
            );
        }
    };
    for (const loop of loopsOf(mesh, face)) {
        const per = loop.map((he) => sampleHalfEdgeUniform(he, 2 * segments + 1, mesh));
        if (per.some((pts) => pts.length < 3)) return false;
        const uv = loopUV(g, loop, per);
        if (uv.length < 3) return false;
        if (sign === 0) {
            // The outer loop's winding in `(u, v)`: counter-clockwise, the
            // face's front is `S_u × S_v`.
            const area = ringArea(uv);
            if (!(Math.abs(area) > 0)) return false;
            sign = area > 0 ? 1 : -1;
        }
        // `loopUV` gives each edge's points but its last, in loop order;
        // an edge's last point is the next edge's first.
        const image: Vector3[] = [];
        const imageAt = (i: number): Vector3 => (image[i % uv.length] ??= at(uv[i % uv.length][0], uv[i % uv.length][1]));
        for (const [pass, step] of [[1, 1], [0, 2]] as const) {
            let k = 0;
            for (const pts of per) {
                let g0 = imageAt(k);
                for (let i = 0; i + step < pts.length; i += step) {
                    const g1 = imageAt(k + i + step);
                    // The quad from the image to the edge, bounded by the edge forward
                    // and the image back: the region and its strips share the edges.
                    tri(strips[pass], pts[i], pts[i + step], g1);
                    tri(strips[pass], pts[i], g1, g0);
                    g0 = g1;
                }
                k += pts.length - 1;
            }
        }
    }
    if (sign === 0) return false;
    axpyMoments(coarseOut, sign, strips[0]);
    axpyMoments(fineOut, sign, strips[1]);
    return true;
}

/** {@link regionMeasure} on one tiling, its cut curves chorded at `fraction`
 * of the area's deviation; each sample also added to `sink` when given.
 * `reads` is shared by the tilings of one face. */
function tiledMeasure(
    mesh: HalfEdgeMesh, face: Face, origin: Vector3 | null, fraction: number, sink?: SurfaceMoments, reads: EdgeReads = newEdgeReads(),
): RegionMeasure | null {
    const g = gridSurfaceOfFace(face);
    const { refined, chordsOf } = edgeReader(mesh, g, fraction, reads);
    const r = uvTriangles(mesh, face, areaCellDeviation, (he, cells) => areaPolyline(mesh, he, cells, fraction, refined(he), chordsOf(he)), true);
    if (!r) return null;
    const s = gridSurfaceEval(r.g);
    const ju = s.u1 - s.u0, jv = s.v1 - s.v0;
    const o = origin ?? new Vector3();
    const vectorArea = new Vector3(), n = new Vector3(), su = new Vector3(), sv = new Vector3(), p = new Vector3();
    let area = 0, flux = 0;
    for (const [a, b, c] of r.tris) {
        const jac = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        let sumA = 0, sumF = 0;
        for (const [l1, l2, w] of TRI_QUAD) {
            const x = a[0] + l1 * (b[0] - a[0]) + l2 * (c[0] - a[0]);
            const y = a[1] + l1 * (b[1] - a[1]) + l2 * (c[1] - a[1]);
            const u = s.u0 + x * ju, v = s.v0 + y * jv;
            surfacePartialsInto(s, u, v, su, sv);
            n.crossVectors(su, sv).multiplyScalar(ju * jv);
            const len = n.length();
            sumA += w * len;
            if (origin) {
                vectorArea.addScaledVector(n, 0.5 * jac * w);
                surfacePointInto(s, u, v, p).sub(o);
                sumF += w * p.dot(n);
                if (sink) addMomentVectors(sink, p, n.multiplyScalar(0.5 * jac * w), 0.5 * Math.abs(jac) * w * len);
            }
        }
        area += 0.5 * Math.abs(jac) * sumA;
        flux += 0.5 * jac * sumF;
    }
    return { area, flux, vectorArea };
}

// ─── Point in face ───────────────────────────────────────────────────

/**
 * The face's loops as rings in the unit domain, as {@link containsPoint}
 * reads them; `null` when a loop has fewer than three samples. Each edge
 * is chorded within `fine` (its render sag when not given) across its
 * chords in space, its `(u, v)` bow included (`uvBentPolyline`). Kept per
 * face while the face reads the same (its content key, `FaceContentKey`,
 * with each loop edge's trim and chord sag): an imprint asks whether
 * hundreds of points lie in one face, and each ring is every loop edge
 * tessellated and each sample's trim parameter searched for. A face whose
 * key runs past the list's length cap (a thread's flank, one patch winding
 * many turns, bounded by trims that carry their surfaces by value: ABC
 * 00061923) is kept by the key's digest instead, which keeps no values:
 * read afresh, its rings cost seconds at every point the imprint asks of it.
 */
function faceRings(face: Face, g: GridSurfaceValue, fine?: number): UvPoint[][] | null {
    const kept = fine === undefined ? RINGS : FINE_RINGS;
    const hit = kept.get(face);
    const w = writeRingKey(new KeyWriter(), face, g, fine, deviationOf);
    let key: unknown[] | number | null = w.ok ? w.out : null;
    if (key === null) key = writeRingKey(RING_DIGEST.begin(), face, g, fine, deviationOf).result();
    if (key !== null && hit && sameRingKey(hit.key, key)) return hit.rings;
    const rings = readRings(face, g, fine === undefined ? deviationOf : () => fine);
    if (key !== null) kept.set(face, { key, rings });
    return rings;
}

const RINGS = new WeakMap<Face, { key: unknown[] | number; rings: UvPoint[][] | null }>();
const FINE_RINGS = new WeakMap<Face, { key: unknown[] | number; rings: UvPoint[][] | null }>();

function readRings(face: Face, g: GridSurfaceValue, deviation: (h: HalfEdge) => number): UvPoint[][] | null {
    const rings: UvPoint[][] = [];
    for (const head of [face.outerLoop, ...face.innerLoops]) {
        const loop: HalfEdge[] = [];
        for (let h: HalfEdge | null = head, i = 0; h && i < 100000; i++) {
            loop.push(h);
            h = h.next;
            if (h === head) break;
        }
        const ring = loopRing(g, loop, deviation);
        if (!ring) return null;
        rings.push(ring);
    }
    return rings;
}

/** A loop's ring in the unit domain of `g`, as {@link containsPoint} reads it; `null` under three samples. */
function loopRing(g: GridSurfaceValue, loop: readonly HalfEdge[], deviation: (h: HalfEdge) => number = deviationOf): UvPoint[] | null {
    const per = loop.map((h) => uvBentPolyline(undefined, [g], h, deviation(h)));
    const flat: Vector3[] = per.flatMap((pts) => pts.slice(0, -1));
    if (flat.length < 3) return null;
    // A loop through a pole reaches it at one point, which stands for the collapsed side.
    return openGridPole(g, loopUV(g, loop, per), flat, []).ring;
}

/**
 * Does `loop` (half-edges in walk order, on `g`) hold the point of `g`
 * nearest `point` in its unit domain? `null` when the loop will not place.
 * The point is one of another loop of the face, as far off `g` as an
 * imported edge may stand (ABC 00069950). A curved face's outline read in its own `(u, v)`: a
 * projection along one normal folds a wall that turns (ABC 00069950).
 */
function loopHolds(g: GridSurfaceValue, loop: readonly HalfEdge[], point: Vector3): boolean | null {
    const q = projectNearPole(g, point, RESIDUAL_REL * gridScale(g));
    const ring = loopRing(g, loop);
    if (!ring) return null;
    const s = gridSurfaceEval(g);
    return uvInRing((q.u - s.u0) / (s.u1 - s.u0), (q.v - s.v0) / (s.v1 - s.v0), ring);
}

function containsPoint(face: Face, point: Vector3): 'inside' | 'outside' | 'indeterminate' {
    return prepareContains(face)(point);
}

/**
 * {@link containsPoint} for many points of an unchanging face: its surface
 * and its rings (with the content key that checks them, every loop edge
 * read) found once. A clip asks it of every sample of every curve lying on
 * a patch (ABC 00060833: the four edges of each of 2,880 cutter walls).
 * A point within the render sag of a loop is read on rings chorded as
 * finely as a point is placed on the surface (ABC 00067133: a cut 2.2e-7
 * inside a patch's edge, which the render-sag ring has one chord for).
 */
function prepareContains(face: Face): (point: Vector3) => 'inside' | 'outside' | 'indeterminate' {
    const g = gridSurfaceOfFace(face);
    if (!g || !face.outerLoop) return () => 'outside';
    const scale = gridScale(g);
    const s = gridSurfaceEval(g);
    let rings: UvPoint[][] | null | undefined, fine: UvPoint[][] | null | undefined, near: ((p: Vector3) => boolean) | undefined;
    return (point) => {
        const q = projectNearPole(g, point, RESIDUAL_REL * scale, s);
        if (q.dist > RESIDUAL_REL * scale) return 'outside';
        const x = (q.u - s.u0) / (s.u1 - s.u0), y = (q.v - s.v0) / (s.v1 - s.v0);
        if (rings === undefined) rings = faceRings(face, g);
        const rs = (near ??= nearLoopsOf(face))(point) ? (fine === undefined ? (fine = faceRings(face, g, RESIDUAL_REL * scale)) : fine) ?? rings : rings;
        if (!rs) return 'indeterminate';
        if (!insideLongRingUv(x, y, rs[0])) return 'outside';
        for (let i = 1; i < rs.length; i++) if (insideLongRingUv(x, y, rs[i])) return 'outside';
        return 'inside';
    };
}

// ─── Validator rule 27 ───────────────────────────────────────────────

/**
 * 27. `trimmed-patch` faces (ADR-108 K4). The face is the region of its
 * by-value grid surface `S` bounded by its loops:
 *
 *   (a) the surface evaluates to finite points with a non-zero scale;
 *   (b) every boundary vertex lies on `S` within
 *       {@link TRIMMED_PATCH_ON_SURFACE_REL} of its scale (or, where a
 *       trim is at it, within that trim's end tolerance). A vertex holds
 *       no tolerance of its own: its band is the end tolerance of the
 *       widest trim of any edge at it, whatever face that edge borders,
 *       so it covers every edge it ends (vertex ≥ edge, ADR-041 2026-10-20,
 *       amended 2026-11-13: a cut through a tolerant edge ends faces on
 *       both sides of it at the cut's vertex; `vertexTubes`);
 *   (c) every boundary edge stays within a chord's sagitta of `S`
 *       ({@link TRIMMED_PATCH_EDGE_SAG_REL}), plus its trim's tolerance
 *       where it has a trim;
 *   (d) in the unit domain, every loop (a collapsed side opened,
 *       `openGridPole`) is simple (at a tangent cusp, read off the
 *       trims; two sides that cross within (c)'s band of each other are
 *       one curve at that band: `TrimmedPatchCusp.ts`); the outer loop runs
 *       counter-clockwise (clockwise when `reversed`), the inner loops the
 *       other way and inside it;
 *   (e) a half-edge's trim (ADR-006 addendum, `ParametricTrim.ts`): it is
 *       only on a `trimmed-patch` face's half-edge; its pieces are finite,
 *       with positive weights, end to end, inside the surface's domain;
 *       its ends map onto the half-edge's vertices (`trimEndTolerance`);
 *       the half-edge's curve stays within the trim's tolerance (and a
 *       chord's sagitta) of `S(trim)`; and where the next half-edge of the
 *       loop has a trim too, the two meet in `(u, v)`.
 * @internal
 */
function validateTrimmedPatchFaces(mesh: HalfEdgeMesh, lentVertexTubes?: ReadonlyMap<Vertex, number>): string[] {
    const errors: string[] = [];
    for (const [fid, face] of mesh.faces) {
        const s = face.surface;
        if (s.kind !== 'trimmed-patch') continue;
        let scale = NaN;
        try { scale = gridScale(s.patch); } catch { scale = NaN; }
        if (!(Number.isFinite(scale) && scale > TOLERANCES.zeroVectorLength)) {
            errors.push(`Face ${fid}: trimmed-patch surface is degenerate or non-finite`);
            continue;
        }
        if (!face.outerLoop) continue; // rule 2
        const onTol = TRIMMED_PATCH_ON_SURFACE_REL * scale;
        const sagTol = TRIMMED_PATCH_EDGE_SAG_REL * scale;
        const loops = loopsOf(mesh, face), pers: Vector3[][][] = [];
        let broken = false;
        for (const loop of loops) {
            const trimErrors = validateLoopTrims(fid, s.patch, loop, sagTol, mesh);
            if (trimErrors.length) { errors.push(...trimErrors); broken = true; break; }
            const trimTol = (he: HalfEdge | null | undefined) => (he?.paramTrim ? trimEndTolerance(he.paramTrim, scale) : 0);
            for (const he of loop) {
                const d = vertexDistanceToGrid(s.patch, he, onTol);
                // A vertex lies within its band of the face (`TouchBand`), beyond the
                // trim end's band where it stands in a tube (ADR-041(b)), else the on-surface band.
                const own = vertexTube(he.vertex, lentVertexTubes) > 0 ? TOLERANCES.paramTrimEndRel * scale : onTol;
                const tol = Math.max(onTol, trimTol(he), trimTol(he.next), own + vertexCheckBand(he.vertex, lentVertexTubes));
                if (!(d <= tol)) {
                    errors.push(
                        `Face ${fid}: trimmed-patch boundary vertex ${he.vertex.id} is ` +
                        `${d.toExponential(2)} off the face's surface (tol ${tol.toExponential(2)})`,
                    );
                    broken = true;
                }
            }
            const per: Vector3[][] = [];
            for (const he of loop) {
                const own = deviationOf(he);
                const smp = tessellateHalfEdge(he, own, mesh);
                per.push(smp);
                // ADR-126 D8: an edge's curve, within its band of the face (`TouchBand`).
                const tol = sagTol + edgeCheckBand(he);
                // The curve is checked at chords whose own sagitta is well
                // inside the allowance: the render deviation is the curve's
                // own, the allowance relative to the patch, so on a patch
                // much smaller than one of its curves the chords would be
                // judged, not the curve.
                const fine = own > sagTol / 4
                    ? tessellateHalfEdge(he, sagTol / 4, mesh)
                    : smp;
                // Searched from where the last one landed (from the trim's
                // start first, as the vertices are) by Gauss–Newton alone,
                // and with no seed only when that lands farther than `tol`:
                // the chords are short, so the last landing is next to this
                // one, while a search with no seed scans the surface's
                // coarse grid, and a chord's midpoint, off the surface by
                // its sagitta, sends `projectToSurface` on to the grid even
                // from a seed (NIST FTC 10: rule 27 was a quarter of the
                // case). A landing within `tol` is a point of the surface
                // that near, whichever search found it.
                const t0 = he.paramTrim?.pieces[0]?.controls[0];
                let seed: { u: number; v: number } | null = t0 ? { u: t0[0], v: t0[1] } : null;
                const surf = gridSurfaceEval(s.patch);
                for (let i = 0; i + 1 < fine.length && !broken; i++) {
                    const mid = new Vector3().addVectors(fine[i], fine[i + 1]).multiplyScalar(0.5);
                    const seeded = seed ? projectFromSeed(surf, mid, seed) : null;
                    let q = seeded;
                    if (!q || !(q.dist <= tol)) {
                        const r = projectNearPole(s.patch, mid, tol, surf);
                        if (!q || r.dist < q.dist) q = r;
                    }
                    seed = q.dist <= tol ? { u: q.u, v: q.v } : seed;
                    const d = q.dist;
                    if (!(d <= tol)) {
                        errors.push(
                            `Face ${fid}: trimmed-patch boundary leaves the face's surface by ` +
                            `${d.toExponential(2)} (tol ${tol.toExponential(2)})`,
                        );
                        broken = true;
                    }
                }
            }
            if (broken) break;
            pers.push(per);
        }
        if (broken || pers.length === 0) continue;
        // Read at the render sag; where that fails, again with each edge
        // chorded within the on-surface band, its `(u, v)` bow followed: a
        // sliver a band or two wide (ABC 00067133's cut 2.2e-7 inside a
        // patch's edge) has one render-sag chord per side.
        const coarse = ringErrors(fid, s, loops, pers, sagTol);
        errors.push(...(coarse.length === 0 ? coarse
            : ringErrors(fid, s, loops, loops.map((l) => l.map((he) => uvBentPolyline(mesh, [s.patch], he, onTol))), sagTol)));
    }
    return errors;
}

/** Rule 27 (d) for one face whose loops are sampled at `pers`. */
function ringErrors(fid: string, s: Extract<Face['surface'], { kind: 'trimmed-patch' }>, loops: HalfEdge[][], pers: Vector3[][][], sagTol: number): string[] {
    const errors: string[] = [], rings: UvPoint[][] = [];
    const allowed: Array<((i: number, j: number) => boolean) | undefined> = [];
    loops.forEach((loop, li) => {
        const per = pers[li];
        // A loop through a pole reaches it at one point, which stands
        // for the collapsed side: opened as the tessellator opens it,
        // or the edges into and out of the pole close the ring with a
        // chord across the domain (NIST FTC 10 face bgj, cut).
        const flat: Vector3[] = [], starts: number[] = [];
        for (const pts of per) { starts.push(flat.length); for (let i = 0; i + 1 < pts.length; i++) flat.push(pts[i]); }
        const opened = openGridPole(s.patch, loopUV(s.patch, loop, per), flat, []);
        rings.push(opened.ring);
        // A segment lies on the half-edge its first point was sampled from.
        const edgeOf = (k: number) => { const at = opened.src[k]; let e = 0; while (e + 1 < starts.length && starts[e + 1] <= at) e++; return e; };
        const cusp = cuspPairs(tangentCusps(s.patch, loop), loop.length, edgeOf);
        const near = bandPairs(opened.ring, (k) => flat[opened.src[k]], sagTol);
        allowed.push((i, j) => !!cusp?.(i, j) || near(i, j));
    });
    for (;;) {
        const sign = s.reversed ? -1 : 1;
        const outer = rings[0];
        if (outer.length < 3 || !(sign * ringArea(outer) > 0)) {
            errors.push(
                `Face ${fid}: trimmed-patch outer loop is not ${s.reversed ? 'clockwise' : 'counter-clockwise'} in (u, v) ` +
                `(signed area ${ringArea(outer).toExponential(2)})`,
            );
            break;
        }
        if (!ringIsSimple(outer, allowed[0])) {
            errors.push(`Face ${fid}: trimmed-patch outer loop self-intersects in (u, v)`);
            break;
        }
        for (let li = 1; li < rings.length; li++) {
            const ring = rings[li];
            if (ring.length < 3 || !(sign * ringArea(ring) < 0)) {
                errors.push(`Face ${fid}: trimmed-patch innerLoops[${li - 1}] is wound like the outer loop in (u, v)`);
            } else if (!ringIsSimple(ring, allowed[li])) {
                errors.push(`Face ${fid}: trimmed-patch innerLoops[${li - 1}] self-intersects in (u, v)`);
            } else if (!uvInRing(ring[0][0], ring[0][1], outer)) {
                errors.push(`Face ${fid}: trimmed-patch innerLoops[${li - 1}] lies outside the outer loop in (u, v)`);
            }
        }
        break;
    }
    return errors;
}

/** How far apart two trims' ends may be in `(u, v)`, as a fraction of the domain. */
const TRIM_JOIN_REL = TOLERANCES.paramTrimJoinRel;

/** Rule 27(e) for one loop of a `trimmed-patch` face. */
function validateLoopTrims(fid: string, g: GridSurfaceValue, loop: readonly HalfEdge[], sagTol: number, mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    const surf = gridSurfaceEval(g);
    const du = surf.u1 - surf.u0, dv = surf.v1 - surf.v0;
    const slackU = TRIM_JOIN_REL * du, slackV = TRIM_JOIN_REL * dv;
    const near = (a: readonly number[], b: readonly number[]) => Math.abs(a[0] - b[0]) <= slackU && Math.abs(a[1] - b[1]) <= slackV;
    const poles = gridPoles(g);
    loop.forEach((he, i) => {
        const trim = he.paramTrim;
        if (!trim) return;
        const where = `Face ${fid}: half-edge ${he.id}'s trim`;
        if (!(Number.isFinite(trim.tolerance) && trim.tolerance >= 0) || trim.pieces.length === 0) {
            errors.push(`${where} is malformed`);
            return;
        }
        for (let k = 0; k < trim.pieces.length; k++) {
            const p = trim.pieces[k];
            if (!p.weights.every((w) => Number.isFinite(w) && w > 0) || !p.controls.every((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]))) {
                errors.push(`${where} has a piece with a non-finite control or a weight that is not positive`);
                return;
            }
            if (!p.controls.every((q) => q[0] >= surf.u0 - slackU && q[0] <= surf.u1 + slackU && q[1] >= surf.v0 - slackV && q[1] <= surf.v1 + slackV)) {
                errors.push(`${where} leaves the surface's domain`);
                return;
            }
            if (k > 0 && !near(trim.pieces[k - 1].controls[3], p.controls[0])) {
                errors.push(`${where} is not continuous between pieces ${k - 1} and ${k}`);
                return;
            }
        }
        if (!usableTrim(he, g)) {
            errors.push(`${where} does not end at the half-edge's vertices on the surface`);
            return;
        }
        const pts = tessellateHalfEdge(he, deviationOf(he), mesh);
        const dev = trimDeviation(g, trim, pts);
        const tol = trimEndTolerance(trim, surf.scale) + sagTol + edgeTolerance(he); // ADR-126 D8
        if (!(dev <= tol)) {
            errors.push(`${where} strays ${dev.toExponential(2)} from the half-edge's curve (tol ${tol.toExponential(2)})`);
            return;
        }
        const nextHe = loop[(i + 1) % loop.length], nx = nextHe.paramTrim;
        const end = trim.pieces[trim.pieces.length - 1].controls[3];
        // At a pole the trims meet in space but not in (u, v): the collapsed side lies between them.
        const onPole = (q: readonly number[]) => poles.some((pole) => pole.at(he.vertex.position)
            && Math.abs(q[1] - (pole.v === 0 ? surf.v0 : surf.v1)) <= slackV);
        if (nx && !near(end, nx.pieces[0].controls[0]) && !(onPole(end) && onPole(nx.pieces[0].controls[0]))) {
            errors.push(`${where} does not meet the next half-edge's trim in (u, v)`);
        }
    });
    return errors;
}

// ─── ADR-043 policy ──────────────────────────────────────────────────

const ZERO = TOLERANCES.zeroVectorLength;

function onFace(face: Face, pred: (h: HalfEdge) => boolean): boolean {
    const heads = face.outerLoop ? [face.outerLoop, ...face.innerLoops] : [...face.innerLoops];
    return heads.some((head) => {
        let h: HalfEdge | null = head;
        for (let i = 0; h && i < 100000; i++) {
            if (pred(h)) return true;
            h = h.next;
            if (h === head) break;
        }
        return false;
    });
}

/**
 * The ADR-043 policy for `trimmed-patch`: its boundary vertices stay on
 * the surface it carries. Moving one on its own lifts the face off it.
 */
function analyzeEdit(face: Face, edit: TopologyEdit): EditAnalysis {
    const permit = (userExplanation: string): EditAnalysis =>
        ({ resultKind: 'trimmed-patch', brokenInvariants: [], permitted: 'permit', userExplanation });
    const reject = (detail: string): EditAnalysis => ({
        resultKind: 'trimmed-patch',
        brokenInvariants: [{ invariant: 'patch-surface-incidence', severity: 'error', detail }],
        permitted: 'reject',
        userExplanation: sentences(say('face-kind.patch-lift')),
    });
    switch (edit.kind) {
        case 'translate-vertex':
            return edit.delta.length() > ZERO && onFace(face, (h) => h.vertex === edit.vertex)
                ? reject(/* internal */ 'A boundary vertex would leave the surface.')
                : permit(/* internal */ 'The vertex stays on the surface.');
        case 'translate-edge':
            return edit.delta.length() > ZERO && onFace(face, (h) => h === edit.edge || h.twin === edit.edge)
                ? reject(/* internal */ 'A boundary edge would leave the surface.')
                : permit(/* internal */ 'The edge stays on the surface.');
        case 'translate-face':
            return edit.delta.length() > ZERO && edit.face === face
                ? reject(/* internal */ 'The face would leave the surface.')
                : permit(/* internal */ 'The face stays on the surface.');
        case 'rotate-face':
            return edit.face === face && Math.abs(edit.angle) > ZERO
                ? reject(/* internal */ 'The face would leave the surface.')
                : permit(/* internal */ 'The face stays on the surface.');
        case 'collapse-edge':
            return onFace(face, (h) => h === edit.edge || h.twin === edit.edge)
                ? reject(/* internal */ 'Collapsing a boundary edge moves its vertex off the surface.')
                : permit(/* internal */ 'The edge is not on this face.');
        case 'split-face-by-edge':
            return {
                resultKind: 'trimmed-patch',
                brokenInvariants: [],
                permitted: 'confirm',
                userExplanation: sentences(say('face-kind.split-chord')),
            };
        default:
            return permit(/* internal */ 'The face stays on its surface.');
    }
}

/** @internal */
export const GRID_PATCH_IMPL: Omit<GridPatchImpl, 'distance'> = {
    validateTrimmedPatchFaces,
    analyzeEdit,
    fill: fillTriangles,
    area: surfaceArea,
    flux: (mesh, face, origin) => regionMeasure(mesh, face, origin),
    moments: regionMoments,
    contains: containsPoint,
    prepareContains,
    ringArea: (g, pts) => ringArea(gridLoopUV(g, pts)),
    loopArea: (g, loop) => { const r = loopRing(g, loop); return r ? ringArea(r) : null; },
    loopHolds,
    recordBoundaryTrims,
};
