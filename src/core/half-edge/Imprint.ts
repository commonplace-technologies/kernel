/**
 * ADR-108 K7 — one general imprint.
 *
 * {@link imprint} takes curves lying on faces of a mesh and makes them
 * topology: every boundary edge a curve crosses is split at the crossing
 * (K1, `intersectCurves`, so the split point is on both curves to
 * rounding), and every face a curve runs right across is split along it.
 * A closed curve lying inside a face becomes an island: a hole in the face
 * and a face filling it. A point where a wire pierces a face (K2) becomes a
 * vertex of the wire on the face ({@link imprintPierces}).
 *
 * The curve keeps its exact kind (ADR-108 Layer 3): a line, an arc, any of
 * the four Bézier kinds, a surface trim, a `surface-intersection`, or a
 * `patch-intersection` (a curve on a grid surface, ADR-108 K4). The
 * pieces a curve is cut into are its own stretches (`sliceImprintCurve`):
 * an arc's sub-arc, a Bézier's de Casteljau piece, a trim's `(u, v)`
 * piece, a chart's nodes with its ends solved onto both surfaces.
 *
 * ## Which face kinds
 *
 * - **Flat** (`planar`, an ADR-003 flat quad): the face is split by
 *   `splitFaceAlongCurve`, which keeps ADR-003's classification of the
 *   pieces; a piece that is not four straight edges is `planar`.
 * - **Rail pair** (`ruled`, `developable-bezier`, `trimmed-rail`): every
 *   piece is a `trimmed-rail` face carrying the face's rail pair by value
 *   (ADR-106 Phase 4's rule: once cut, a face's rails are no longer two
 *   whole edges of its loop). A curved face across a boundary edge that is
 *   split keeps its surface by value for the same reason.
 * - **Grid** (`rational-bezier-bicubic-patch`, `nurbs-surface-bicubic`,
 *   `trimmed-patch`; E7): every piece is a `trimmed-patch` face carrying
 *   the surface by value (ADR-108 K4), facing it as the face did; a grid
 *   face across a boundary edge that is split becomes one too (its loop
 *   is no longer its domain's boundary). The face is located in its
 *   `(u, v)` (`containment`).
 * - Everything else is skipped with a reason: a `tangent-developable`
 *   (rule 27 cannot read a piece's edges on it yet), and a `host-patch`
 *   (a decal disc, a window pane) admits only trims of its host and
 *   rulings as boundary edges (rule 18).
 *
 * ## The pass, per face and curve
 *
 * 1. The curve must lie on the face's surface (sampled, within the
 *    incidence band); otherwise it is not this face's curve.
 * 2. K1 against every edge of every loop of the face gives the crossing
 *    parameters; the curve's own ends are added. A curve running along a
 *    boundary edge (K1's overlap) leaves that stretch alone.
 * 3. Each stretch between consecutive parameters is inside the trimmed
 *    face, outside it, or on its boundary, by its midpoint.
 * 4. A stretch inside the face whose two ends are on the face's outer
 *    loop splits the face. A closed curve with no crossing inside the face
 *    is an island; a closed curve with crossings is first restarted at one
 *    of them (`reseat`). A closed curve that meets a closed band's seam
 *    once and goes round the band divides it (`splitBand`). Any other
 *    stretch is skipped with a reason.
 *
 * Nothing is changed for a face until every stretch of every curve on it
 * has been planned; the plan holds points, not half-edges, so splitting
 * one face's edges cannot invalidate another face's plan. The one change
 * made before planning is a monogon wall's seam pillar moved off the
 * curves (`moveSeamOffCurves`: the same surface, re-parametrized), put
 * back when nothing is cut into the wall.
 *
 * Lazy: reached by a dynamic import from the operations that commit an
 * imprint (Imprint Intersections). The kernel's own Bézier face split
 * (`HalfEdgeMesh.makeBezierEdge`) is the one-stretch case and stays eager.
 * @internal
 */
import { stretchAlongEdges } from './StretchAlongEdges';
import { sliceRowEdge } from './RowEdge';
import {
    CHART_REFINE_DEPTH, CHART_SAMPLES, onStretch, stretchSamples, surfaceIntersectionAlong,
} from './SurfaceIntersectionAlong';
import { halfEdgesOfEdge } from './RadialRingCore';
import { newEntityId } from './EntityId';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import {
    LINE_CURVE, edgeCurveFromJSON, edgeCurveToJSON, isIntrinsicCircleTrim,
    type ArcCurve, type EdgeCurve, type EllipseCurve, type PatchIntersectionCurve, type PatchIntersectionSurface,
    type SurfaceIntersectionCurve,
} from './EdgeCurve';
import { developedSubArc } from './DevelopedArcSplit';
import { imprintCurvePoint as pointOf } from './ImprintCurvePoint';
import { reseatSurfaceIntersection } from './SelfTouchSplit';
import { nearestPointOnEllipse, pointOnEllipse, principalIfSkewed } from '../math/EllipseMath';
import { conicSpan } from './ConicSpan';
import { sharedRulingSegment, straightSegment } from './MarchedRuling';
import { sampleHalfEdgeUniform, selfLoopArcForward, tessellateHalfEdge } from './EdgeTessellation';
import { nearestPointOnArc, pointOnArc } from '../math/ArcMath';
import { splitPointOnEdgeCurve } from './SplitPointOnCurve';
import { pointOnFreeformEdgeInterior, splitCurveAt } from './CurvedEdgeOps';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { containment, ontoLoopPlane, preparedContainment } from './FaceContainment';
import { paddedCurveBox } from './FaceBounds';
import { clearOfCurveBox } from './EdgeCurveReach';
import { wrapsSeam } from './ImprintSeamWrap';
import { activeWeldTolerance } from './Cutter';
import { intersectCurves, type CurveIntersectionUnsupportedReason, type CurveRef } from '../math/CurveIntersection';
import { curveInputOfHalfEdge, faceModel, intersectCurveFace, type FaceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import {
    type RailPairValue, cloneRailPair, flipRailPair, projectToRailPair, railPairPoint, railPairScale,
} from '../math/RailPairSurface';
import { faceFaceCurves as faceSurfaceCurves, type FaceFaceCurve } from '../math/FaceIntersection';
import { TOLERANCES } from '../math/KernelTolerances';
import { flatRailPair } from '../math/PlaneRailSection';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { loopUV, railsAreClosed, uvSignedArea } from './TrimmedRail';
import { densifyLoop, isAdmissibleLoopLength, newellNormal } from './ShortCurvedLoop';
import { imprintEllipseMonogon, imprintMonogon, monogonOrNull } from './ImprintMonogon';
import { imprintDevelopedCircle } from './DevelopedArcTrim';
import { railPairOfFace } from './RailPairOfFace';
import { turnLike } from './BandSplitSense';
import { bandFeatures, cutClearOfFeatures, featuresLeftOut, hasBandFeatures, rehostBandFeatures, rehostOntoPieces } from './BandFeatures';
import { cutBandFeatures } from './BandFeatureCut';
import { storeSenseAsRead, storeWalkLike } from './SelfLoopSense';
import { collectVertexRing, isDetachedWire, writeRingFromThreading } from './VertexRing';
import { cornersOffPlane, faceHoldingWire, flatFaceNormal, outlineFlatness } from './FaceRegion';
import { weldCornerOntoEdge, weldOpenCorners } from './FaceWeld';
import { edgePieceHolding } from './SplitPiece';
import { straightCopyAt } from './StraightCopy';
import { closedArcRailsSameSense } from './ClosedRailSense';
import { BAND_CUT_SAMPLES, bandTurns, chainSamples, segStart, type BandChainSeg } from './BandChain';
import { relocateClosedBandSeam } from './ClosedBandSeamRelocation';
import {
    type GridSurfaceValue, cloneGridSurface, gridScale, gridSurfaceEval, isGridSurface, projectToGrid,
} from '../math/GridSurface';
import { gridPatchImplOrNull } from './TrimmedPatchCore';
import { tolerateCornersOffPatch, tolerateCornersOffRails, tolerateSplitOffPatch } from './SplitVertexOffPatch';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { hasRails, type TrimmedPatchFaceSurface } from './FaceSurface';
import { projectToSurface, railPairSurface, type SurfaceEval } from '../math/CurveSurfaceSolve';
import { arcOntoEnds } from './ChartOntoEnds';
import { TINY } from '../math/tolerances/basis';
import { newFace, newHalfEdge, newVertex } from './KernelJournal';
import { OWN_SIZE_DEVIATION, deviationOf } from './RenderDeviation';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { linkEdgePairAtVertex } from './VertexFanSort';
import { edgeTolerance, edgeTube } from './TouchBand';
import { pieceCutFrom } from './FaceLineage';

// ─── Public types ────────────────────────────────────────────────────

/**
 * A curve to imprint: its curve and its two end points (`t = 0` first).
 * Only a `line` reads `start` / `end` for its geometry. A curve whose two
 * ends coincide (and is not a line) is closed.
 * @internal
 */
export interface ImprintCurve {
    curve: EdgeCurve;
    start: Vector3;
    end: Vector3;
    /**
     * For a closed curve: the same loop, started at parameter `t` of this
     * one. Lets a loop that crosses a face's boundary be cut into stretches
     * that each run from one crossing to the next. An arc reseats itself.
     */
    reseat?: (t: number) => ImprintCurve | null;
    /**
     * The tolerance of the edge the curve was read from (`loopCurves`:
     * another face's loop, imprinted where the faces overlap; ADR-126). A
     * stretch of it within that much (and the face's own edge's) of the
     * face's boundary runs along that edge.
     */
    tube?: number;
}

/**
 * Why a curve did not cut a face. None of them changes anything.
 *
 * - `face-not-in-mesh`, `face-kind-unsupported` (a `host-patch`),
 *   `rails-not-carried` (a rail kind the by-value form does not hold);
 * - `off-face`: the curve does not lie on the face's surface;
 * - `outside-face`: it lies on the surface but not inside the trimmed face;
 * - `band-hosts-features`: the curve runs through a decal or window that
 *   lies on the band in its `(u, v)`, which would be cut with it (one
 *   clear of them divides the band, `BandFeatures.ts`);
 * - `wraps-band`: a stretch crosses a closed band's seam ruling where the
 *   seam is not an edge (a patch on the band), or a curve meets the seam
 *   once and goes round the band more than once, or leaves its surface;
 * - `edge-unreadable`: K1 could not read one of the face's edges;
 * - `runs-beside-edge`: the curve runs alongside one of the face's edges,
 *   nearer than K1 can tell its crossings with it apart but not within
 *   the tolerance of lying on it (ABC 00060961: a cut 2.2e-7 beside an
 *   imported Bézier edge for its whole 3.6 mm, at a tolerance of 8.2e-8);
 * - `curve-unsplittable`: the curve has no stretch of its own here (a
 *   decal's developed circle that crosses an edge);
 * - `on-boundary`: the curve runs along the face's boundary.
 * @internal
 */
export type ImprintSkipReason =
    | 'face-not-in-mesh'
    | 'face-kind-unsupported'
    | 'rails-not-carried'
    | 'off-face'
    | 'outside-face'
    | 'wraps-band'
    | 'band-hosts-features'
    | 'edge-unreadable'
    | 'runs-beside-edge'
    | 'curve-unsplittable'
    | 'on-boundary';

/**
 * A sentence a user can act on, per skip reason (ADR-108 D9; listed in the
 * plan's §8).
 * @internal
 */
export const IMPRINT_SKIP_MESSAGES: Readonly<Record<ImprintSkipReason, string>> = {
    'face-not-in-mesh': 'That face is not part of this model any more.',
    'face-kind-unsupported': 'This kind of face (a decal or a window pane) cannot be cut yet; cut the wall it lies on, or redraw it as a flat or ruled face.',
    'rails-not-carried': 'This curved face is built on a kind of curve that cannot be cut yet; redraw its edges as arcs or cubic curves.',
    'off-face': 'The curve does not lie on this face.',
    'outside-face': 'The curve lies outside this face.',
    'wraps-band': 'The curve runs across the seam of this wall, or all the way round it along a curve the wall cannot be divided at yet. Draw the cut so it stays on one side of the seam, or cut it with a flat face.',
    'band-hosts-features': 'The cut runs through something drawn on this wall (a circle or a window), which cannot be cut with it yet. Erase it, cut the wall, and draw it again.',
    'edge-unreadable': 'An edge of this face could not be read. Try again once the model has finished loading.',
    'runs-beside-edge': 'The cut runs alongside an edge of this face, too close to tell where it crosses it, but not on it.',
    'curve-unsplittable': 'This circle crosses an edge of the face, and it cannot be cut there yet. Move it clear of the edge.',
    'on-boundary': 'The curve runs along the edge of this face.',
};

/** @internal */
export interface ImprintSkip {
    reason: ImprintSkipReason;
    message: string;
}

/**
 * What {@link imprint} did to one face.
 * @internal
 */
export interface ImprintFaceResult {
    faceId: string;
    /** The faces that now stand where it stood (itself included); `[face]` when it was not cut. */
    pieces: Face[];
    /** One half-edge of each new curve edge on it (the wires below included). */
    edges: HalfEdge[];
    /**
     * The new edges that lie in it as wires (ADR-109: detached, in no face
     * loop): a stretch that stops inside the face, or a bridge from its
     * outline to a hole.
     */
    wires: HalfEdge[];
    /** Curves (or stretches) that did not cut it, and why. */
    skipped: ImprintSkip[];
}

/** @internal */
export interface ImprintResult {
    faces: ImprintFaceResult[];
    /** One half-edge of every new curve edge. */
    edges: HalfEdge[];
}

/** @internal */
export interface ImprintOptions {
    /** Incidence and weld band, world units; scale-relative by default. */
    tol?: number;
    /**
     * ADR-026 4c-X — the decal rule for a curve drawn ON a curved wall
     * (the Circle tool's circle across an edge): where the curves do not
     * reach a rail host's outline, the host keeps its rails and each piece
     * cut from it is a `host-patch` on it (as a decal's disc and a
     * window's pane are). A curve that does reach the outline cuts the
     * wall as before (`trimmed-rail` pieces). Pieces of a `host-patch`
     * are `host-patch` faces on the same wall either way.
     */
    decal?: boolean;
    /** Features on a band the caller already cut along the curves (`BandFeatureCut`): read as cut with the band. */
    featuresCut?: readonly Face[];
    /**
     * A closed `ruled` band divided by a ring all the way round it leaves
     * two `trimmed-rail` pieces on the whole band's rails, not two bands
     * between their own (`splitBand`): for a band another ring crossing
     * the first is cut into next, which lies on the whole band but on
     * neither smaller one (`BandRingJoin.crossingRingBands`).
     */
    wholeBandRails?: boolean;
}

// ─── Curves ──────────────────────────────────────────────────────────

/** A curve of one edge, the shape `splitCurveAt` reads: a twinned pair in no mesh. */
function looseEdge(curve: EdgeCurve, a: Vector3, b: Vector3): HalfEdge {
    const va: Vertex = newVertex({ id: 'imprint-a', position: a.clone(), halfEdge: null });
    const vb: Vertex = newVertex({ id: 'imprint-b', position: b.clone(), halfEdge: null });
    const free = { next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve } as const;
    const h: HalfEdge = newHalfEdge({ id: 'imprint-h', vertex: vb, twin: null, ...free });
    h.twin = newHalfEdge({ id: 'imprint-t', vertex: va, twin: h, ...free });
    return h;
}

/**
 * The stretch `[t0, t1]` of `ic` as a curve of its own, from `p0` to `p1`
 * (its points at `t0`, `t1`, which the caller has placed). `null` when the
 * curve has no stretch of its own here.
 * @internal
 */
export function sliceImprintCurve(
    ic: ImprintCurve, t0: number, t1: number, p0: Vector3, p1: Vector3, mesh: HalfEdgeMesh,
): ImprintCurve | null {
    const c = ic.curve;
    if (t0 <= 0 && t1 >= 1) return { curve: c, start: p0.clone(), end: p1.clone() };
    if (c.type === 'line') return { curve: LINE_CURVE, start: p0.clone(), end: p1.clone() };
    if (c.type === 'arc') {
        const arc: ArcCurve = {
            ...c,
            center: c.center.clone(), normal: c.normal.clone(), refAxis: c.refAxis.clone(),
            startAngle: c.startAngle + t0 * c.sweepAngle,
            sweepAngle: (t1 - t0) * c.sweepAngle,
        };
        return { curve: arc, start: p0.clone(), end: p1.clone() };
    }
    if (c.type === 'ellipse') {
        const e: EllipseCurve = {
            ...c, center: c.center.clone(), axisU: c.axisU.clone(), axisV: c.axisV.clone(),
            startAngle: c.startAngle + t0 * c.sweepAngle,
            sweepAngle: (t1 - t0) * c.sweepAngle,
        };
        return { curve: e, start: p0.clone(), end: p1.clone() };
    }
    if (c.type === 'surface-intersection') {
        const impl = surfaceIntersectionImplOrNull();
        const s = impl?.slice(c, t0, t1, [p0, p1]) ?? null;
        return s ? { curve: s, start: p0.clone(), end: p1.clone() } : null;
    }
    if (c.type === 'trim-rim') {
        // A row is cut in its own `(u, v)` curve.
        const r = sliceRowEdge(c, t0, t1);
        return r ? { curve: r, start: p0.clone(), end: p1.clone() } : null;
    }
    if (c.type === 'patch-intersection') {
        // ADR-108 K4 — the chart's nodes inside the stretch, its ends
        // solved onto both surfaces at `p0`, `p1`.
        const impl = patchIntersectionImplOrNull();
        const s = impl?.slice(c, t0, t1, [p0, p1]) ?? null;
        return s ? { curve: s, start: s.points[0].clone(), end: s.points[s.points.length - 1].clone() } : null;
    }
    // ADR-026 4c-X — a developed (or geodesic) circle's stretch is a sweep span.
    if (isIntrinsicCircleTrim(c) && (c.offset ?? 0) === 0) {
        const u = c.uvCurve;
        return { curve: developedSubArc(c, u.startAngle + t0 * u.sweepAngle, (t1 - t0) * u.sweepAngle), start: p0.clone(), end: p1.clone() };
    }
    // A Bézier or a trim: split at `p1`, then the first piece at `p0`.
    let curve: EdgeCurve = c;
    let end = ic.end;
    if (t1 < 1) {
        const r = splitCurveAt(looseEdge(curve, ic.start, end), p1, mesh);
        if (!r) return null;
        curve = r.first;
        end = p1;
    }
    if (t0 > 0) {
        const r = splitCurveAt(looseEdge(curve, ic.start, end), p0, mesh);
        if (!r) return null;
        curve = r.second;
    }
    return { curve, start: p0.clone(), end: p1.clone() };
}

/**
 * A whole circle (or ellipse) as an imprint curve that reseats itself.
 * @internal
 */
export function closedArcImprintCurve(ic: ImprintCurve): ImprintCurve {
    return withReseat(ic);
}

/** An arc that is a whole circle reseats itself (so does a developed ring, ADR-026 4c-X). */
function withReseat(ic: ImprintCurve, mesh?: HalfEdgeMesh): ImprintCurve {
    const c = ic.curve;
    if (mesh && !ic.reseat && isIntrinsicCircleTrim(c) && (c.offset ?? 0) === 0
        && Math.abs(Math.abs(c.uvCurve.sweepAngle) - 2 * Math.PI) <= TOLERANCES.developedFullSweep) {
        return {
            ...ic,
            reseat: (t) => {
                const u = c.uvCurve;
                const ring = developedSubArc(c, u.startAngle + t * u.sweepAngle, u.sweepAngle);
                const at = pointOf({ curve: ring, start: ic.start, end: ic.end }, mesh);
                if (!at) return null;
                const p = at(0);
                return { curve: ring, start: p, end: p.clone() };
            },
        };
    }
    // A curve two surfaces share (read only when closed: a loop of a
    // figure of eight round a cylinder, OCCT ZE8): its chart started again.
    if (mesh && !ic.reseat && c.type === 'surface-intersection') {
        return { ...ic, reseat: (t) => reseatSurfaceIntersection(ic, t, mesh) };
    }
    if (ic.reseat || (c.type !== 'arc' && c.type !== 'ellipse')) return ic;
    if (!(Math.abs(Math.abs(c.sweepAngle) - 2 * Math.PI) <= TOLERANCES.developedFullSweep * 2 * Math.PI)) return ic;
    return {
        ...ic,
        reseat: (t) => {
            if (c.type === 'ellipse') {
                const e: EllipseCurve = { ...c, startAngle: c.startAngle + t * c.sweepAngle };
                const q = pointOnEllipse(e, 0);
                return { curve: e, start: q, end: q.clone() };
            }
            const arc: ArcCurve = { ...c, startAngle: c.startAngle + t * c.sweepAngle };
            const p = pointOnArc(arc, 0);
            return { curve: arc, start: p, end: p.clone() };
        },
    };
}

// ─── Faces ───────────────────────────────────────────────────────────

type HostKind = 'flat' | 'rails' | 'grid';

/** A grid host's surface by value, and which way its face faces it. */
interface GridHost {
    patch: GridSurfaceValue;
    /** The face's outer loop runs clockwise in `(u, v)`: it faces `−(S_u × S_v)`. */
    reversed: boolean;
}

/** @internal How a face is cut: its kind, and what is read off it. */
export interface Host {
    kind: HostKind;
    /** The face's model (`null` for a patch read by its wall's rails alone). */
    model: FaceModel | null;
    /** A rail host's rails by value, wound so the face's loop is counter-clockwise in `(u, v)`. */
    rails: RailPairValue | null;
    sourceKind: 'ruled' | 'developable-bezier';
    closedBand: boolean;
    scale: number;
    /** ADR-026 4c-X — the face is a `host-patch` (offset 0) on this wall: its pieces are too. */
    patchOf?: string;
    /** A grid host's surface (ADR-108 K4): its pieces are `trimmed-patch` faces on it. */
    grid?: GridHost;
}

/** The grid surface a face lies on: a grid kind's own, or a `trimmed-patch` face's. */
function gridOfFace(face: Face): GridSurfaceValue | null {
    const s = face.surface;
    if (s.kind === 'trimmed-patch') return s.patch;
    return isGridSurface(s) ? s : null;
}

/**
 * Which way a grid face faces its surface: its own flag for a
 * `trimmed-patch`, else its outer loop's winding in `(u, v)`. `null` when
 * the grid emitter has not loaded or the loop has no area there.
 */
function gridHostOf(mesh: HalfEdgeMesh, face: Face, g: GridSurfaceValue): GridHost | null {
    const s = face.surface;
    if (s.kind === 'trimmed-patch') return { patch: g, reversed: s.reversed };
    const impl = gridPatchImplOrNull();
    if (!impl) return null;
    const a = impl.ringArea(g, densifyLoop(mesh.getFaceHalfEdges(face, 'outer'), OWN_SIZE_DEVIATION));
    if (!(Math.abs(a) > 0)) return null;
    return { patch: g, reversed: a < 0 };
}


/** @internal How `face` is cut, or why it is not. */
export function hostOf(mesh: HalfEdgeMesh, face: Face, opts: ImprintOptions = {}): Host | ImprintSkipReason {
    if (mesh.faces.get(face.id) !== face) return 'face-not-in-mesh';
    const s = face.surface;
    // ADR-026 4c-X — a patch lying on a curved wall (a decal's disc, a
    // window's pane) under the decal rule: cut on its wall's surface, its
    // pieces patches on the same wall (rule 18).
    if (s.kind === 'host-patch') {
        if (!opts.decal || s.offset !== 0) return 'face-kind-unsupported';
        const wall = mesh.faces.get(s.hostFaceId);
        if (!wall) return 'face-kind-unsupported';
        const h = hostOf(mesh, wall);
        if (typeof h !== 'string' && h.kind === 'rails') return { ...h, patchOf: wall.id };
        // A wall already cut into pieces (`trimmed-rail`, possibly round a
        // whole band) is read by its rails alone.
        const carried = railPairOfFace(wall);
        if (!carried) return 'face-kind-unsupported';
        const rails = cloneRailPair(carried.rails);
        return {
            kind: 'rails', model: null, rails, sourceKind: carried.sourceKind,
            closedBand: railsAreClosed(rails), scale: railPairScale(rails), patchOf: wall.id,
        };
    }
    const model = faceModel(face, { faces: mesh.faces });
    if (typeof model === 'string') return 'face-kind-unsupported';
    const b = model.bounds;
    const scale = Math.max(Math.hypot(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]), TINY); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
    if (model.plane && (s.kind === 'planar' || hasRails(s))) {
        return { kind: 'flat', model, rails: null, sourceKind: 'ruled', closedBand: false, scale };
    }
    // ADR-108 K4 / E7 — a grid kind or a `trimmed-patch` face: its pieces
    // are `trimmed-patch` faces carrying its surface by value. A tangent
    // developable too (2026-11-28): rule 27 now reads its pieces' edges,
    // its own `s`-side boundary included (`Imprint.gridPatch.test.ts`).
    const g = gridOfFace(face);
    if (g) {
        const grid = gridHostOf(mesh, face, g);
        if (!grid) return 'face-kind-unsupported';
        return {
            kind: 'grid', model, rails: null, sourceKind: 'ruled', closedBand: false,
            scale: Math.max(scale, gridScale(g)), grid,
        };
    }
    if (s.kind !== 'trimmed-rail' && !hasRails(s)) return 'face-kind-unsupported';
    const carried = railPairOfFace(face);
    if (!carried) return 'rails-not-carried';
    let rails = cloneRailPair(carried.rails);
    if (s.kind !== 'trimmed-rail') {
        const ring = loopUV(rails, densifyLoop(mesh.getFaceHalfEdges(face, 'outer'), OWN_SIZE_DEVIATION));
        if (uvSignedArea(ring) < 0) rails = flipRailPair(rails);
    }
    const rs = railPairScale(rails);
    const closedBand = railsAreClosed(rails);
    return { kind: 'rails', model, rails, sourceKind: carried.sourceKind, closedBand, scale: Math.max(scale, rs) };
}

/** Distance from `p` to the face's surface. */
function surfaceGap(host: Host, p: Vector3): number {
    if (host.kind === 'flat') {
        const pl = host.model!.plane!;
        return Math.abs(pl.n.dot(p) - pl.d);
    }
    if (host.kind === 'grid') return projectToGrid(host.grid!.patch, p).dist;
    return projectToRailPair(host.rails!, p).dist;
}

const asTrimmedRail = (f: Face, r: RailPairValue, kind: 'ruled' | 'developable-bezier'): void => {
    f.surface = tolerateCornersOffRails(f, { kind: 'trimmed-rail', rails: cloneRailPair(r), sourceKind: kind });
};

const asTrimmedPatch = (f: Face, g: GridHost): TrimmedPatchFaceSurface =>
    (f.surface = tolerateCornersOffPatch(f, { kind: 'trimmed-patch', patch: cloneGridSurface(g.patch) as TrimmedPatchFaceSurface['patch'], reversed: g.reversed }));

/** A curved face across an edge about to be split keeps its surface by value. */
function protectNeighbor(mesh: HalfEdgeMesh, he: HalfEdge, own: ReadonlySet<Face>): void {
    // ADR-110 phase 3 — every face on the edge (every use): the split
    // splits each of them.
    for (const side of halfEdgesOfEdge(he)) {
        const other = side.face;
        if (!other || own.has(other)) continue;
        // A grid-kind face's loop is its domain's boundary: once an edge of
        // it is split, it is a region of its surface, by value.
        if (isGridSurface(other.surface)) {
            const grid = gridHostOf(mesh, other, other.surface);
            // ADR-041(b) amended 2026-11-13: the tube its boundary had, recorded.
            if (grid) gridPatchImplOrNull()?.recordBoundaryTrims(mesh, other, asTrimmedPatch(other, grid).patch);
            continue;
        }
        if (!hasRails(other.surface)) continue;
        // An edge of a hole (a window in the wall) is not one of the four:
        // splitting it leaves the rails as they were (`splitEdge` keeps the
        // descriptor), so the wall keeps its kind.
        if (!mesh.getFaceHalfEdges(other, 'outer').includes(side)) continue;
        const model = faceModel(other, { faces: mesh.faces });
        if (typeof model !== 'string' && model.plane) continue; // a flat quad is re-derived by `splitEdge`
        const carried = railPairOfFace(other);
        if (!carried) continue;
        let r = carried.rails;
        const ring = loopUV(r, densifyLoop(mesh.getFaceHalfEdges(other, 'outer'), OWN_SIZE_DEVIATION));
        if (uvSignedArea(ring) < 0) r = flipRailPair(r);
        asTrimmedRail(other, r, carried.sourceKind);
    }
}

/**
 * Every loop of a face: the simple outer loop, then each inner loop.
 * @internal
 */
export function loopsOf(mesh: HalfEdgeMesh, face: Face): Array<{ outer: boolean; edges: HalfEdge[] }> {
    const out = [{ outer: true, edges: mesh.getFaceHalfEdges(face) }];
    for (let i = 0; i < face.innerLoops.length; i++) out.push({ outer: false, edges: mesh.getFaceHalfEdges(face, i) });
    return out;
}

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/** Is `p` on the interior of `he`, within `tol`? */
function onEdgeInterior(mesh: HalfEdgeMesh, he: HalfEdge, p: Vector3, band: number, tube = 0): boolean {
    const a = originOf(he).position, b = he.vertex.position;
    if (a.distanceTo(p) <= band || b.distanceTo(p) <= band) return false;
    const tol = band + tube;
    const c = he.curve;
    if (c.type === 'line') {
        const ab = new Vector3().subVectors(b, a);
        const len = ab.lengthSq();
        if (!(len > 0)) return false;
        const t = new Vector3().subVectors(p, a).dot(ab) / len;
        if (!(t > 0 && t < 1)) return false;
        return p.distanceTo(ab.multiplyScalar(t).add(a)) <= tol;
    }
    if (c.type === 'arc') return nearestPointOnArc(c, p).distance <= tol;
    if (c.type === 'ellipse') return nearestPointOnEllipse(c, p).distance <= tol;
    if (clearOfCurveBox(he, p, tol)) return false;
    const hit = pointOnFreeformEdgeInterior(he, p, tol, mesh);
    return !!hit && hit.distance <= tol;
}

/**
 * The vertex at `p` on the boundary of one of `faces`: an existing vertex
 * within `tol` (or `tube`, the tube of the edge the curve was read from,
 * ADR-126), else a new one splitting the edge that holds `p`; or `null`.
 */
function vertexOnBoundary(
    mesh: HalfEdgeMesh, faces: readonly Face[], p: Vector3, tol: number, own: ReadonlySet<Face>, tube = 0,
): Vertex | null {
    let bestV: Vertex | null = null;
    let bestD = Math.max(tol, tube);
    for (const f of faces) {
        for (const loop of loopsOf(mesh, f)) {
            for (const h of loop.edges) {
                const d = h.vertex.position.distanceTo(p);
                if (d <= bestD) { bestD = d; bestV = h.vertex; }
            }
        }
    }
    if (bestV) return bestV;
    for (const f of faces) {
        for (const loop of loopsOf(mesh, f)) {
            for (const h of loop.edges) {
                // An imported edge holds what lies in its tube (ADR-041(b), amended 2026-11-13).
                if (!onEdgeInterior(mesh, h, p, tol, edgeTube(h)) && !(edgeTolerance(h) > 0 && onEdgeInterior(mesh, h, p, tol, Math.max(edgeTube(h), outlineFlatness(mesh, f, tol))))) continue;
                protectNeighbor(mesh, h, own);
                const v = mesh.splitEdge(h, splitPointOnEdgeCurve(h, originOf(h).position, h.vertex.position, p));
                tolerateSplitOffPatch(h, v);
                return v;
            }
        }
    }
    return null;
}

/** Is the edge of `face`'s loops holding `p` (at a vertex: either edge there) one with no face beyond it? */
function freeOutlineAt(mesh: HalfEdgeMesh, face: Face, p: Vector3, tol: number): boolean {
    for (const loop of loopsOf(mesh, face)) {
        for (const h of loop.edges) {
            const free = !h.twin!.face && !h.radialNext && !h.twin!.radialNext;
            if (onEdgeInterior(mesh, h, p, tol) || h.vertex.position.distanceTo(p) <= tol || originOf(h).position.distanceTo(p) <= tol) {
                if (!free) return false;
            }
        }
    }
    return true;
}

/**
 * The existing edge the straight `curve` lies along, end to end
 * (each end at a vertex of the edge or on its interior), that is the free
 * edge of another face standing out of the flat `face`'s plane: a face on
 * one side, none on the other, and not one of `own`.
 */
function alongFreeEdge(mesh: HalfEdgeMesh, face: Face, curve: ImprintCurve, own: ReadonlySet<Face>, tol: number): HalfEdge | null {
    if (curve.curve.type !== 'line') return null;
    const n = flatFaceNormal(mesh, face);
    if (!n) return null;
    const off = (f: Face) => mesh.getFaceVertices(f).some((v) => Math.abs(v.position.clone().sub(curve.start).dot(n)) > tol);
    const mid = curve.start.clone().add(curve.end).multiplyScalar(0.5);
    const on = (h: HalfEdge, p: Vector3) =>
        originOf(h).position.distanceTo(p) <= tol || h.vertex.position.distanceTo(p) <= tol || onEdgeInterior(mesh, h, p, tol);
    for (const c of mesh.spatialIndex.query(mid, tol)) {
        if (c.type !== 'edge') continue;
        const h = mesh.halfEdges.get(c.id);
        if (!h || h.curve.type !== 'line' || !h.twin) continue;
        const other = h.face ?? h.twin.face;
        if (!other || (h.face && h.twin.face) || own.has(other) || !off(other)) continue;
        if (onEdgeInterior(mesh, h, mid, tol) && on(h, curve.start) && on(h, curve.end)) return h;
    }
    return null;
}

/**
 * Split the edge of `he` at `p` (on its interior) as the imprint does: a
 * curved face across it that would no longer read its surface from its
 * loop keeps it by value first. Returns the new vertex.
 * @internal
 */
export function splitEdgeForImprint(mesh: HalfEdgeMesh, he: HalfEdge, p: Vector3): Vertex {
    protectNeighbor(mesh, he, new Set());
    const v = mesh.splitEdge(he, splitPointOnEdgeCurve(he, originOf(he).position, he.vertex.position, p));
    tolerateSplitOffPatch(he, v);
    return v;
}

/**
 * Is `p` on the interior of the edge of `he`, within `tol` (and not
 * within `tol` of its ends)?
 * @internal
 */
export function onImprintEdgeInterior(mesh: HalfEdgeMesh, he: HalfEdge, p: Vector3, tol: number): boolean {
    return onEdgeInterior(mesh, he, p, tol);
}

// ─── Planning ────────────────────────────────────────────────────────

/**
 * Where a stretch ends: on the face's outer loop, on the rim of one of its
 * holes, or inside the face (the curve's own end).
 */
type EndKind = 'outer' | 'hole' | 'free';

interface Stretch {
    curve: ImprintCurve;
    /** A point of the stretch well inside the face. */
    inside: Vector3;
    ends: [EndKind, EndKind];
    /** A whole loop from one vertex of the boundary back to it. */
    petal?: boolean;
}

interface Island {
    curve: ImprintCurve;
    inside: Vector3;
}

/**
 * A closed curve all the way round a closed band, meeting its seam once.
 * @internal
 */
export interface BandCut {
    /** The curve, started at the seam crossing. */
    curve: ImprintCurve;
    inside: Vector3;
    /** The curve as several pieces end to end, from the seam crossing back to it (`imprintBandChain`). */
    chain?: BandChainSeg[];
}

interface FacePlan {
    stretches: Stretch[];
    islands: Island[];
    bands: BandCut[];
    skipped: ImprintSkipReason[];
}

/** Samples of a curve for the on-surface test. */
const ON_FACE_SAMPLES = 9;

interface Cut {
    t: number;
    point: Vector3;
    outer: boolean;
}

/**
 * Why a cut's crossings with an edge of its face could not be read: a
 * curve the solver resolved no crossings with at any depth runs beside
 * the edge (`runs-beside-edge`); any other refusal is the edge's
 * (`edge-unreadable`).
 * @internal
 */
export function unreadCrossingsSkip(reason: CurveIntersectionUnsupportedReason): 'edge-unreadable' | 'runs-beside-edge' {
    return reason === 'unresolved-topology' ? 'runs-beside-edge' : 'edge-unreadable';
}

/** Where `ic` meets the face's loops, plus the overlap stretches. */
function cutsOf(
    mesh: HalfEdgeMesh, face: Face, ic: ImprintCurve, tol: number,
): { cuts: Cut[]; along: Array<[number, number]> } | 'edge-unreadable' | 'runs-beside-edge' {
    const ref: CurveRef = { curve: ic.curve, start: ic.start, end: ic.end };
    const cuts: Cut[] = [];
    const along: Array<[number, number]> = [];
    for (const loop of loopsOf(mesh, face)) {
        for (const h of loop.edges) {
            const r = intersectCurves(
                ref,
                { curve: h.curve, start: originOf(h).position, end: h.vertex.position },
                { tol, hostOf: (id) => mesh.faces.get(id) ?? null },
            );
            if (r.kind !== 'ok') return unreadCrossingsSkip(r.reason);
            for (const c of r.crossings) cuts.push({ t: c.tA, point: c.point.clone(), outer: loop.outer });
            for (const o of r.overlaps) {
                along.push([o.a[0], o.a[1]]);
                cuts.push({ t: o.a[0], point: o.points[0].clone(), outer: loop.outer });
                cuts.push({ t: o.a[1], point: o.points[1].clone(), outer: loop.outer });
            }
        }
    }
    cuts.sort((x, y) => x.t - y.t);
    // One crossing per point (a vertex is met by two of its edges).
    const merged: Cut[] = [];
    for (const c of cuts) {
        const prev = merged.at(-1);
        if (prev && prev.point.distanceTo(c.point) <= tol) { prev.outer = prev.outer && c.outer; continue; }
        merged.push(c);
    }
    return { cuts: merged, along };
}

function planCurve(
    mesh: HalfEdgeMesh, face: Face, host: Host, ic0: ImprintCurve, tol: number, plan: FacePlan,
    inFace: (p: Vector3) => 'inside' | 'outside' | 'indeterminate' = (p) => containment(mesh, p, face),
): void {
    let ic = withReseat(ic0, mesh);
    const at0 = pointOf(ic, mesh);
    if (!at0) { plan.skipped.push('curve-unsplittable'); return; }
    // 1. On the surface.
    const onTol = Math.max(tol, TOLERANCES.railSurfaceIncidenceRel * host.scale);
    for (let i = 0; i < ON_FACE_SAMPLES; i++) {
        if (!(surfaceGap(host, at0(i / (ON_FACE_SAMPLES - 1))) <= 64 * onTol)) { plan.skipped.push('off-face'); return; }
    }
    // Step 1 judged how far the curve is off the surface (`onTol`); the loop test only places it, so on a flat host it
    // reads the sample on the plane it reads the corners on: a stretch ending on a tolerant edge runs off the plane by
    // more than the test's band (NIST CTC 02), and an imported face's corners tilt off its plane (ABC 0007 00077510).
    const pl = host.kind === 'flat' ? host.model?.plane : null;
    const onPlane = (p: Vector3): Vector3 => (pl ? p.clone().addScaledVector(pl.n, pl.d - pl.n.dot(p)) : p);
    const inside = (p: Vector3): boolean => inFace(pl ? ontoLoopPlane(mesh, face, onPlane(p)) : p) === 'inside';
    const closed = ic.curve.type !== 'line' && ic.start.distanceTo(ic.end) <= tol;

    // 2. Crossings.
    let found = cutsOf(mesh, face, ic, tol);
    if (typeof found === 'string') { plan.skipped.push(found); return; }
    if (closed) {
        const real = found.cuts;
        if (real.length === 0) {
            const mid = at0(0.5);
            if (inside(mid)) plan.islands.push({ curve: ic, inside: mid });
            else plan.skipped.push('outside-face');
            return;
        }
        // A loop starting where it meets the boundary (a loop of a figure
        // of eight, through the point the other loop is cut at: OCCT ZE8)
        // needs no new start.
        if (!real.some((c) => c.point.distanceTo(ic.start) <= tol)) {
            const re = ic.reseat?.(real[0].t) ?? null;
            if (!re) { plan.skipped.push('curve-unsplittable'); return; }
            ic = re;
            found = cutsOf(mesh, face, ic, tol);
            if (typeof found === 'string') { plan.skipped.push(found); return; }
        }
    }
    const at = pointOf(ic, mesh);
    if (!at) { plan.skipped.push('curve-unsplittable'); return; }
    const cuts = found.cuts, endTol = Math.max(tol, ic.tube ?? 0); // an end read off a tolerant edge meets the boundary in its tube (ADR-126)
    const params: Array<{ t: number; point: Vector3; cut: Cut | null }> = [];
    const addEnd = (t: number, p: Vector3): void => {
        const near = cuts.find((c) => c.point.distanceTo(p) <= endTol) ?? endOnLoop(mesh, face, p, t, endTol, pl ? cornersOffPlane(mesh, face, pl, tol) : 0);
        params.push({ t, point: near ? near.point : p.clone(), cut: near ?? null });
    };
    addEnd(0, ic.start);
    for (const c of found.cuts) {
        if (c.point.distanceTo(ic.start) <= tol || c.point.distanceTo(ic.end) <= tol) continue;
        params.push({ t: c.t, point: c.point, cut: c });
    }
    addEnd(1, ic.end);
    params.sort((x, y) => x.t - y.t);
    const along = found.along;
    let any = false;
    for (let k = 0; k + 1 < params.length; k++) {
        const a = params[k], b = params[k + 1];
        if (!(b.t > a.t)) continue;
        const tm = 0.5 * (a.t + b.t);
        if (along.some(([lo, hi]) => tm >= lo && tm <= hi)) { plan.skipped.push('on-boundary'); continue; }
        const mid = at(tm);
        if (!inside(mid)) continue;
        any = true;
        // A stretch lying along the boundary to within the weld band (an
        // overlap K1 read as two crossings a hair apart), or inside an
        // imported edge's tube (ADR-041(b): NIST CTC 05, a cut leaving a
        // shallow crease within the tube and meeting the edge 5e-6 on), is
        // not a cut.
        if (alongLoops(mesh, face, mid, [a.point, b.point], tol, ic.tube ?? 0)) { plan.skipped.push('on-boundary'); continue; }
        const kindOf = (p: { cut: Cut | null }): EndKind => (!p.cut ? 'free' : p.cut.outer ? 'outer' : 'hole');
        if (a.cut && b.cut && a.point.distanceTo(b.point) <= tol) {
            // A loop that meets the boundary once. Round a closed band it
            // divides the band in two (`splitBand`: two bands, or two
            // trimmed pieces); elsewhere it only touches the boundary.
            const petal = closed && a.t <= 0 && b.t >= 1;
            const band = host.kind === 'rails' && host.closedBand && host.patchOf === undefined;
            if (band && !(petal && bandWinding(mesh, host, { curve: ic, inside: mid }) === 0)) plan.bands.push({ curve: ic, inside: mid });
            // A whole loop through one vertex of the boundary, inside the
            // face (the second loop of a figure of eight, through the
            // point the first is cut at: OCCT ZE8): the region it bounds
            // is a face of its own, and the face's loop passes the vertex
            // twice (two holes meeting at a corner, rule 32).
            else if (petal) plan.stretches.push({ curve: ic, inside: mid, ends: [kindOf(a), kindOf(b)], petal: true });
            else plan.skipped.push('on-boundary');
            continue;
        }
        if (host.kind === 'rails' && host.closedBand && wrapsSeam(host.rails!, at, a.t, b.t, tol)) {
            plan.skipped.push('wraps-band');
            continue;
        }
        const piece = sliceImprintCurve(ic, a.t, b.t, a.point, b.point, mesh);
        if (!piece) { plan.skipped.push('curve-unsplittable'); continue; }
        plan.stretches.push({ curve: ic.tube === undefined ? piece : { ...piece, tube: ic.tube }, inside: mid, ends: [kindOf(a), kindOf(b)] });
    }
    if (!any) plan.skipped.push('outside-face');
}

/** An imported edge's tube: the widest trim tolerance of its halves (ADR-041(b)). */

/**
 * An end on the face's loop that is not one of its crossings: a cut there.
 * Within an imported edge's tube (ADR-041(b), amended 2026-11-13: NIST CTC
 * 02, a plane's line 3e-6 short of a 2.9e-6 tube), or within the band of
 * any edge or corner it meets without crossing (ABC 00068438, a corner
 * 6e-11 off; 00068452, an edge 5e-11 off); read as free, it was a wire.
 * @internal
 */
export function endOnLoop(mesh: HalfEdgeMesh, face: Face, p: Vector3, t: number, tol: number, flatness = 0): Cut | undefined {
    for (const loop of loopsOf(mesh, face)) {
        for (const h of loop.edges) {
            const tube = Math.max(edgeTube(h), flatness);
            if (onEdgeInterior(mesh, h, p, tol, tube) || h.vertex.position.distanceTo(p) <= tol) return { t, point: p.clone(), outer: loop.outer };
        }
    }
    return undefined;
}

/** Does the stretch from `ends[0]` to `ends[1]` through `mid` lie along the face's boundary (`stretchAlongEdges`)? */
function alongLoops(mesh: HalfEdgeMesh, face: Face, mid: Vector3, ends: readonly Vector3[], tol: number, tube = 0): boolean {
    const own = (h: HalfEdge) => edgeTube(h) + tube;
    const near = (h: HalfEdge, p: Vector3) => h.vertex.position.distanceTo(p) <= tol || onEdgeInterior(mesh, h, p, tol, own(h));
    return stretchAlongEdges(loopsOf(mesh, face).flatMap((l) => l.edges), mid, ends, near, (h, p) => near(h, p) || originOf(h).position.distanceTo(p) <= tol);
}

/** Is `p` within `tol` of an edge of the face's loops, or inside its tube? For many points of an unchanging face: an edge is skipped off its curve's box grown by its band (`paddedCurveBox`). */
function preparedOnLoops(mesh: HalfEdgeMesh, face: Face, tol: number): (p: Vector3) => boolean {
    const edges: { h: HalfEdge; own: number; box: Float64Array | null }[] = [];
    for (const loop of loopsOf(mesh, face)) {
        for (const h of loop.edges) {
            const own = edgeTube(h);
            edges.push({ h, own, box: paddedCurveBox(h, tol + own) });
        }
    }
    return (p) => {
        for (const { h, own, box } of edges) {
            if (box && (p.x < box[0] || p.y < box[1] || p.z < box[2] || p.x > box[3] || p.y > box[4] || p.z > box[5])) continue;
            if (h.vertex.position.distanceTo(p) <= tol || onEdgeInterior(mesh, h, p, tol, own)) return true;
        }
        return false;
    };
}

// ─── Changing the mesh ───────────────────────────────────────────────

/** Settle the surface of a piece of a flat host: ADR-003's ruled quad stays, any other loop is planar. */
function settleFlat(mesh: HalfEdgeMesh, f: Face): void {
    const loop = mesh.getFaceHalfEdges(f);
    const straightQuad = loop.length === 4 && loop.every((h) => h.curve.type === 'line');
    if (!straightQuad || loop.some((h) => edgeTolerance(h) > 0)) f.surface = { kind: 'planar' }; // an imported flat face's piece stays flat (ADR-126)
}

/**
 * A closed curve inside `host`, as two edges between two new vertices: a
 * face inside it, and a hole in `host` around that face.
 */
function attachRing(
    mesh: HalfEdgeMesh, host: Face, h: Host, halves: [ImprintCurve, ImprintCurve], inside: Vector3,
): [Face, HalfEdge, HalfEdge] {
    const p = mesh.addVertex(halves[0].start.clone());
    const q = mesh.addVertex(halves[0].end.clone());
    const first = mesh.createHalfEdgePair(p, q, halves[0].curve);
    const second = mesh.createHalfEdgePair(q, p, halves[1].curve);
    const forward: [HalfEdge, HalfEdge] = [first.h1, second.h1];
    const backward: [HalfEdge, HalfEdge] = [second.h2, first.h2];
    const link = (loop: [HalfEdge, HalfEdge]): void => {
        loop[0].next = loop[1]; loop[1].prev = loop[0];
        loop[1].next = loop[0]; loop[0].prev = loop[1];
    };
    link(forward);
    link(backward);
    writeRingFromThreading([...forward, ...backward]); // ADR-109: the ring follows the threading
    const pts = [
        ...sampleHalfEdgeUniform(forward[0], 9, mesh).slice(0, -1),
        ...sampleHalfEdgeUniform(forward[1], 9, mesh).slice(0, -1),
    ];
    // The island runs like its host: counter-clockwise about the host's
    // front (a flat host), or in its `(u, v)` (a rail host).
    let forwardIsIsland: boolean;
    if (h.kind === 'rails') {
        forwardIsIsland = uvSignedArea(loopUV(h.rails!, pts)) > 0;
    } else if (h.kind === 'grid') {
        forwardIsIsland = gridRunsLikeHost(h.grid!, pts);
    } else {
        const hostNormal = newellNormal(densifyLoop(mesh.getFaceHalfEdges(host), OWN_SIZE_DEVIATION));
        forwardIsIsland = newellNormal(pts).dot(hostNormal) > 0;
    }
    const islandLoop = forwardIsIsland ? forward : backward;
    const holeLoop = forwardIsIsland ? backward : forward;
    const island: Face = newFace({ id: newEntityId(), outerLoop: islandLoop[0], innerLoops: [], surface: { kind: 'planar' } });
    for (const e of islandLoop) { e.face = island; }
    mesh.faces.set(island.id, island); pieceCutFrom(island, host);
    mesh.spatialIndex.insert({ id: island.id, position: inside.clone(), type: 'face' });
    mesh.punchHole(host, holeLoop[0]);
    adoptHolesInside(mesh, host, island, holeLoop[0]);
    p.halfEdge = first.h1;
    q.halfEdge = second.h1;
    return [island, first.h1, second.h1];
}

/**
 * The holes of `host` that a new island (`attachRing`, `closeWireRing`,
 * a monogon) closes round go with it: a section imprinted round a bore
 * the cut had already made (NIST FTC 06: a part's section on a cutter's
 * face, its bore imprinted first) holds the bore, and a hole left in the
 * host would overlap the hole the island punched there. Holes clear of
 * the island stay. Only the island's new hole in `host` is skipped.
 */
function adoptHolesInside(mesh: HalfEdgeMesh, host: Face, island: Face, hole: HalfEdge): void {
    if (host.innerLoops.length < 2) return;
    const keep: HalfEdge[] = [];
    let moved = false;
    for (const root of host.innerLoops) {
        if (root === hole || containment(mesh, root.vertex.position, island) !== 'inside') { keep.push(root); continue; }
        island.innerLoops.push(root);
        let e: HalfEdge | null = root;
        for (let k = 0; e && k <= mesh.loopWalkBound(); k++) { e.face = island; e = e.next; if (e === root) break; }
        moved = true;
    }
    if (!moved) return;
    host.innerLoops = keep;
    for (const f of [host, island]) invalidateFaceSimpleCache(mesh, f);
}

/** Does the closed chain `pts` on a grid host's surface run like the host's outer loop in `(u, v)`? */
function gridRunsLikeHost(g: GridHost, pts: readonly Vector3[]): boolean {
    const a = gridPatchImplOrNull()?.ringArea(g.patch, pts) ?? 0;
    return g.reversed ? a < 0 : a > 0;
}

/** The piece of `pieces` that holds `p` strictly inside. */
function pieceHolding(mesh: HalfEdgeMesh, pieces: readonly Face[], p: Vector3): Face | null {
    for (const f of pieces) if (containment(mesh, p, f) === 'inside') return f;
    return null;
}

// ─── Wires lying in a face (ADR-109) ─────────────────────────────────

/** Every outgoing half-edge at `v` is a detached wire (or `v` has none). */
function wireOnlyVertex(mesh: HalfEdgeMesh, v: Vertex): boolean {
    if (!v.halfEdge) return true;
    try {
        return collectVertexRing(v, mesh.loopWalkBound(), 'imprint').every(isDetachedWire);
    } catch {
        return false;
    }
}

/**
 * Whether `v` is joined to some face's loop: it is on a loop, or a run of
 * detached wires leads from it to a vertex that is.
 */
function anchoredVertex(mesh: HalfEdgeMesh, v: Vertex): boolean {
    const bound = mesh.loopWalkBound();
    const seen = new Set<Vertex>([v]);
    const queue = [v];
    while (queue.length > 0 && seen.size <= bound) {
        const u = queue.shift()!;
        let ring: HalfEdge[];
        try { ring = collectVertexRing(u, bound, 'imprint'); } catch { return true; }
        for (const h of ring) {
            if (!isDetachedWire(h)) return true;
            if (!seen.has(h.vertex)) { seen.add(h.vertex); queue.push(h.vertex); }
        }
    }
    return false;
}

/**
 * A wire `a → b` carrying `curve`, detached (ADR-109: in both vertex rings,
 * in no face loop). Face detection does not run: a ring the wire closes is
 * made an island by {@link closeWireRing}.
 */
function addDetachedWire(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, curve: EdgeCurve): HalfEdge {
    const { h1, h2 } = mesh.createHalfEdgePair(a, b, curve);
    linkEdgePairAtVertex(mesh, a, h1, h2, true);
    linkEdgePairAtVertex(mesh, b, h2, h1, true);
    return h1;
}

/**
 * The simple ring of detached wires through `start`, in order (`start`
 * first), when every vertex on it has exactly two edges, both wires.
 * `null` otherwise.
 */
function wireRingThrough(mesh: HalfEdgeMesh, start: HalfEdge): HalfEdge[] | null {
    const bound = mesh.loopWalkBound();
    const out: HalfEdge[] = [];
    let h = start;
    for (let k = 0; k <= bound; k++) {
        out.push(h);
        let ring: HalfEdge[];
        try { ring = collectVertexRing(h.vertex, bound, 'imprint'); } catch { return null; }
        if (ring.length !== 2 || !ring.every(isDetachedWire)) return null;
        const next = ring.find((e) => e !== h.twin);
        if (!next) return null;
        if (next === start) return out;
        h = next;
    }
    return null;
}

/**
 * Turn a simple ring of detached wires lying in `host` into an island: a
 * face inside it, and a hole in `host` round that face. The island runs
 * like its host (as {@link attachRing}'s does).
 */
function closeWireRing(mesh: HalfEdgeMesh, host: Face, h: Host, ring: HalfEdge[], inside: Vector3): Face | null {
    const forward = ring;
    const backward = [...ring].reverse().map((e) => e.twin!);
    if (!isAdmissibleLoopLength(forward)) return null;
    const link = (loop: HalfEdge[]): void => {
        for (let i = 0; i < loop.length; i++) {
            const a = loop[i], b = loop[(i + 1) % loop.length];
            a.next = b; b.prev = a;
        }
    };
    link(forward);
    link(backward);
    writeRingFromThreading([...forward, ...backward]);
    const pts: Vector3[] = [];
    for (const e of forward) pts.push(...sampleHalfEdgeUniform(e, 9, mesh).slice(0, -1));
    let forwardIsIsland: boolean;
    if (h.kind === 'rails') {
        forwardIsIsland = uvSignedArea(loopUV(h.rails!, pts)) > 0;
    } else if (h.kind === 'grid') {
        forwardIsIsland = gridRunsLikeHost(h.grid!, pts);
    } else {
        const hostNormal = newellNormal(densifyLoop(mesh.getFaceHalfEdges(host), OWN_SIZE_DEVIATION));
        forwardIsIsland = newellNormal(pts).dot(hostNormal) > 0;
    }
    const islandLoop = forwardIsIsland ? forward : backward;
    const holeLoop = forwardIsIsland ? backward : forward;
    const island: Face = newFace({ id: newEntityId(), outerLoop: islandLoop[0], innerLoops: [], surface: { kind: 'planar' } });
    for (const e of islandLoop) e.face = island;
    mesh.faces.set(island.id, island); pieceCutFrom(island, host);
    mesh.spatialIndex.insert({ id: island.id, position: inside.clone(), type: 'face' });
    mesh.punchHole(host, holeLoop[0]);
    adoptHolesInside(mesh, host, island, holeLoop[0]);
    return island;
}

// ─── A cut all the way round a closed band ───────────────────────────

/**
 * Is the closed conic `curve` in step with the `ruled` band's rulings: its
 * point at each `u` on the ruling through the rails' points there, so the
 * two bands it divides the wall into are each `ruled` between their own
 * rails? Checked to rounding at seven points round each rail, three across
 * the band.
 */
function conicInStep(h: Host, railA: HalfEdge, railB: HalfEdge, curve: ArcCurve | EllipseCurve): boolean {
    const evalRail = (c: EdgeCurve, u: number): Vector3 | null => {
        if (c.type === 'arc') return pointOnArc(c, u);
        if (c.type === 'ellipse') return pointOnEllipse(c, u);
        return null;
    };
    for (const rail of [railA, railB]) {
        // Each rail in its own parameter, the cut in step with it (both
        // start on the seam; one may run round the other way).
        const same = closedArcRailsSameSense(rail.curve, curve);
        if (same === null) return false;
        for (let i = 1; i < 8; i++) {
            const u = i / 8;
            const p = evalRail(rail.curve, u);
            const q = evalRail(curve, same ? u : 1 - u);
            if (!p || !q) return false;
            // To rounding, not to the weld band: a cut out of step with
            // the rulings (a plane slanted through a cone) leaves chords a
            // few parts in a million inside the wall, which the weld band
            // would pass.
            for (const v of [0.25, 0.5, 0.75]) {
                const x = p.clone().lerp(q, v);
                if (!(projectToRailPair(h.rails!, x).dist <= 64 * TOLERANCES.railSurfaceIncidenceRel * h.scale)) {
                    return false;
                }
            }
        }
    }
    return true;
}

/** How many times the closed curve `bc` goes round the band (see {@link bandTurns}). */
function bandWinding(mesh: HalfEdgeMesh, h: Host, bc: BandCut): number | null {
    const at = pointOf(bc.curve, mesh);
    return at ? bandTurns(h.rails!, h.scale, Array.from({ length: BAND_CUT_SAMPLES }, (_, i) => at(i / BAND_CUT_SAMPLES))) : null;
}

/**
 * Divide the closed band `face` (a `ruled` wall whose rails are whole
 * loops, or a `trimmed-rail` piece of one that runs all the way round it)
 * along the closed curve `bc`, which runs all the way round it and meets
 * its seam ruling once. The seam is split where the curve crosses it; one
 * band keeps the face, the other is a new face.
 *
 * - A whole circle or ellipse in step with a `ruled` band's rulings
 *   ({@link conicInStep}: any plane through a cylinder, a plane square to a
 *   cone's axis) is a self-loop edge at the seam vertex, and leaves two
 *   `ruled` bands, each between its own two rails (the face keeps rail A's
 *   band).
 * - Any other curve (a slanted plane through a cone: its ellipse is out of
 *   step with the rulings; a curve that is not a conic: a cut by a curved
 *   sheet, a `surface-intersection`) leaves two `trimmed-rail` pieces on
 *   the band's rail pair by value. Each is simple in that `(u, v)`: the
 *   curve meets the seam ruling once and goes round once, so read from one
 *   side of the seam to the other it is a Jordan arc across the face's
 *   ring, dividing it in two. The curve is two edges, through the seam
 *   vertex and its own half-way point (as an island's ring is), so each
 *   edge's sense is read off its ends.
 *
 * Returns the new face and the curve's edges, or a reason. Every reason is
 * found before anything changes.
 * @internal
 */
export function splitBand(
    mesh: HalfEdgeMesh, face: Face, h: Host, bc: BandCut, tol: number, own: ReadonlySet<Face>, wholeRails = false,
): { other: Face; edges: HalfEdge[] } | ImprintSkipReason {
    const s = face.surface;
    if ((s.kind !== 'ruled' && s.kind !== 'trimmed-rail') || !h.rails) return 'wraps-band';
    // ADR-108 K7 (1): a band carrying features is divided in its own `(u, v)` (`BandFeatures.ts`).
    const features = bandFeatures(mesh, face), carries = hasBandFeatures(features);
    const raw = bc.curve.curve;
    const conic = !bc.chain && s.kind === 'ruled' && (raw.type === 'arc' || raw.type === 'ellipse')
        ? turnLike(raw, s.railA.curve) : null;
    const asBands = !wholeRails && !carries && s.kind === 'ruled' && conic !== null && conicInStep(h, s.railA, s.railB, conic);
    // Anything else is divided into two trimmed pieces, which needs the
    // curve to go round the band once (a loop that only touches the seam
    // and comes back is not a cut all the way round; `imprintBandChain` checks a chain).
    let segs: BandChainSeg[] | null = bc.chain ?? null;
    let forward: Vector3[] | null = null;
    if (!asBands && !segs) {
        const at = pointOf(bc.curve, mesh);
        forward = at && Array.from({ length: BAND_CUT_SAMPLES }, (_, i) => at(i / BAND_CUT_SAMPLES));
        const w = forward && bandTurns(h.rails, h.scale, forward);
        if (w === 0) return 'on-boundary';
        if (!at || w === null || Math.abs(w) !== 1) return 'wraps-band';
        const mid = at(0.5);
        const a = sliceImprintCurve(bc.curve, 0, 0.5, bc.curve.start, mid, mesh);
        const b = sliceImprintCurve(bc.curve, 0.5, 1, mid, bc.curve.end, mesh);
        if (!a || !b) return 'curve-unsplittable';
        segs = [{ curve: a, flip: false }, { curve: b, flip: false }];
    } else if (segs) {
        forward = chainSamples(segs, mesh);
        if (!forward) return 'curve-unsplittable';
    }
    if (carries && !cutClearOfFeatures(mesh, h.rails, forward!, features)) return 'band-hosts-features';
    // The seam is split where the curve meets it. (Nothing below refuses
    // once it is: the two parts it leaves are the curve's two sides.)
    const vm = vertexOnBoundary(mesh, [face], segs ? segStart(segs[0]) : bc.curve.start, tol, own);
    // `splitEdge` downgrades a rail face whose loop is no longer four edges;
    // the band is a band again once it is divided.
    face.surface = s;
    if (!vm) return 'wraps-band';
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const arrivals = loop.filter((e) => e.vertex === vm);
    if (arrivals.length !== 2) return 'wraps-band';
    const [in1, in2] = arrivals;
    const out1 = in1.next!, out2 = in2.next!;
    // Part 1 runs out1 … in2, part 2 out2 … in1.
    const partOf = (from: HalfEdge, to: HalfEdge): HalfEdge[] => {
        const out: HalfEdge[] = [];
        let e = from;
        for (let k = 0; k <= loop.length; k++) {
            out.push(e);
            if (e === to) return out;
            e = e.next!;
        }
        return out;
    };
    const p1 = partOf(out1, in2), p2 = partOf(out2, in1);
    let keepPart: HalfEdge[], otherPart: HalfEdge[];
    /** The curve's half-edges closing part 1 (from `vm` back to it), and part 2. */
    let x: HalfEdge[], y: HalfEdge[];
    let keepSurface: Face['surface'], otherSurface: Face['surface'];
    let ringOnKeep: HalfEdge | null = null;
    if (asBands && s.kind === 'ruled') {
        const railA = s.railA, railB = s.railB;
        const aIn1 = p1.includes(railA), bIn1 = p1.includes(railB);
        if (aIn1 === bIn1 || p2.includes(railA) === p2.includes(railB)) return 'wraps-band';
        const pair = mesh.createHalfEdgePair(vm, vm, conic!);
        x = [pair.h1]; y = [pair.h2];
        ringOnKeep = aIn1 ? pair.h1 : pair.h2;
        keepPart = aIn1 ? [...p1, ...x] : [...p2, ...y];
        otherPart = aIn1 ? [...p2, ...y] : [...p1, ...x];
        keepSurface = { kind: 'ruled', railA, railB: aIn1 ? pair.h1 : pair.h2 };
        otherSurface = { kind: 'ruled', railA: aIn1 ? pair.h2 : pair.h1, railB };
    } else {
        // The way round the curve that closes part 1 is the one that leaves
        // it counter-clockwise in the band's `(u, v)` (the face's own sense);
        // part 2 is then closed the other way. The curve meets the seam once
        // and goes round once, so one of the two ways does.
        const fw = forward!;
        const area = (part: readonly HalfEdge[], closing: readonly Vector3[]): number => {
            const pts: Vector3[] = [];
            for (const e of part) pts.push(...tessellateHalfEdge(e, deviationOf(e), mesh).slice(0, -1));
            return uvSignedArea(loopUV(h.rails!, [...pts, ...closing]));
        };
        // Both parts must come out counter-clockwise: one part alone can read
        // positive while it crosses itself (the curve run the wrong way
        // round it). The right way keeps both parts' areas positive; take
        // the way whose smaller area is the larger.
        const backward = [fw[0], ...fw.slice(1).reverse()];
        const forwardClosesP1 = Math.min(area(p1, fw), area(p2, backward))
            >= Math.min(area(p1, backward), area(p2, fw));
        // The curve's edges, vm → q1 → … → vm (a piece walked end to start is its edge's second half).
        const verts: Vertex[] = [vm];
        for (let i = 1; i < segs!.length; i++) verts.push(mesh.addVertex(segStart(segs![i]).clone()));
        verts.push(vm);
        const fwd: HalfEdge[] = [], bwd: HalfEdge[] = [];
        segs!.forEach((sg, i) => {
            const e = sg.flip
                ? mesh.createHalfEdgePair(verts[i + 1], verts[i], sg.curve.curve)
                : mesh.createHalfEdgePair(verts[i], verts[i + 1], sg.curve.curve);
            fwd.push(sg.flip ? e.h2 : e.h1);
            bwd.unshift(sg.flip ? e.h1 : e.h2);
        });
        for (let i = 1; i < segs!.length; i++) verts[i].halfEdge = fwd[i];
        x = forwardClosesP1 ? fwd : bwd;
        y = forwardClosesP1 ? bwd : fwd;
        keepPart = [...p1, ...x];
        otherPart = [...p2, ...y];
        keepSurface = { kind: 'trimmed-rail', rails: cloneRailPair(h.rails!), sourceKind: h.sourceKind };
        otherSurface = { kind: 'trimmed-rail', rails: cloneRailPair(h.rails!), sourceKind: h.sourceKind };
    }
    const link = (a: HalfEdge, b: HalfEdge): void => { a.next = b; b.prev = a; };
    link(in2, x[0]); for (let i = 0; i + 1 < x.length; i++) link(x[i], x[i + 1]); link(x[x.length - 1], out1);
    link(in1, y[0]); for (let i = 0; i + 1 < y.length; i++) link(y[i], y[i + 1]); link(y[y.length - 1], out2);
    writeRingFromThreading([in1, in2, out1, out2, ...x, ...y]);
    const other: Face = newFace({ id: newEntityId(), outerLoop: otherPart[0], innerLoops: [], surface: otherSurface });
    for (const e of otherPart) e.face = other;
    for (const e of keepPart) e.face = face;
    face.outerLoop = keepPart[0];
    face.surface = keepSurface;
    mesh.faces.set(other.id, other); pieceCutFrom(other, face);
    // Holes go with the band that holds them.
    const holes = [...face.innerLoops];
    face.innerLoops = [];
    for (const hole of holes) {
        const p = hole.vertex.position;
        if (pointInFaceTrimmedTriState(mesh, p, other) === 'inside') {
            other.innerLoops.push(hole);
            let e: HalfEdge | null = hole;
            for (let k = 0; e && k <= mesh.loopWalkBound(); k++) { e.face = other; e = e.next; if (e === hole) break; }
        } else face.innerLoops.push(hole);
    }
    if (carries) rehostBandFeatures(mesh, face, other, features);
    for (const f of [face, other]) invalidateFaceSimpleCache(mesh, f);
    mesh.reindexFace(face);
    mesh.indexFace(other);
    // Curve sense: a band's ring walks round as the rail it takes the place of on the kept piece; any other ring as read.
    if (ringOnKeep && s.kind === 'ruled') storeWalkLike(ringOnKeep, s.railB, selfLoopArcForward(s.railB));
    if (x.length === 1) storeSenseAsRead(x[0]);
    return { other, edges: x };
}

// ─── Moving a closed band's seam off the curves ──────────────────────

/** Samples per curve when reading where it runs on a closed band. */
const SEAM_PATH_SAMPLES = 128;
/** Candidate rulings when looking for the ones a cut all the way round folds back over. */
const SEAM_FOLD_CELLS = 1024;

/**
 * Where `curves` run on the closed band `h` (a `ruled` wall whose rails are
 * whole loops), as `u` paths for the seam relocation (`extraPaths`): every
 * run of a curve lying on the band, except a curve that goes all the way
 * round it once, which must cross the seam ruling and does so wherever the
 * seam is. Of such a curve only the rulings it crosses more than once (it
 * folds back over them) are given: the seam must not be on one of those.
 */
function curvePathsOnBand(mesh: HalfEdgeMesh, h: Host, curves: readonly ImprintCurve[], tol: number): number[][] {
    const onTol = Math.max(tol, TOLERANCES.railSurfaceIncidenceRel * h.scale) * 64;
    const eps = TOLERANCES.railSurfaceParam;
    const paths: number[][] = [];
    for (const ic of curves) {
        const at = pointOf(ic, mesh);
        if (!at) continue;
        const closed = ic.curve.type !== 'line' && ic.start.distanceTo(ic.end) <= tol;
        const n = SEAM_PATH_SAMPLES;
        const samples: Array<number | null> = [];
        let prev: { u: number; v: number } | undefined;
        for (let i = 0; i <= n; i++) {
            if (closed && i === n) break;
            const q = projectToRailPair(h.rails!, at(i / n), prev);
            const on = q.dist <= onTol && q.v >= -eps && q.v <= 1 + eps;
            samples.push(on ? q.u : null);
            prev = on ? { u: q.u, v: q.v } : undefined;
        }
        if (closed && samples.every((u) => u !== null)) {
            // Unwrapped round the loop: a whole turn is a cut all the way round.
            const us = samples as number[];
            const un: number[] = [us[0]];
            for (let i = 1; i <= us.length; i++) {
                let d = us[i % us.length] - us[i - 1];
                d -= Math.round(d);
                un.push(un[i - 1] + d);
            }
            const turns = Math.round(un[un.length - 1] - un[0]);
            if (Math.abs(turns) === 1) {
                // Count the crossings of each candidate ruling; one that is
                // crossed more than once is where it folds back.
                const count = new Uint16Array(SEAM_FOLD_CELLS);
                for (let i = 0; i + 1 < un.length; i++) {
                    const lo = Math.min(un[i], un[i + 1]) * SEAM_FOLD_CELLS - 0.5;
                    const hi = Math.max(un[i], un[i + 1]) * SEAM_FOLD_CELLS - 0.5;
                    // Cell k's ruling is at (k + 0.5) / cells: crossed when in [lo, hi).
                    for (let k = Math.ceil(lo); k < hi; k++) count[((k % SEAM_FOLD_CELLS) + SEAM_FOLD_CELLS) % SEAM_FOLD_CELLS]++;
                }
                for (let k = 0; k < SEAM_FOLD_CELLS; k++) {
                    if (count[k] > 1) paths.push([k / SEAM_FOLD_CELLS, (k + 1) / SEAM_FOLD_CELLS]);
                }
                continue;
            }
            paths.push([...us, us[0]]);
            continue;
        }
        // Each run of samples on the band is a path.
        let run: number[] = [];
        for (const u of samples) {
            if (u === null) { if (run.length > 0) paths.push(run); run = []; continue; }
            run.push(u);
        }
        if (run.length > 0) paths.push(run);
    }
    return paths;
}

/**
 * Before a monogon wall is cut (ADR-108 K7): move its seam pillar off the
 * curves (`relocateClosedBandSeam`), so no stretch of them crosses it and a
 * cut all the way round meets it once. Otherwise a stretch across the
 * pillar is cut there, and the region it bounds is divided along the
 * pillar into two faces of one surface. Returns how to put the pillar
 * back, or `null` when it was not moved (nothing crosses it, no ruling is
 * clear, or the wall is not a monogon band).
 */
function moveSeamOffCurves(
    mesh: HalfEdgeMesh, face: Face, curves: readonly ImprintCurve[], opts: ImprintOptions,
): { restore: () => void; loop: string } | null {
    if (opts.decal || face.surface.kind !== 'ruled') return null;
    const host = hostOf(mesh, face, opts);
    if (typeof host === 'string' || host.kind !== 'rails' || !host.closedBand) return null;
    const tol = opts.tol ?? Math.max(activeWeldTolerance(), TOLERANCES.railSurfaceIncidenceRel * host.scale);
    const paths = curvePathsOnBand(mesh, host, curves, tol);
    if (paths.length === 0) return null;
    const out = relocateClosedBandSeam(mesh, face, { extraPaths: paths });
    if (out.status !== 'relocated') return null;
    return { restore: out.restore, loop: loopKey(mesh, face) };
}

/** The face's loops, by half-edge id: unchanged means nothing was cut into it. */
function loopKey(mesh: HalfEdgeMesh, face: Face): string {
    return loopsOf(mesh, face).map((l) => l.edges.map((e) => e.id).join(',')).join('|');
}

// ─── Applying a plan ─────────────────────────────────────────────────

function applyPlan(
    mesh: HalfEdgeMesh, face: Face, host: Host, plan: FacePlan, tol: number, out: ImprintFaceResult,
    opts: ImprintOptions = {},
): void {
    if (plan.stretches.length === 0 && plan.islands.length === 0 && plan.bands.length === 0) return;
    const pieces: Face[] = [face];
    const own = new Set<Face>(pieces);
    const adopt = (f: Face): void => {
        if (!own.has(f)) { own.add(f); pieces.push(f); }
    };
    // ADR-026 4c-X — the decal rule: a patch's pieces are patches on its
    // wall; a wall whose outline no stretch reaches keeps its rails, and
    // what is cut off it inside is a patch on it.
    const reachesOutline = plan.bands.length > 0 || plan.stretches.some((st) => st.ends.some((e) => e === 'outer'));
    const patchWall: string | null = host.kind !== 'rails' ? null
        : host.patchOf ?? (opts.decal && hasRails(face.surface) && !reachesOutline ? face.id : null);
    const settle = (f: Face): void => {
        if (patchWall !== null) {
            if (f !== face || host.patchOf) f.surface = { kind: 'host-patch', hostFaceId: patchWall, offset: 0 };
        } else if (host.kind === 'rails') asTrimmedRail(f, host.rails!, host.sourceKind);
        else if (host.kind === 'grid') asTrimmedPatch(f, host.grid!);
        else settleFlat(mesh, f);
        adopt(f);
    };
    // 1. Round a closed band: each cut divides it into two bands (`ruled`,
    //    each between its own rails, before anything else makes it a
    //    `trimmed-rail` piece).
    for (const bc of plan.bands) {
        const piece = pieceHolding(mesh, pieces, bc.inside) ?? pieces[0];
        const r = splitBand(mesh, piece, host, bc, tol, own, opts.wholeBandRails);
        if (typeof r === 'string') { out.skipped.push(skip(r)); continue; }
        adopt(r.other);
        out.edges.push(...r.edges);
    }
    // A rail host whose loop changes is cut: its pieces carry the rail pair
    // by value. Wires that only lie in it (both ends inside) leave its loop
    // as it was.
    const changesLoop = plan.islands.length > 0 || plan.stretches.some((st) => st.ends.some((e) => e !== 'free'));
    if (host.kind === 'rails' && changesLoop && patchWall === null) {
        for (const f of pieces) if (f.surface.kind !== 'trimmed-rail' && hasRails(f.surface)) asTrimmedRail(f, host.rails!, host.sourceKind);
    }
    // A grid host likewise: its loop is no longer its domain's boundary.
    if (host.kind === 'grid' && changesLoop) {
        for (const f of pieces) if (isGridSurface(f.surface)) asTrimmedPatch(f, host.grid!);
    }
    // 2. Stretches right across the face, outline to outline.
    const across = plan.stretches.filter((st) => !st.petal && st.ends[0] === 'outer' && st.ends[1] === 'outer');
    for (const st of across) {
        const piece = pieceHolding(mesh, pieces, st.inside) ?? pieces[0];
        const vA = vertexOnBoundary(mesh, [piece], st.curve.start, tol, own, st.curve.tube);
        const vB = vertexOnBoundary(mesh, [piece], st.curve.end, tol, own, st.curve.tube);
        if (!vA || !vB || vA === vB || (st.curve.curve.type === 'line' && straightCopyAt(mesh, vA, vB, tol))) { out.skipped.push(skip('on-boundary')); continue; }
        const he = mesh.splitFaceAlongCurve(piece, vA, vB, arcOntoEnds(st.curve.curve, vA, vB, tol));
        for (const f of [he.face, he.twin?.face]) if (f) settle(f);
        if (!he.face) out.wires.push(he);
        out.edges.push(he);
    }
    // 3. Stretches that end on a hole's rim or inside the face. Each is an
    //    edge lying in the face: where, with the others, it closes a region
    //    the face is divided there (`splitFace` re-derives the face from
    //    its region, ADR-109); a run from the outline to a hole is a bridge
    //    (a wire); a run with a free end is a wire lying in the face; a
    //    ring of wires clear of the face's loops is an island.
    const made: Vertex[] = [];
    const fresh = new Set<Vertex>();
    const freeVertex = (p: Vector3): Vertex => {
        for (const v of made) if (v.position.distanceTo(p) <= tol) return v;
        let best: Vertex | null = null;
        let bestD = tol;
        for (const c of mesh.spatialIndex.query(p, tol)) {
            if (c.type !== 'vertex') continue;
            const v = mesh.vertices.get(c.id);
            if (!v) continue;
            const d = v.position.distanceTo(p);
            if (d <= bestD && wireOnlyVertex(mesh, v)) { best = v; bestD = d; }
        }
        // An end on a wire an earlier cut left in the face (its own end free): the wire split there (DeepCAD 0031-00316496).
        const onWire = best ? undefined : mesh.spatialIndex.query(p, tol).map((c) => (c.type === 'edge' ? mesh.halfEdges.get(c.id) : undefined)).find((h) => !!h && isDetachedWire(h) && onEdgeInterior(mesh, h, p, tol) && pieces.includes(faceHoldingWire(mesh, h)!));
        const v = best ?? (onWire ? splitEdgeForImprint(mesh, onWire, p) : mesh.addVertex(p.clone()));
        if (!best && !onWire) fresh.add(v);
        made.push(v);
        return v;
    };
    const endVertex = (kind: EndKind, p: Vector3, piece: Face): Vertex | null => {
        if (kind === 'free') return freeVertex(p);
        return vertexOnBoundary(mesh, [piece], p, tol, own) ?? vertexOnBoundary(mesh, pieces, p, tol, own);
    };
    const rest = plan.stretches.filter((st) => !across.includes(st));
    // Stretches touching the face's loops first, so a run of free stretches
    // that joins them meets them anchored.
    rest.sort((x, y) => Number(y.ends.some((e) => e !== 'free')) - Number(x.ends.some((e) => e !== 'free')));
    for (const st of rest) {
        const piece = pieceHolding(mesh, pieces, st.inside) ?? pieces[0];
        // A stretch with both ends free no longer than the tolerance is a point: skipped without making its vertex (ABC 00067941).
        if (!st.petal && st.ends[0] === 'free' && st.ends[1] === 'free' && st.curve.start.distanceTo(st.curve.end) <= tol) {
            out.skipped.push(skip('on-boundary'));
            continue;
        }
        // A straight stretch stopping inside the face along an edge that is
        // already there (a wall standing on the face, its foot ending
        // inside it) is that edge: it already lies on the face.
        const foot = host.kind === 'flat' && st.ends.includes('free') ? alongFreeEdge(mesh, face, st.curve, own, tol) : null;
        if (foot) {
            // Where it leaves the face, the face's outline crosses it: the two meet at one vertex there.
            const k = st.ends.indexOf('outer');
            const p = k === 0 ? st.curve.start : st.curve.end;
            // Only on an outline no other face has: a corner of a closed fan
            // takes no weld, and a vertex made for one would be a copy.
            const at = k < 0 || !freeOutlineAt(mesh, piece, p, tol) ? null : vertexOnBoundary(mesh, [piece], p, tol, own);
            const end = [originOf(foot), foot.vertex].find((v) => v.position.distanceTo(p) <= tol);
            if (at && end) weldOpenCorners(mesh, at, end);
            else if (at && onEdgeInterior(mesh, foot, at.position, tol)) weldCornerOntoEdge(mesh, at, foot);
            out.skipped.push(skip('on-boundary'));
            continue;
        }
        const vA = endVertex(st.ends[0], st.curve.start, piece);
        const vB = endVertex(st.ends[1], st.curve.end, piece);
        if (vA && vA === vB && st.petal) {
            // Two edges, through the loop's own half-way point (as an
            // island's ring is): a wire out to it, then the chord back.
            const at = pointOf(st.curve, mesh);
            const mid = at ? at(0.5) : null;
            const a = mid ? sliceImprintCurve(st.curve, 0, 0.5, st.curve.start, mid, mesh) : null;
            const b = mid ? sliceImprintCurve(st.curve, 0.5, 1, mid, st.curve.end, mesh) : null;
            if (!mid || !a || !b) { out.skipped.push(skip('curve-unsplittable')); continue; }
            const m = mesh.addVertex(mid.clone());
            const w = addDetachedWire(mesh, vA, m, arcOntoEnds(a.curve, vA, m));
            const he = mesh.splitFaceAlongCurve(piece, m, vA, arcOntoEnds(b.curve, m, vA));
            for (const f of [he.face, he.twin?.face]) if (f) settle(f);
            if (!he.face) out.wires.push(he, w);
            out.edges.push(w, he);
            continue;
        }
        if (!vA || !vB || vA === vB) { out.skipped.push(skip('on-boundary')); continue; }
        // An edge already joining the two ends is this stretch only when
        // the stretch runs along it: two arcs may join the same two points
        // (a circle across a window's jamb, two crossing circles: a lens).
        const joined = mesh.findHalfEdge(vA, vB);
        if (joined && onEdgeInterior(mesh, joined, st.inside, tol)) { out.skipped.push(skip('on-boundary')); continue; }
        if (joined && st.curve.curve.type === 'line' && joined.curve.type === 'line') { out.skipped.push(skip('on-boundary')); continue; }
        if (anchoredVertex(mesh, vA) || anchoredVertex(mesh, vB)) {
            const he = mesh.splitFaceAlongCurve(piece, vA, vB, arcOntoEnds(st.curve.curve, vA, vB, tol));
            for (const f of [he.face, he.twin?.face]) if (f) settle(f);
            if (!he.face) out.wires.push(he);
            out.edges.push(he);
            continue;
        }
        const he = addDetachedWire(mesh, vA, vB, arcOntoEnds(st.curve.curve, vA, vB, tol));
        out.edges.push(he);
        const ring = wireRingThrough(mesh, he);
        const island = ring ? closeWireRing(mesh, piece, host, ring, st.inside) : null;
        if (island) settle(island);
        else out.wires.push(he);
    }
    // 4. Closed curves inside the face, clear of its loops.
    for (const isl of plan.islands) {
        const piece = pieceHolding(mesh, pieces, isl.inside) ?? pieces[0];
        const c = isl.curve.curve;
        // A circle the one-edge build's stricter clearance turns down (its
        // rim within the weld of a loop the plan found it clear of: ABC
        // 0007-72586) takes the two halves below.
        const r = host.kind !== 'flat' ? null : c.type === 'arc' ? monogonOrNull(() => imprintMonogon(mesh, piece, isl.curve.start, c, { kind: 'planar' })) : c.type === 'ellipse' ? imprintEllipseMonogon(mesh, piece, isl.curve.start, c, tol) : null;
        if (r) { // a whole circle or ellipse: one edge, not two halves
            settle(r.disc);
            out.edges.push(r.discEdge);
            continue;
        }
        // (The imprint decides the kind again from the host: a developed
        // arc where it unrolls, a geodesic circle where not, ADR-108 D7.)
        if (c.type === 'surface-trim' && (c.uvCurve.type === 'developed-arc' || c.uvCurve.type === 'geodesic-circle')) {
            const r = imprintDevelopedCircle(mesh, piece, c.uvCurve.center, c.uvCurve.radius, {
                startAngle: c.uvCurve.startAngle,
            });
            adopt(r.disc);
            out.edges.push(r.discEdge);
            continue;
        }
        const at = pointOf(isl.curve, mesh)!;
        const mid = at(0.5);
        const a = sliceImprintCurve(isl.curve, 0, 0.5, isl.curve.start, mid, mesh);
        const b = sliceImprintCurve(isl.curve, 0.5, 1, mid, isl.curve.end, mesh);
        if (!a || !b) { out.skipped.push(skip('curve-unsplittable')); continue; }
        const [island, e1, e2] = attachRing(mesh, piece, host, [a, b], isl.inside);
        settle(island);
        out.edges.push(e1, e2);
    }
    // A vertex made for a stretch that was then skipped has no edge.
    const orphans = [...fresh].filter((v) => !v.halfEdge && mesh.vertices.get(v.id) === v);
    if (orphans.length > 0) mesh.deleteEntities(new Set(orphans.map((v) => v.id)));
    // The wires reported are those still wires (a later stretch may have
    // made one a boundary edge).
    out.wires = out.wires.filter((w) => mesh.halfEdges.has(w.id) && !w.face && !w.twin?.face);
    out.pieces = pieces.filter((f) => mesh.faces.get(f.id) === f);
}

/** Skip reasons, most specific (most worth telling the user) first. */
const REASON_ORDER: readonly ImprintSkipReason[] = [
    'face-not-in-mesh', 'band-hosts-features', 'wraps-band', 'face-kind-unsupported', 'rails-not-carried',
    'curve-unsplittable', 'edge-unreadable', 'runs-beside-edge', 'on-boundary', 'off-face', 'outside-face',
];

const skip = (reason: ImprintSkipReason): ImprintSkip => ({ reason, message: IMPRINT_SKIP_MESSAGES[reason] });

/**
 * Imprint `curves` on `faces` (see the module header). Faces a curve does
 * not lie on, or does not cut, are reported in their `skipped` list;
 * nothing is thrown for them. Every face is planned before any is changed.
 * @internal
 */
export function imprint(
    mesh: HalfEdgeMesh, curves: readonly ImprintCurve[], faces: readonly Face[], opts: ImprintOptions = {},
): ImprintResult {
    const plans: Array<{ face: Face; host: Host; plan: FacePlan; out: ImprintFaceResult; tol: number }> = [];
    const results: ImprintFaceResult[] = [];
    // A closed band's seam pillar is moved off the curves first (the same
    // surface, re-parametrized), so every face is planned on the mesh it
    // will be cut in.
    // ADR-108 K7 (1): a feature on a band the curves run across is cut first (BandFeatureCut).
    const featuresCut = opts.decal ? [] : [...(opts.featuresCut ?? []), ...cutBandFeatures(mesh, curves, faces, imprint, sliceImprintCurve)];
    const moved = new Map<Face, { restore: () => void; loop: string }>();
    for (const face of faces) { const m = moveSeamOffCurves(mesh, face, curves, opts); if (m) moved.set(face, m); }
    for (const face of faces) {
        const out: ImprintFaceResult = { faceId: face.id, pieces: [face], edges: [], wires: [], skipped: [] };
        results.push(out);
        const host = hostOf(mesh, face, opts);
        if (typeof host === 'string') { out.skipped.push(skip(host)); continue; }
        const tol = opts.tol ?? Math.max(activeWeldTolerance(), TOLERANCES.railSurfaceIncidenceRel * host.scale);
        const plan: FacePlan = { stretches: [], islands: [], bands: [], skipped: [] };
        // Nothing is changed until every face is planned: the face's containment is read once for its plan.
        let prepared: ((p: Vector3) => 'inside' | 'outside' | 'indeterminate') | null = null;
        const inFace = (p: Vector3): 'inside' | 'outside' | 'indeterminate' => (prepared ??= preparedContainment(mesh, face))(p);
        for (const ic of curves) if (conicSpan(ic.curve) > tol) planCurve(mesh, face, host, ic, tol, plan, inFace);
        out.skipped.push(...plan.skipped.map(skip));
        // ADR-108 K7 (1): a cut through a decal or window on the wall cuts it too, or neither.
        if (plan.stretches.some((x) => x.ends.includes('hole')) && featuresLeftOut(bandFeatures(mesh, face), [...faces, ...featuresCut], opts.decal)) { out.skipped.push(skip('band-hosts-features')); continue; }
        plans.push({ face, host, plan, out, tol });
    }
    for (const p of plans) { applyPlan(mesh, p.face, p.host, p.plan, p.tol, p.out, opts); rehostOntoPieces(mesh, p.face, p.out.pieces); }
    // A wall whose pillar was moved and then not cut gets it back, so a
    // refusal leaves it as it was.
    for (const [face, m] of moved) {
        const r = results.find((x) => x.faceId === face.id);
        if (r && r.edges.length === 0 && mesh.faces.get(face.id) === face && loopKey(mesh, face) === m.loop) m.restore();
    }
    return { faces: results, edges: results.flatMap((r) => r.edges) };
}

// ─── Pierces (K2) ────────────────────────────────────────────────────

/**
 * Imprint points where wires pierce faces: each wire edge is split at its
 * point (K2's pierce), which becomes a vertex of the wire lying on the
 * face. A point within `tol` of the edge's ends is that end. Returns the
 * vertices, in order.
 * @internal
 */
function imprintPierces(
    mesh: HalfEdgeMesh, pierces: ReadonlyArray<{ edge: HalfEdge; point: Vector3 }>, tol = activeWeldTolerance(),
): Vertex[] {
    const out: Vertex[] = [];
    const made = new Set<Vertex>();
    for (const { edge, point } of pierces) {
        if (!mesh.halfEdges.has(edge.id) || !edge.twin) continue;
        // The edge may already have been split by an earlier pierce: the
        // piece of it that holds the point (`SplitPiece.ts`).
        const h = edgePieceHolding(mesh, edge, point, made);
        let done: Vertex | null = null;
        if (h.vertex.position.distanceTo(point) <= tol) done = h.vertex;
        else if (originOf(h).position.distanceTo(point) <= tol) done = originOf(h);
        else if (onEdgeInterior(mesh, h, point, tol)) {
            done = mesh.splitEdge(h, splitPointOnEdgeCurve(h, originOf(h).position, h.vertex.position, point));
            tolerateSplitOffPatch(h, done);
            made.add(done);
        }
        if (done) out.push(done);
    }
    return out;
}

/**
 * Where a wire edge pierces `faces` (K2, `intersectCurveFace`), imprinted:
 * every crossing inside a trimmed face, not tangent and not at the wire's
 * ends, becomes a vertex of the wire on that face. Returns the vertices.
 * @internal
 */
export function imprintWirePierces(mesh: HalfEdgeMesh, edge: HalfEdge, faces: readonly Face[]): Vertex[] {
    const input = curveInputOfHalfEdge(edge);
    if (!input || edge.face || edge.twin?.face) return [];
    const tol = activeWeldTolerance();
    const pierces: Array<{ edge: HalfEdge; point: Vector3 }> = [];
    for (const face of faces) {
        const r = intersectCurveFace(input, face, { faces: mesh.faces });
        if (r.kind !== 'intersection') continue;
        for (const p of r.points) {
            if (!p.inside || p.tangent) continue;
            pierces.push({ edge, point: p.point });
        }
    }
    return imprintPierces(mesh, pierces, tol);
}

// ─── Curves where two faces meet (K3 → K7) ───────────────────────────

export { surfaceIntersectionAlong };

/**
 * A surface of a `patch-intersection` edge as an evaluator (as the edge's
 * own evaluator reads it).
 */
function patchSurfaceEval(s: PatchIntersectionSurface): SurfaceEval {
    return 'grid' in s ? gridSurfaceEval(s.grid) : railPairSurface(s.rails, false);
}

/**
 * ADR-108 K4 / E7 — the `patch-intersection` chart of a curve lying on two
 * surfaces, one of them (or both) a grid surface, built from the curve's
 * points as {@link surfaceIntersectionAlong} builds a rail pair's: each
 * node is the point's parameters on both surfaces (each read on from the
 * node before it), and every span is checked against the curve at three
 * points by the edge's own evaluator (Newton on both surfaces in the plane
 * square to the span's chord), and halved until it agrees. A closed
 * band's `u` is read on continuously across its seam (past 1, or below 0:
 * its rails are whole loops, so they evaluate there), as the face × face
 * march reports it. A step whose parameter jumps is halved (#336: a ball's
 * `u` sweeps fast by its pole). `null` when the evaluator has not
 * loaded, the curve leaves a surface, a span will not agree, or a halved
 * step of a surface that is not a closed band still jumps its domain.
 * @internal
 */
export function patchIntersectionAlong(
    point: (s: number) => Vector3, s0: PatchIntersectionSurface, s1: PatchIntersectionSurface,
): PatchIntersectionCurve | null {
    const impl = patchIntersectionImplOrNull();
    if (!impl) return null;
    const A = patchSurfaceEval(s0), B = patchSurfaceEval(s1);
    const scale = Math.max(A.scale, B.scale);
    const check = 64 * TOLERANCES.railSurfaceIncidenceRel * scale;
    const follow = TOLERANCES.imprintEndSnapRel * scale;
    const surfaces: [PatchIntersectionSurface, PatchIntersectionSurface] = [s0, s1];
    type Node = [number, number, number, number]; type Sample = { s: number; p: Vector3; x: Node };
    const band = (x: PatchIntersectionSurface): boolean => 'rails' in x && railsAreClosed(x.rails);
    const bandA = band(s0), bandB = band(s1);
    // `u` read on from `prev`: a closed band's by whole turns; any other
    // surface's must not jump.
    const onFrom = (S: SurfaceEval, closed: boolean, u: number, prev: number | null): number | null => {
        if (prev === null) return u;
        if (closed) return u + Math.round(prev - u);
        return Math.abs(u - prev) > 0.5 * (S.u1 - S.u0) ? null : u;
    };
    const wrap = (u: number, closed: boolean): number => (closed ? u - Math.floor(u) : u);
    const sampleAt = (s: number, near: Sample | null): Sample | null => {
        const p = point(s);
        const a = projectToSurface(A, p, near ? { u: wrap(near.x[0], bandA), v: near.x[1] } : undefined);
        const b = projectToSurface(B, p, near ? { u: wrap(near.x[2], bandB), v: near.x[3] } : undefined);
        if (!(a.dist <= check) || !(b.dist <= check)) return null;
        const ua = onFrom(A, bandA, a.u, near?.x[0] ?? null);
        const ub = onFrom(B, bandB, b.u, near?.x[2] ?? null);
        if (ua === null || ub === null) return null;
        return { s, p, x: [ua, a.v, ub, b.v] };
    };
    const spanAgrees = (from: Sample, to: Sample): boolean => {
        const span: PatchIntersectionCurve = { type: 'patch-intersection', surfaces, nodes: [from.x, to.x], points: [from.p, to.p] };
        // The solved point must be on the curve, on this stretch of it.
        const qs = impl.pointsAt(span, [0.25, 0.5, 0.75]);
        if (qs.length === 0) return true;
        const samples = stretchSamples(point, from.s, to.s);
        return qs.every((q) => onStretch(point, from.s, to.s, samples, q, follow));
    };
    const nodes: Node[] = [], points: Vector3[] = [];
    const addSpan = (from: Sample, to: Sample, depth: number): boolean => {
        if (spanAgrees(from, to)) {
            nodes.push(to.x);
            points.push(to.p.clone());
            return true;
        }
        if (depth >= CHART_REFINE_DEPTH) return false;
        const mid = sampleAt(0.5 * (from.s + to.s), from);
        return !!mid && addSpan(from, mid, depth + 1) && addSpan(mid, to, depth + 1);
    };
    const advance = (from: Sample, s: number, depth: number): Sample | null => {
        const next = sampleAt(s, from);
        if (next) return addSpan(from, next, 0) ? next : null;
        const mid = depth < CHART_REFINE_DEPTH ? advance(from, 0.5 * (from.s + s), depth + 1) : null;
        return mid && advance(mid, s, depth + 1);
    };
    let prev: Sample | null = sampleAt(0, null);
    if (!prev) return null;
    nodes.push(prev.x);
    points.push(prev.p.clone());
    for (let i = 1; i <= CHART_SAMPLES && prev; i++) prev = advance(prev, i / CHART_SAMPLES, 0);
    return prev ? { type: 'patch-intersection', surfaces, nodes, points } : null;
}

/**
 * A face's surface as a rail pair: its own, or a flat stand-in for its
 * plane whose rulings cross the partner's (the ruling through the middle
 * of the partner, turned a quarter in the plane), so the two families
 * always meet.
 */
function surfaceAsRails(model: FaceModel, pts: readonly Vector3[], partner: RailPairValue | null): RailPairValue | null {
    if (model.plane) {
        let across: Vector3 | null = null;
        if (partner) {
            const ruling = railPairPoint(partner, 0.5, 1).sub(railPairPoint(partner, 0.5, 0));
            across = new Vector3().crossVectors(model.plane.n, ruling);
        }
        return flatRailPair(model.plane.n, pts, across);
    }
    return model.railValue ? cloneRailPair(model.railValue) : null;
}

/**
 * A curve where two faces meet, as a curve to imprint, in its exact form:
 * a segment or a straight ruling is a line; a circle is an arc; anything
 * else is a `surface-intersection` on the two faces' surfaces (a flat face
 * standing as flat rails over its plane), or a `patch-intersection` where
 * either face lies on a grid surface (ADR-108 K4; E7). `null` when a face
 * has no rail pair, plane or grid surface, or the chart will not agree
 * with the curve.
 * @internal
 */
export function imprintCurveOfFaceCurve(fc: FaceFaceCurve, a: Face, b: Face, faces: ReadonlyMap<string, Face>): ImprintCurve | null {
    const form = fc.form;
    const line = straightSegment(fc) ?? sharedRulingSegment(fc, a, b);
    if (line) return line;
    if (form.kind === 'plane-section' && form.record.kind === 'circle') {
        const r = form.record;
        const normal = new Vector3().crossVectors(r.axisU, r.axisV).normalize();
        const refAxis = r.axisU.clone().normalize();
        const th0 = r.startAngle + form.s0 * r.sweepAngle;
        const arc: ArcCurve = {
            type: 'arc', center: r.center.clone(), radius: r.radius, normal, refAxis,
            startAngle: th0, sweepAngle: (form.s1 - form.s0) * r.sweepAngle,
        };
        return withReseat({ curve: arc, start: pointOnArc(arc, 0), end: pointOnArc(arc, 1) });
    }
    if (form.kind === 'plane-section' && form.record.kind === 'ellipse') {
        // ADR-106 Q4 (decision 2026-10-05): where a plane's cut of the
        // face is an ellipse, the edge is one (ADR-107), not a chart.
        const r = form.record;
        const ellipse: EllipseCurve = principalIfSkewed({
            type: 'ellipse', center: r.center.clone(), axisU: r.axisU.clone(), axisV: r.axisV.clone(),
            startAngle: r.startAngle + form.s0 * r.sweepAngle, sweepAngle: (form.s1 - form.s0) * r.sweepAngle,
        });
        return withReseat({ curve: ellipse, start: pointOnEllipse(ellipse, 0), end: pointOnEllipse(ellipse, 1) });
    }
    const mA = cachedFaceModel(a, { faces }, faceModel);
    const mB = cachedFaceModel(b, { faces }, faceModel);
    if (typeof mA === 'string' || typeof mB === 'string') return null;
    const gA = gridOfFace(a), gB = gridOfFace(b);
    if (!gA && !mA.plane && !mA.railValue) return null;
    if (!gB && !mB.plane && !mB.railValue) return null;
    const pts = Array.from({ length: 17 }, (_, i) => fc.point(i / 16));
    const railsB0 = mB.plane || gB ? null : cloneRailPair(mB.railValue!);
    const railsA0 = mA.plane || gA ? null : cloneRailPair(mA.railValue!);
    const sA = gA ? null : surfaceAsRails(mA, pts, railsB0);
    const sB = gB ? null : surfaceAsRails(mB, pts, railsA0 ?? sA);
    if ((!gA && !sA) || (!gB && !sB)) return null;
    // ADR-108 K4 / E7 — a grid surface on either side: the curve is a
    // `patch-intersection` edge carrying both surfaces by value.
    const patchSide = (g: GridSurfaceValue | null, r: RailPairValue | null): PatchIntersectionSurface =>
        g ? { grid: cloneGridSurface(g) as Extract<PatchIntersectionSurface, { grid: unknown }>['grid'] } : { rails: r! };
    const along = (at: (s: number) => Vector3): EdgeCurve | null => (gA || gB
        ? patchIntersectionAlong(at, patchSide(gA, sA), patchSide(gB, sB))
        : surfaceIntersectionAlong(at, sA!, sB!));
    const build = (shift: number): ImprintCurve | null => {
        const at = (s: number): Vector3 => fc.point(fc.closed ? ((s + shift) % 1 + 1) % 1 : s);
        const curve = along(at);
        if (!curve) return null;
        return { curve, start: at(0), end: at(1) };
    };
    const first = build(0);
    if (!first) return null;
    if (!fc.closed) return first;
    // A loop: its parameter along the chart is the chart's own (uniform per
    // span), not `s`; restart it by the point the imprint names.
    return {
        ...first,
        reseat: (t) => {
            const c = first.curve;
            const q = c.type === 'patch-intersection'
                ? patchIntersectionImplOrNull()?.pointsAt(c, [t])[0]
                : surfaceIntersectionImplOrNull()?.pointsAt(c as SurfaceIntersectionCurve, [t])[0];
            if (!q) return null;
            let best = 0, bestD = Infinity;
            const M = 256;
            for (let i = 0; i < M; i++) {
                const d = fc.point(i / M).distanceTo(q);
                if (d < bestD) { bestD = d; best = i / M; }
            }
            let lo = best - 1 / M, hi = best + 1 / M;
            const phi = (Math.sqrt(5) - 1) / 2;
            const wrap = (s: number): number => ((s % 1) + 1) % 1;
            for (let k = 0; k < 60; k++) {
                const x = hi - phi * (hi - lo), y = lo + phi * (hi - lo);
                if (fc.point(wrap(x)).distanceTo(q) <= fc.point(wrap(y)).distanceTo(q)) hi = y; else lo = x;
            }
            return build(wrap(0.5 * (lo + hi)));
        },
    };
}

// ─── Intersect two faces (the Imprint Intersections verb's kernel) ─────────

/**
 * What {@link intersectAndImprint} did.
 * @internal
 */
export interface IntersectAndImprintResult {
    /**
     * The faces it changed: cut into `pieces`, or given `wires` lying in
     * them (a curve that stops inside a face, ADR-109), or both. `edges`
     * holds every new edge, the wires included.
     */
    cut: Array<{ faceId: string; pieces: Face[]; edges: HalfEdge[]; wires: HalfEdge[] }>;
    notCut: Array<{ faceId: string; reason: IntersectAndImprintRefusal; message: string }>;
}

/**
 * Why two faces could not be intersected at all.
 * @internal
 */
export type IntersectAndImprintRefusal =
    | 'not-loaded' | 'face-not-in-mesh' | 'surface-unresolved' | 'no-intersection' | 'faces-overlap'
    | 'surface-kind-unsupported' | ImprintSkipReason;

/** @internal */
const INTERSECT_REFUSAL_MESSAGES: Readonly<Record<Exclude<IntersectAndImprintRefusal, ImprintSkipReason>, string>> = {
    'not-loaded': 'The exact geometry is still loading. Try again in a moment.',
    'surface-unresolved': 'One of the faces cannot be read: a decal or window pane whose wall is gone, or a face whose edges do not close. Redraw it, or include its wall.',
    'no-intersection': 'The two faces do not cross.',
    'faces-overlap': 'The two faces lie on each other and their outlines already match (or one of them is a decal or a window pane), so there is nothing to divide.',
    'surface-kind-unsupported': 'The curve where these faces meet could not be followed exactly on both surfaces, so it cannot be kept as an edge. Cut them by a flat or ruled face instead.',
};

/**
 * A typed refusal with a sentence a user can act on.
 * @internal
 */
export class IntersectAndImprintRejection extends Error {
    readonly reason: IntersectAndImprintRefusal;
    constructor(reason: IntersectAndImprintRefusal, message?: string) {
        super(message ?? (reason in INTERSECT_REFUSAL_MESSAGES
            ? INTERSECT_REFUSAL_MESSAGES[reason as keyof typeof INTERSECT_REFUSAL_MESSAGES]
            : IMPRINT_SKIP_MESSAGES[reason as ImprintSkipReason]));
        this.name = 'IntersectAndImprintRejection';
        this.reason = reason;
    }
}

/** Samples per curve for {@link clipToFaces}. */
const CLIP_SAMPLES = 32;

/**
 * The parameters {@link clipToFacesOf} tests `ic` at: the uniform grid, and
 * the midpoint between each two neighboring places it meets a loop of one
 * of `on` (`cutsOf`). A closed curve is not clipped: the grid alone.
 */
function clipParams(ic: ImprintCurve, on: ReadonlyArray<{ mesh: HalfEdgeMesh; face: Face }>, tol: number): number[] {
    const grid = Array.from({ length: CLIP_SAMPLES + 1 }, (_, i) => i / CLIP_SAMPLES);
    if (ic.curve.type !== 'line' && ic.start.distanceTo(ic.end) <= tol) return grid;
    const ts: number[] = [];
    for (const o of on) {
        const found = cutsOf(o.mesh, o.face, ic, tol);
        if (typeof found !== 'string') for (const c of found.cuts) if (c.t > 0 && c.t < 1) ts.push(c.t);
    }
    if (ts.length < 2) return grid;
    ts.sort((x, y) => x - y);
    const extra: number[] = [];
    for (let k = 1; k < ts.length; k++) if (ts[k] > ts[k - 1]) extra.push(0.5 * (ts[k - 1] + ts[k]));
    return [...grid, ...extra].sort((x, y) => x - y);
}

/**
 * The stretches of `ic` lying on (inside or on the boundary of) every one
 * of `faces`. The curve where two faces meet lies on both by construction;
 * where one face only touches the other along an edge of its own, the
 * solver's trim of that contact can run past the edge, and the stretch
 * past it lies on one face only. A curve on both all along (the usual
 * case) comes back as it is; a closed curve is not clipped.
 */
function clipToFaces(mesh: HalfEdgeMesh, ic: ImprintCurve, faces: readonly Face[]): ImprintCurve[] {
    return clipToFacesOf(mesh, ic, faces.map((face) => ({ mesh, face })));
}

/**
 * {@link clipToFaces} across meshes (ADR-118's imprint of two solids):
 * the stretches of `ic` lying on every one of `on`, each face read in its
 * own mesh. `mesh` evaluates the curve.
 * @internal
 */
export function clipToFacesOf(
    mesh: HalfEdgeMesh, ic: ImprintCurve, on: ReadonlyArray<{ mesh: HalfEdgeMesh; face: Face }>,
    opts: { sharpEnds?: boolean; inFace?: ReadonlyArray<(p: Vector3) => 'inside' | 'outside' | 'indeterminate'> } = {},
): ImprintCurve[] {
    const at = pointOf(ic, mesh);
    if (!at) return [ic];
    const scaleOf = (): number => {
        let lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
        for (let i = 0; i <= 8; i++) { const p = at(i / 8); lo = lo.min(p); hi = hi.max(p); }
        return hi.distanceTo(lo);
    };
    const tol = Math.max(activeWeldTolerance(), TOLERANCES.railSurfaceIncidenceRel * scaleOf());
    // Each face read once for all the points below (it does not change during the clip).
    const tests = on.map((o, i) => ({ inFace: opts.inFace?.[i] ?? preparedContainment(o.mesh, o.face), onLoop: preparedOnLoops(o.mesh, o.face, tol) }));
    const onAll = (t: number): boolean => {
        const p = at(t);
        return tests.every((o) => o.inFace(p) !== 'outside' || o.onLoop(p));
    };
    // The curve's parameters tested: a uniform grid, and between each two
    // places it meets a face's loops, where those are found. A stretch off
    // a face shorter than the grid's step (a notch of the face the curve
    // crosses, ABC 00061495: 1/42 of a section across a fillet's trimmed
    // patch) lies between two crossings, and is tested there.
    const params = clipParams(ic, on, tol);
    const last = params.length - 1;
    // Each grid point's containment read once, for both tests below (a
    // carve's cutter walls on a side patch, ABC 00060821: the sharp test
    // read every point's containment again).
    const sides = params.map((t) => { const p = at(t); return tests.map((o) => o.inFace(p)); });
    const flags = params.map((t, i) => {
        if (sides[i].every((r) => r !== 'outside')) return true;
        const p = at(t);
        return tests.every((o, k) => sides[i][k] !== 'outside' || o.onLoop(p));
    });
    // With `sharpEnds`, a stretch ends where the curve crosses the face's
    // boundary: the loose test reads a point within the band of a loop as
    // on, so it stops up to a band's width outside. The crossing is sought
    // from the first sample of the run strictly inside (from the run's
    // end, the last). A run with none lies along the face's boundary, on
    // an edge it already has (or part of one): nothing to cut, so it is
    // dropped.
    const sharp = (t: number): boolean => {
        const p = at(t);
        return tests.every((o) => o.inFace(p) === 'inside');
    };
    const sharpAt = opts.sharpEnds ? flags.map((f, i) => f && sides[i].every((r) => r === 'inside')) : flags;
    if (opts.sharpEnds && !sharpAt.some(Boolean)) return [];
    if (flags.every(Boolean)) return [ic];
    if (ic.curve.type !== 'line' && ic.start.distanceTo(ic.end) <= tol) return [ic];
    // The parameter where `test` changes between two samples.
    const edgeAt = (t0: number, t1: number, test = onAll): number => {
        let lo = t0, hi = t1;
        const inLo = test(lo);
        for (let k = 0; k < 48; k++) {
            const m = 0.5 * (lo + hi);
            if (test(m) === inLo) lo = m; else hi = m;
        }
        return inLo ? lo : hi;
    };
    // The crossing found, put on the exact one (K1 against the face's
    // edges) when one is within a sample of it.
    const exact = opts.sharpEnds && on.length === 1 ? cutsOf(on[0].mesh, on[0].face, ic, tol) : null;
    const onCut = (t: number): number => {
        if (!exact || typeof exact === 'string') return t;
        let best = t, gap = 1 / CLIP_SAMPLES;
        for (const c of exact.cuts) if (Math.abs(c.t - t) < gap) { gap = Math.abs(c.t - t); best = c.t; }
        return best;
    };
    const startOf = (i: number, j: number): number | null => {
        if (!opts.sharpEnds) return i === 0 ? 0 : edgeAt(params[i - 1], params[i]);
        for (let k = i; k <= j; k++) {
            if (sharpAt[k]) return k === 0 ? 0 : onCut(edgeAt(params[k - 1], params[k], sharp));
        }
        return null;
    };
    const endOf = (i: number, j: number): number => {
        if (!opts.sharpEnds) return j === last ? 1 : edgeAt(params[j + 1], params[j]);
        for (let k = j; k >= i; k--) {
            if (sharpAt[k]) return k === last ? 1 : onCut(edgeAt(params[k + 1], params[k], sharp));
        }
        return 1;
    };
    const out: ImprintCurve[] = [];
    let i = 0;
    while (i <= last) {
        if (!flags[i]) { i++; continue; }
        let j = i;
        while (j + 1 <= last && flags[j + 1]) j++;
        const t0 = startOf(i, j);
        const t1 = endOf(i, j);
        if (t0 !== null && t1 > t0) {
            const piece = sliceImprintCurve(ic, t0, t1, at(t0), at(t1), mesh);
            if (piece && piece.start.distanceTo(piece.end) > tol) out.push(piece);
        }
        i = j + 1;
    }
    return out;
}

/**
 * A face's loops as curves to imprint, each edge its own curve (a copy, so
 * the new edges never share a curve object with the face's). `null` when a
 * loop holds a surface trim (a decal's or window's rim), which lies on its
 * host and nowhere else.
 * @internal
 */
export function loopCurves(mesh: HalfEdgeMesh, face: Face): ImprintCurve[] | null {
    const out: ImprintCurve[] = [];
    for (const loop of loopsOf(mesh, face)) {
        for (const h of loop.edges) {
            if (h.curve.type === 'surface-trim') return null;
            const curve = h.curve.type === 'line' ? LINE_CURVE : edgeCurveFromJSON(edgeCurveToJSON(h.curve));
            const start = originOf(h).position.clone();
            const end = h.vertex.position.clone();
            // An edge's curve is shared by its two halves and runs one way:
            // `h` may walk it from `t = 1` to `t = 0`. The imprint reads
            // `start` as the curve's `t = 0` (a stretch is sliced by
            // parameter), so the ends follow the curve, not the loop (tool
            // fuzzer: a stretch of a loop's arc laid between the wrong ends).
            const at = pointOf({ curve, start, end }, mesh)?.(0);
            const forward = !at || at.distanceToSquared(start) <= at.distanceToSquared(end);
            const tube = edgeTolerance(h) || undefined;
            out.push(forward ? { curve, start, end, tube } : { curve, start: end, end: start, tube });
        }
    }
    return out;
}

/**
 * Two faces lying on one surface over an area (ADR-108 D3: an overlap is
 * an answer). Each face's outline (and holes) is imprinted on the other,
 * so the region they share is a face of its own in each: the two faces
 * stay two sheets (as two crossing faces are each given their own copy of
 * the curve they share; the commit imprint then joins two copies that
 * divide both faces, decision 2026-10-20), and where they overlap,
 * each has a piece with the
 * other's outline. Where one lies wholly inside the other, its outline is
 * an island in the other.
 */
function imprintOverlap(mesh: HalfEdgeMesh, a: Face, b: Face): IntersectAndImprintResult {
    const curvesA = loopCurves(mesh, a);
    const curvesB = loopCurves(mesh, b);
    if (!curvesA || !curvesB) throw new IntersectAndImprintRejection('faces-overlap');
    // Both outlines are read before either face changes.
    const intoB = imprint(mesh, curvesA, [b]).faces[0];
    const intoA = imprint(mesh, curvesB, [a]).faces[0];
    const result: IntersectAndImprintResult = { cut: [], notCut: [] };
    for (const f of [intoA, intoB]) {
        if (f.edges.length > 0) result.cut.push({ faceId: f.faceId, pieces: f.pieces, edges: f.edges, wires: f.wires });
    }
    if (result.cut.length === 0) throw new IntersectAndImprintRejection('faces-overlap');
    return result;
}

/**
 * Cut two faces of one mesh against each other along every curve where
 * they meet (K3 then K7). Each face is cut where a curve crosses it; the
 * curve keeps its exact form on both. Throws a typed
 * {@link IntersectAndImprintRejection}, with nothing changed, when neither
 * face is cut. The face × face solver must have loaded
 * (`loadFaceIntersectionSolver`), and the curve evaluators
 * (`loadDevelopedArcEvaluator`, `loadCurveIntersectionSolver`).
 * @internal
 */
export function intersectAndImprint(mesh: HalfEdgeMesh, a: Face, b: Face): IntersectAndImprintResult {
    if (a === b) throw new IntersectAndImprintRejection('no-intersection');
    for (const f of [a, b]) if (mesh.faces.get(f.id) !== f) throw new IntersectAndImprintRejection('face-not-in-mesh');
    const r = faceSurfaceCurves(a, b, { faces: mesh.faces });
    if (r.kind === 'not-loaded') throw new IntersectAndImprintRejection('not-loaded');
    if (r.kind === 'refused') throw new IntersectAndImprintRejection('surface-unresolved', r.message);
    if (r.curves.length === 0) {
        if (r.overlap) return imprintOverlap(mesh, a, b);
        throw new IntersectAndImprintRejection('no-intersection');
    }
    // Every curve's exact form is fixed before either face changes.
    const whole = r.curves.map((fc) => imprintCurveOfFaceCurve(fc, a, b, mesh.faces)).filter((ic): ic is ImprintCurve => ic !== null);
    // A decal or window on a band the curves run across is cut first, along the whole curve (clipped, it skips the hole).
    const featuresCut = cutBandFeatures(mesh, whole, [a, b], imprint, sliceImprintCurve);
    const curves = whole.flatMap((ic) => clipToFaces(mesh, ic, [a, b]));
    if (curves.length === 0) throw new IntersectAndImprintRejection('surface-kind-unsupported');
    const done = imprint(mesh, curves, [a, b], { featuresCut });
    const result: IntersectAndImprintResult = { cut: [], notCut: [] };
    for (const f of done.faces) {
        if (f.edges.length > 0) result.cut.push({ faceId: f.faceId, pieces: f.pieces, edges: f.edges, wires: f.wires });
        else {
            const why = f.skipped.find((s) => s.reason !== 'outside-face' && s.reason !== 'on-boundary')
                ?? f.skipped[0] ?? skip('outside-face');
            result.notCut.push({ faceId: f.faceId, reason: why.reason, message: why.message });
        }
    }
    if (result.cut.length === 0) {
        // The most specific reason first: one the user can act on before
        // "it stops inside this face".
        const rank = (r: IntersectAndImprintRefusal): number => {
            const i = REASON_ORDER.indexOf(r as ImprintSkipReason);
            return i < 0 ? -1 : i;
        };
        const first = [...result.notCut].sort((x, y) => rank(x.reason) - rank(y.reason))[0];
        throw new IntersectAndImprintRejection(first.reason, first.message);
    }
    return result;
}
