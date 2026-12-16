/**
 * FlatPattern — the flat pattern of the selected faces: each face laid
 * flat or unrolled, adjacent faces kept hinged along their shared edges
 * (a net), and the resulting islands laid out on one sheet.
 *
 * **One face**, in order of preference:
 *
 *  1. **Planar.** A face whose whole boundary lies in one plane is its
 *     own flat pattern: rotate that plane onto the page. Exact, and it
 *     keeps curved edges and holes. Tried first for every face — under
 *     ADR-003 every quad carries a `ruled` descriptor, so a flat
 *     trapezoid must not reach a curved unfolder.
 *  2. **Developed** (`FaceDevelopment`). Any developable rail-pair face,
 *     or a decal / window pane on one: every boundary loop mapped through
 *     the kernel's isometric development `D(u, v)` — closed form on right
 *     cylinders and cones, the quadrature table (`TorsalDevelopment`) on
 *     oblique and Bézier-rail cylinders, oblique cones and Lang–Röschel
 *     patches. Exact, holes and trims included.
 *  3. **Split to tolerance** (`StripSplit`, ADR-098's rigid route). A
 *     rail-pair face that cannot be developed — a twisted quad, a ruled
 *     surface between tilted circles — or whose torsal table cannot be
 *     built: cut into strips between rulings, each flat within the
 *     tolerance, folded along the rulings, and flagged `exact: false`
 *     with its measured strain. It reads the rails only, so a face with holes is
 *     refused rather than drawn without them.
 *  4. **Tangent developable**: its own analytic unroll.
 *
 * Anything with `K ≠ 0` (twisted quads, bicubic and NURBS patches) is
 * refused as not developable.
 *
 * Planarity is judged on the DENSIFIED boundary, not the corners — a
 * digon cylinder band has four exactly-coplanar corners and a wall that
 * bows a full radius off them (see the limitations list "Planarity is judged on
 * the whole boundary" entry). The band is the kernel's own
 * `planarityBand(extent, getPlanarityRel())`, the authority for "this
 * loop is one planar face".
 *
 * **The net** (`unwrapNet`). Every flattened face records where its
 * corner vertices landed (`anchors`). Two selected faces sharing a
 * STRAIGHT edge can hinge on it: the second face is moved rigidly so its
 * copy of the edge lands on the first's, on the far side of the edge.
 * Across a manifold edge the two windings agree, so a plain rotation
 * does it; the move reflects only if it would fold back over the first
 * face (a guard for unrolled pieces, whose winding the curved unfolders
 * do not promise). Hinges are taken longest first
 * (Prim's algorithm on a maximum spanning tree of the face-adjacency
 * graph) and a hinge whose face would overlap the net already laid is
 * cut instead; a face no hinge can place starts a new island. So faces
 * that do not touch come out as separate pieces, as before.
 *
 * **Curved edges.** Each exact piece (planar or developed) records the
 * run of every boundary half-edge on the page (`edgePaths`), so a hinge
 * reads the edge's own curve from both pieces, not just its corners. Two
 * faces whose runs of a shared curved edge are congruent (the same plane
 * curve, as across a band cut by a circle, or two flat faces on one arc)
 * FOLD along it, the second laid so the curves coincide. Runs that are
 * not congruent (a cylinder's rail, straight on the page, against its
 * cap's circle) cannot fold: the second piece is laid TOUCHING the first
 * at the edge's midpoint, tangent there and on the far side (the
 * textbook net), and the edge is a seam to join. Folds are taken before
 * touches. Caller seams (`NetOptions.seams`) and glued seams (ADR-308) are
 * never hinged.
 */
import { Vector2, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';
import { getPlanarityRel } from '../half-edge/useExactTopology';
import { contextLinearTolerance, planarityBand, RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { curvedBoundaryLiesFlat, mayLieFlat, planarRouteRel } from './FlatPlanarRoute';
import { TOLERANCES } from '../math/KernelTolerances';
import { PATTERN_DEVIATION_REL, partDeviation, withPartBudgets } from './PatternBudget';
import { isDevelopable } from './Developability';
import { foldDegreesAt } from './FoldDihedral';
import { flatCurvedSheets } from './FlatCurvedSheet';
import { sheetSVG } from './FlatSheetSVG';
import { unfoldFace, type UnfoldResult } from './Unfold';
import {
    DEFAULT_FLAT_TOLERANCE, goreSplit, patchIsFlat, patchSurfaceMap, splitToTolerance, stretchFlatten,
    type FlatStrain, type FlatTolerance, type StrainField,
} from './StripSplit';

/**
 * ADR-098 D2 — how a face that cannot lie flat is flattened: `rigid`
 * splits it into strips within the tolerance; `stretch` lays it out as
 * one piece with the least distortion and a strain map.
 * @internal
 */
export type FlatRoute = 'rigid' | 'stretch';

/**
 * Options for the faces that cannot lie flat.
 * @internal
 */
export interface FlatOptions {
    /** The largest strain, or length gap, a flattened face may have. Default: 0.1 % strain. */ readonly tolerance?: FlatTolerance;
    /** How a face that cannot lie flat is flattened: `rigid` strips or one `stretch`ed piece. */ readonly route?: FlatRoute;
}

/**
 * Options for a net.
 * @internal
 */
export interface NetOptions extends FlatOptions {
    /**
     * Edges (either half's id) the net must cut: never hinged, whether
     * fold or touch. A closed band's own seam is cut whatever is asked.
     */
    readonly seams?: readonly string[];
    /** Edges (either half's id) hinged first, where they do not overlap (ADR-112 D2). */
    readonly joins?: readonly string[];
    /**
     * Let a run of glued edges between two faces fold where both sides lay
     * flat alike (ADR-308): `within`, the largest distance (model units)
     * between the run's two flat images once one is moved onto the other;
     * `shortest`, the shortest run that may fold. Absent: glued seams are cut.
     */
    readonly foldGlued?: {
        /** The largest distance, in model units, between the run's two flat images. */ readonly within: number;
        /** The shortest run that may fold. */ readonly shortest?: number };
}
import { collectEdgePaths, developFace } from './FaceDevelopment';
import { developTangentDevelopableFace } from './FlatTangentDevelopable';
import {
    bounds, congruent, congruentPlaced, isStraightRun, pieceArea, pieceContains, piecesOverlap, pointAt, rigidMap, runLength, secantAt, tangentAt, transformPiece,
} from './FlatPageGeometry';
import { facesAroundEdge } from '../half-edge/RadialRingCore';
import { edgeGlueGap, vertexGlueGap } from '../half-edge/GluedSeam';
import { gluedRunHinges, runOntoRun, type FoldGlued } from './GluedFolds';

export { PATTERN_DEVIATION_REL } from './PatternBudget';

/**
 * The flat pattern's chord budget: with `face`, the budget of the part it
 * is on ({@link partDeviation}), which every pattern uses; without, that
 * of the whole mesh, {@link PATTERN_DEVIATION_REL} of the diagonal of its
 * vertices' box (as at unit size for an empty or single-point mesh).
 * @internal
 */
export function patternDeviation(mesh: HalfEdgeMesh, face?: Face): number {
    if (face) return partDeviation(mesh, face);
    const { min, max } = mesh.vertexBounds();
    const diagonal = min.x <= max.x ? min.distanceTo(max) : 0;
    return contextLinearTolerance(diagonal, PATTERN_DEVIATION_REL, PATTERN_DEVIATION_REL);
}

/** Rail samples for a tangent developable's analytic unroll. */
const UNFOLD_SAMPLES = 16;


/**
 * One face laid flat. Coordinates are world units on the page, `y` up.
 * @internal
 */
export interface FlatPiece {
    faceId: string;
    /** `loops[0]` is the outer boundary; the rest are holes. */
    loops: Vector2[][];
    /** Ruling lines of a curved piece; empty for a planar one. */
    rulings: [Vector2, Vector2][];
    /** Where each corner vertex (by id) landed on the page. */
    anchors: Map<string, Vector2>;
    /**
     * Each boundary half-edge's run on the page, origin to destination
     * (both ends included), by half-edge id. Set on exact pieces (planar
     * and developed); a net hinges on these, curved edges included.
     */
    edgePaths?: Map<string, Vector2[]>;
    /** How it was flattened. */
    kind: 'planar' | 'unrolled';
    /**
     * `false` when the pattern is the strip unroll's approximation (a
     * developable face with no closed-form development yet), so the
     * panel can say so. Planar and developed pieces are exact.
     */
    exact: boolean;
    /** Rail lengths of an unrolled piece. */
    railALength?: number;
    railBLength?: number;
    /** Fold lines inside the piece (between the strips of a split face). */
    folds?: [Vector2, Vector2][];
    /** Measured strain of an approximate piece (ADR-098 D1). */
    strain?: FlatStrain;
    /** Strips a split face was cut into. */
    strips?: number;
    /** `false` when a split face could not meet the tolerance. */
    withinTolerance?: boolean;
    /** ADR-098 P3 — the ADR-011 grid that writes this split back as panels. */
    panelRule?: { uCount: number; vCount: number } | null;
    /**
     * ADR-098 P4 — the stretch route's strain map: each flat triangle
     * with its largest stretch (σ₁ − 1) and compression (1 − σ₂).
     */
    strainMap?: { triangles: Array<[Vector2, Vector2, Vector2]>; stretch: number[]; compression: number[] };
    /** ADR-098 P5 — where on the 3D face this approximate piece strains. */
    field?: StrainField;
    /**
     * ADR-098 P6 — a bicubic patch on the rigid route flattens into
     * separate gores, cut apart and seamed. The face's piece carries them
     * here (and the face-wide strain and field); `unwrapNet` lays each out
     * as its own piece.
     */
    gores?: FlatPiece[];
    /** Set on a gore: which of how many. */
    gore?: { index: number; goreCount: number };
}

/**
 * Why a face has no flat pattern.
 * @internal
 */
export type FlatPieceRefusal = 'not-developable' | 'failed';

/** The largest glue gap at a corner of `face`; 0 when none of its corners is on a glued seam. */
function faceGlueGap(face: Face): number {
    let gap = 0;
    for (const start of [face.outerLoop, ...(face.innerLoops ?? [])]) {
        if (!start) continue;
        let h = start, steps = 0;
        do {
            gap = Math.max(gap, vertexGlueGap(h.vertex));
            if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return gap;
            h = h.next;
        } while (h !== start);
    }
    return gap;
}

/**
 * The flat pattern of one face, or the reason it has none.
 * @internal
 */
export function flatPieceOfFace(
    mesh: HalfEdgeMesh,
    face: Face,
    options: FlatOptions = {},
): FlatPiece | FlatPieceRefusal {
    // ADR-098 P6 — a bicubic patch is planar only if its interior is:
    // a dome patch with a flat rim passes the boundary test alone.
    const patch = patchSurfaceMap(face);
    // The dense flatness read (`curvedBoundaryLiesFlat`) only for a face
    // the chord-budget test passed: most curved faces fail that first.
    const planar = (patch ? patchIsFlat(patch) : mayLieFlat(face))
        ? flattenPlanarFace(mesh, face, planarRouteRel(mesh, face))
        : null;
    if (planar && (patch || curvedBoundaryLiesFlat(mesh, face, patternDeviation(mesh, face)))) return planar;
    if (face.surface.kind === 'planar') return 'failed';
    if (patch) {
        // A curved patch: no development, so the two approximate routes.
        // They read the patch's surface map only, so a trimmed face would
        // lose its holes — refuse it rather than draw it wrong.
        if ((face.innerLoops?.length ?? 0) > 0) return 'failed';
        return approximatePiece(face, options);
    }

    // A right cylinder or cone (or a patch on one): the kernel's own
    // development, every boundary loop through it — exact, holes and all.
    const developed = developFace(mesh, face, patternDeviation(mesh, face));
    if (typeof developed !== 'string') {
        return { faceId: face.id, kind: 'unrolled', exact: true, ...developed };
    }
    if (developed === 'failed') return developed;

    // Not developable (a twisted quad, a ruled surface between tilted
    // circles), or developable with no table (an edge of regression on
    // the domain): ADR-098's rigid route, strips within the tolerance.
    // It reads the rails only, so a face with holes would lose them —
    // refuse it rather than draw it wrong.
    if ((developed === 'not-developable' || developed === 'deferred') && hasRails(face.surface)) {
        if ((face.innerLoops?.length ?? 0) > 0) return 'failed';
        return approximatePiece(face, options);
    }
    if (developed === 'not-developable') return developed;

    // Not a rail-pair face: a tangent developable has its own analytic
    // unroll; anything left is refused.
    if (!isDevelopable(face)) return 'not-developable';
    // Its development is integrated, not closed-form: exact when the
    // measured distortion is within the kernel's residual band, and its
    // boundary traced through it within the chord budget, edge by edge.
    // Untraced, the rail-sample outline is only an approximation.
    const unrolled = unfoldFace(face, UNFOLD_SAMPLES, true);
    if (!unrolled) return 'failed';
    const traced = developTangentDevelopableFace(mesh, face, patternDeviation(mesh, face));
    if (!traced) return unrolledPiece(face, unrolled, false);
    return {
        faceId: face.id,
        kind: 'unrolled',
        exact: (unrolled.maxDistortion ?? Infinity) <= RESIDUAL_REL,
        ...traced,
        railALength: unrolled.railALength,
        railBLength: unrolled.railBLength,
    };
}

/**
 * ADR-098 D2 — a face that cannot lie flat, by the viewer's route: split
 * into strips within the tolerance (rigid), or one piece as rigidly as
 * possible (stretch).
 */
function approximatePiece(face: Face, options: FlatOptions): FlatPiece | FlatPieceRefusal {
    const tolerance = options.tolerance ?? DEFAULT_FLAT_TOLERANCE;
    if (options.route !== 'stretch' && patchSurfaceMap(face)) {
        const g = goreSplit(face, tolerance);
        if (!g) return 'failed';
        const goreCount = g.gores.length;
        return {
            faceId: face.id,
            loops: [],
            rulings: [],
            anchors: new Map(),
            kind: 'unrolled',
            exact: false,
            strain: g.strain,
            withinTolerance: g.withinTolerance,
            field: g.field,
            gores: g.gores.map((gore, index) => ({
                faceId: `${face.id}#gore${index}`,
                loops: [gore.loop],
                rulings: [],
                // No anchors: a gore's seams are curves, so it never hinges.
                anchors: new Map(),
                kind: 'unrolled',
                exact: false,
                strain: gore.strain,
                withinTolerance: g.withinTolerance,
                gore: { index, goreCount },
            })),
        };
    }
    if (options.route === 'stretch') {
        const st = stretchFlatten(face);
        if (!st) return 'failed';
        return {
            faceId: face.id,
            loops: st.loops,
            rulings: [],
            anchors: st.anchors,
            kind: 'unrolled',
            exact: false,
            strain: st.strain,
            field: st.field,
            strainMap: {
                triangles: st.triangles,
                stretch: st.triangleStrain.map((t) => Math.max(0, t.stretch - 1)),
                compression: st.triangleStrain.map((t) => Math.max(0, 1 - t.compression)),
            },
        };
    }
    const split = splitToTolerance(face, tolerance);
    if (!split) return 'failed';
    return {
        faceId: face.id,
        loops: split.loops,
        rulings: [],
        folds: split.folds,
        anchors: split.anchors,
        kind: 'unrolled',
        exact: false,
        strain: split.strain,
        strips: split.strips,
        withinTolerance: split.withinTolerance,
        panelRule: split.panelRule,
        field: split.field,
    };
}

/** A rail-unfolder result as a piece, anchored at its rail corners. */
function unrolledPiece(face: Face, result: UnfoldResult | null, exact: boolean): FlatPiece | FlatPieceRefusal {
    if (!result) return 'failed';
    // The unfolders place rail A's samples origin → destination along
    // `railA2D`, and rail B's REVERSED (destination first) along
    // `railB2D`, so the four corners are known. A self-loop rail has one
    // vertex at both ends — ambiguous, so it anchors nothing.
    const anchors = new Map<string, Vector2>();
    if (hasRails(face.surface)) {
        const { railA, railB } = face.surface;
        const n = result.railA2D.length;
        const pin = (he: HalfEdge, atOrigin: Vector2, atDest: Vector2) => {
            const origin = he.twin?.vertex;
            if (!origin || origin === he.vertex) return;
            anchors.set(origin.id, atOrigin.clone());
            anchors.set(he.vertex.id, atDest.clone());
        };
        if (n >= 2 && result.railB2D.length === n) {
            pin(railA, result.railA2D[0], result.railA2D[n - 1]);
            pin(railB, result.railB2D[n - 1], result.railB2D[0]);
        }
    }
    return {
        faceId: face.id,
        loops: [result.boundary.map((p) => p.clone())],
        rulings: result.rulings.map(([a, b]) => [a.clone(), b.clone()]),
        anchors,
        kind: 'unrolled',
        exact,
        railALength: result.railALength,
        railBLength: result.railBLength,
    };
}

/**
 * Lay a face whose whole boundary lies in one plane onto the page.
 * `null` when the boundary is not planar (within `planarityRel` of its
 * extent; default the kernel's band), is degenerate, or cannot be walked.
 *
 * The page frame puts the boundary's longest straight run along `+x`,
 * so a rectangle lands square to the sheet, and views the face from its
 * front, so the outer loop reads CCW.
 * @internal
 */
export function flattenPlanarFace(
    mesh: HalfEdgeMesh,
    face: Face,
    planarityRel: number = getPlanarityRel(),
): FlatPiece | null {
    const deviation = patternDeviation(mesh, face);
    const outerLoop = collectLoop(face.outerLoop, mesh, deviation);
    if (!outerLoop || outerLoop.ring.length < 3) return null;
    const outer = outerLoop.ring;
    const loops = [outerLoop];
    for (const start of face.innerLoops ?? []) {
        const loop = collectLoop(start, mesh, deviation);
        if (!loop) return null;
        if (loop.ring.length >= 3) loops.push(loop);
    }

    // Newell normal + centroid of the densified outer ring.
    const normal = new Vector3();
    const centroid = new Vector3();
    for (let i = 0; i < outer.length; i++) {
        const a = outer[i];
        const b = outer[(i + 1) % outer.length];
        normal.x += (a.y - b.y) * (a.z + b.z);
        normal.y += (a.z - b.z) * (a.x + b.x);
        normal.z += (a.x - b.x) * (a.y + b.y);
        centroid.add(a);
    }
    centroid.divideScalar(outer.length);
    const twiceArea = normal.length();
    if (!(twiceArea > 0)) return null;
    normal.divideScalar(twiceArea);

    // Planarity: every boundary sample within the kernel's band.
    let extent = 0;
    for (const p of outer) extent = Math.max(extent, p.distanceTo(centroid));
    // A corner on a glued seam may stand off the plane by the seam's gap (ADR-308), as the validator lets it.
    const band = Math.max(planarityBand(2 * extent, planarityRel), faceGlueGap(face));
    for (const { ring } of loops) {
        for (const p of ring) {
            if (Math.abs(normal.dot(p) - normal.dot(centroid)) > band) return null;
        }
    }

    // Page frame: x along the longest boundary segment (projected into
    // the plane), y = n × x.
    const xAxis = new Vector3();
    let longest = 0;
    const seg = new Vector3();
    for (let i = 0; i < outer.length; i++) {
        seg.subVectors(outer[(i + 1) % outer.length], outer[i]);
        seg.addScaledVector(normal, -seg.dot(normal));
        const len = seg.lengthSq();
        if (len > longest) { longest = len; xAxis.copy(seg); }
    }
    if (!(longest > 0)) return null;
    xAxis.normalize();
    const yAxis = new Vector3().crossVectors(normal, xAxis);

    const toPage = (p: Vector3) => {
        const d = new Vector3().subVectors(p, centroid);
        return new Vector2(d.dot(xAxis), d.dot(yAxis));
    };
    const anchors = new Map<string, Vector2>();
    const edgePaths = new Map<string, Vector2[]>();
    const pageLoops = loops.map(({ ring, corners, ends }) => {
        const page = ring.map(toPage);
        corners.forEach((id, i) => { if (id && !anchors.has(id)) anchors.set(id, page[i]); });
        collectEdgePaths(page, ends, edgePaths);
        return page;
    });
    return { faceId: face.id, loops: pageLoops, rulings: [], anchors, edgePaths, kind: 'planar', exact: true };
}

/**
 * Walk one boundary loop as an ordered ring: each half-edge contributes
 * its curved interior samples and its destination. `corners[i]` is the
 * id of the vertex at `ring[i]` when that sample is a corner, else null.
 * `null` on a corrupt (unclosed / runaway) loop.
 */
function collectLoop(
    start: HalfEdge | null | undefined,
    mesh: HalfEdgeMesh,
    deviation: number,
): { ring: Vector3[]; corners: (string | null)[]; ends: (string | null)[] } | null {
    if (!start) return null;
    const ring: Vector3[] = [];
    const corners: (string | null)[] = [];
    const ends: (string | null)[] = [];
    let h: HalfEdge = start;
    let steps = 0;
    do {
        if (h.curve && h.curve.type !== 'line') {
            const samples = tessellateHalfEdge(h, deviation, mesh);
            if (samples.length === 1) { ring.push(samples[0]); corners.push(h.vertex.id); ends.push(h.id); }
            for (let i = 1; i < samples.length; i++) {
                ring.push(samples[i]);
                corners.push(i === samples.length - 1 ? h.vertex.id : null);
                ends.push(i === samples.length - 1 ? h.id : null);
            }
        } else {
            ring.push(h.vertex.position);
            corners.push(h.vertex.id);
            ends.push(h.id);
        }
        if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return null;
        h = h.next;
    } while (h !== start);
    return { ring, corners, ends };
}


// ─────────────────────────────────────────────────────────────────────
// Net
// ─────────────────────────────────────────────────────────────────────

/**
 * Faces hinged together into one connected piece of the net. `folds` are
 * the straight hinge edges (drawn as fold lines, not cut).
 * @internal
 */
export interface FlatIsland {
    pieces: FlatPiece[];
    folds: [Vector2, Vector2][];
    /**
     * Curved fold lines: the edge's run on the piece placed first and on
     * the piece hinged to it (congruent, so they coincide on the page).
     */
    curvedFolds?: [Vector2[], Vector2[]][];
    /**
     * Each fold's signed angle, degrees, by index into `folds` (and
     * `curvedFoldDegrees` into `curvedFolds`): positive a mountain seen
     * from the faces' front, negative a valley (`FoldDihedral`); null
     * where it could not be read. Absent on an island built by hand.
     */
    foldDegrees?: (number | null)[];
    curvedFoldDegrees?: (number | null)[];
    /**
     * Every hinge the island was built on, in placement order: the edge
     * (one half's id), the faces it joins (`from` placed first), and
     * whether the two pieces fold along it or only touch at its midpoint
     * (a seam to join). Absent on an island built by hand.
     */
    hinges?: { edgeId: string; from: string; to: string; kind: HingeKind }[];
    /**
     * The mesh the pieces were read on, when not the one asked: a folded
     * curved sheet's flat copy (`FlatCurvedSheet`). Its pieces' `faceId`
     * names a strip of the folded sheet on that side; `hinges` and edge
     * paths name the copy's faces and half-edges.
     */
    mesh?: HalfEdgeMesh;
    /** With `mesh`: each of the copy's faces, by the strip it stands for. */
    faceOf?: Map<string, string>;
    /** With `mesh`: every strip of the folded sheet, all laid out by these pieces. */
    strips?: string[];
}

/**
 * How two pieces of a net meet on an edge: `fold` along the whole edge,
 * or `touch` at its midpoint, tangent there (curved runs that are not
 * congruent, such as a cylinder's rail and its cap).
 * @internal
 */
export type HingeKind = 'fold' | 'touch';

/**
 * The selection unwrapped: its islands, and how many faces were left off.
 * @internal
 */
export interface FlatNet {
    islands: FlatIsland[];
    notDevelopable: number;
    failed: number;
}

/** A shared edge from a placed face to an unplaced one. */
interface Hinge {
    /** The half-edge of the placed face the hinge runs along. */
    edgeId: string;
    from: FlatPiece;
    to: string;
    /** The edge's run on the placed piece, along `edgeId`. */
    fromPath: Vector2[];
    /** Its run on the unplaced piece, turned to run the same way. */
    toPath: Vector2[];
    kind: HingeKind;
    length: number;
    /** A glued run's edges (ADR-308, `GluedFolds.ts`), and how far its two sides may miss. */
    edgeIds?: string[];
    within?: number;
}

/**
 * Unwrap `faces` into a net: flatten each, then hinge adjacent ones
 * along shared edges (folds longest first, then touches), cutting any
 * hinge whose face would overlap the net already laid. Pass
 * `connect: false` for separate pieces (one island per face).
 * @internal
 */
export function unwrapNet(
    mesh: HalfEdgeMesh,
    faces: readonly Face[],
    connect = true,
    options: NetOptions = {},
): FlatNet {
    return withPartBudgets(mesh, () => unwrapNetIn(mesh, faces, connect, options));
}

function unwrapNetIn(mesh: HalfEdgeMesh, faces: readonly Face[], connect: boolean, options: NetOptions): FlatNet {
    // A folded curved sheet (ADR-123 O7 C4b) is unwrapped from the flat
    // state it keeps: two exact panels and the drawn crease, not its strips.
    const sheets = connect ? flatCurvedSheets(mesh, faces.map((f) => f.id)) : [];
    if (sheets.length > 0) {
        const strips = new Set(sheets.flatMap((s) => s.stripFaceIds));
        const net = unwrapNet(mesh, faces.filter((f) => !strips.has(f.id)), connect, options);
        for (const sheet of sheets) {
            const flat = unwrapNet(sheet.mesh, sheet.faceIds.map((id) => sheet.mesh.faces.get(id)!), connect, options);
            net.notDevelopable += flat.notDevelopable;
            net.failed += flat.failed;
            const faceOf = new Map([...sheet.stripOf].map(([copy, strip]) => [strip, copy]));
            for (const island of flat.islands) {
                for (const p of island.pieces) p.faceId = sheet.stripOf.get(p.faceId) ?? p.faceId;
                // The copy lies flat: each crease's angle is the fold the sheet has.
                const curvedFoldDegrees = island.curvedFolds?.map(() => sheet.degrees);
                net.islands.push({ ...island, ...(curvedFoldDegrees ? { curvedFoldDegrees } : {}), mesh: sheet.mesh, faceOf, strips: [...sheet.stripFaceIds] });
            }
        }
        return net;
    }
    const pieces = new Map<string, FlatPiece>();
    const faceById = new Map<string, Face>();
    let notDevelopable = 0;
    let failed = 0;
    for (const face of faces) {
        if (faceById.has(face.id)) continue;
        const piece = flatPieceOfFace(mesh, face, options);
        if (piece === 'not-developable') notDevelopable++;
        else if (piece === 'failed') failed++;
        else if (piece.gores) {
            // Gores are separate pieces; no face of theirs, so none hinges.
            for (const g of piece.gores) pieces.set(g.faceId, g);
            faceById.set(face.id, face);
        } else { pieces.set(face.id, piece); faceById.set(face.id, face); }
    }

    // One tolerance for the whole net, relative to its largest piece.
    let scale = 0;
    for (const p of pieces.values()) {
        const b = bounds(p.loops[0]);
        scale = Math.max(scale, b.maxX - b.minX, b.maxY - b.minY);
    }
    const eps = Math.max(scale, TOLERANCES.zeroVectorLength) * RESIDUAL_REL;
    const seams = new Set(options.seams ?? []), joins = new Set(options.joins ?? []);
    const ctx: HingeContext = { mesh, pieces, seams, eps, deviationOf: (f) => patternDeviation(mesh, f), foldGlued: options.foldGlued };

    const remaining = new Set(pieces.keys());
    const islands: FlatIsland[] = [];
    while (remaining.size > 0) {
        // Root: the largest face left, laid as flattened.
        let rootId = '', rootArea = -1;
        for (const id of remaining) {
            const a = pieceArea(pieces.get(id)!);
            if (a > rootArea) { rootArea = a; rootId = id; }
        }
        remaining.delete(rootId);
        const island: FlatIsland = { pieces: [pieces.get(rootId)!], folds: [], curvedFolds: [], foldDegrees: [], curvedFoldDegrees: [], hinges: [] };
        islands.push(island);
        if (!connect) continue;

        const rootFace = faceById.get(rootId);
        const frontier: Hinge[] = rootFace ? hingesFrom(ctx, rootFace, island.pieces[0], remaining) : [];
        while (frontier.length > 0) {
            // Asked-for joins first, then folds before touches, longest first.
            let best = 0;
            for (let i = 1; i < frontier.length; i++) {
                const a = frontier[i], b = frontier[best], ja = joins.has(a.edgeId), jb = joins.has(b.edgeId);
                if (ja !== jb ? ja : a.kind !== b.kind ? a.kind === 'fold' : a.length > b.length) best = i;
            }
            const hinge = frontier.splice(best, 1)[0];
            if (!remaining.has(hinge.to)) continue;
            const toFace0 = faceById.get(hinge.to);
            const placed = attach(hinge, pieces.get(hinge.to)!, island, eps, toFace0 ? ctx.deviationOf(toFace0) : patternDeviation(mesh));
            if (!placed) continue;
            remaining.delete(hinge.to);
            island.pieces.push(placed.piece);
            if (hinge.kind === 'fold') {
                const h = mesh.halfEdges.get(hinge.edgeId);
                const mate = faceById.get(hinge.to);
                const degrees = h && mate ? foldDegreesAt(mesh, h, mate, ctx.deviationOf(mate)) : null;
                if (isStraightRun(hinge.fromPath)) {
                    island.folds.push([hinge.fromPath[0].clone(), hinge.fromPath[hinge.fromPath.length - 1].clone()]);
                    island.foldDegrees!.push(degrees);
                } else {
                    island.curvedFolds!.push([hinge.fromPath.map((p) => p.clone()), placed.toPath]);
                    island.curvedFoldDegrees!.push(degrees);
                }
            }
            for (const edgeId of hinge.edgeIds ?? [hinge.edgeId]) island.hinges!.push({ edgeId, from: hinge.from.faceId, to: hinge.to, kind: hinge.kind });
            const toFace = faceById.get(hinge.to);
            if (toFace) frontier.push(...hingesFrom(ctx, toFace, placed.piece, remaining));
        }
    }
    return { islands, notDevelopable, failed };
}

interface HingeContext {
    mesh: HalfEdgeMesh;
    pieces: ReadonlyMap<string, FlatPiece>;
    seams: ReadonlySet<string>;
    eps: number;
    /** A face's chord budget: its part's ({@link patternDeviation}). */
    deviationOf: (face: Face) => number;
    foldGlued?: FoldGlued;
}

/**
 * The half of `face` on the edge `h` belongs to (the twin, or on a radial
 * edge, ADR-110, the face's own use of it), or `null`.
 * @internal
 */
export function halfOfFaceOnEdge(face: Face, h: HalfEdge): HalfEdge | null {
    const a = h.twin?.vertex, b = h.vertex;
    let found: HalfEdge | null = null;
    for (const start of [face.outerLoop, ...(face.innerLoops ?? [])]) {
        if (!start) continue;
        let x: HalfEdge = start;
        let steps = 0;
        do {
            if (x === h.twin) return x;
            const xa = x.twin?.vertex;
            if (!found && (x === h || (xa && ((xa === a && x.vertex === b) || (xa === b && x.vertex === a)) && sameEdge(x, h)))) found = x;
            if (!x.next || ++steps > MAX_BOUNDARY_WALK_STEPS) break;
            x = x.next;
        } while (x !== start);
    }
    return found;
}

function sameEdge(x: HalfEdge, h: HalfEdge): boolean {
    for (const f of facesAroundEdge(h)) if (f === x.face) return true;
    return false;
}

/** The run of `h` on `piece`: its recorded path, or its two corners when straight. */
function runOf(piece: FlatPiece, h: HalfEdge): Vector2[] | null {
    const recorded = piece.edgePaths?.get(h.id);
    if (recorded && recorded.length >= 2) return recorded;
    if (h.curve && h.curve.type !== 'line') return null;
    const u = h.twin?.vertex.id;
    const a = u ? piece.anchors.get(u) : undefined;
    const b = piece.anchors.get(h.vertex.id);
    return a && b && u !== h.vertex.id ? [a, b] : null;
}

/** Every shared edge from `face` (placed as `placed`) to a face still to place. */
function hingesFrom(ctx: HingeContext, face: Face, placed: FlatPiece, remaining: ReadonlySet<string>): Hinge[] {
    const out: Hinge[] = [];
    const starts = [face.outerLoop, ...(face.innerLoops ?? [])];
    for (const start of starts) {
        if (!start) continue;
        let h: HalfEdge = start;
        let steps = 0;
        do {
            // A glued seam (ADR-308) is cut and glued, never hinged: its two sides' flat lengths differ.
            const cut = ctx.seams.has(h.id) || (h.twin !== null && h.twin !== undefined && ctx.seams.has(h.twin.id)) || edgeGlueGap(h) !== undefined;
            // Every face across the edge (ADR-110 phase 2).
            for (const other of cut ? [] : facesAroundEdge(h)) {
                if (other === face || !remaining.has(other.id)) continue;
                const target = ctx.pieces.get(other.id)!;
                const mate = halfOfFaceOnEdge(other, h);
                const fromPath = runOf(placed, h);
                const back = mate ? runOf(target, mate) : null;
                if (!fromPath || !back) continue;
                const toPath = back.slice().reverse();
                const length = runLength(fromPath);
                if (!(length > ctx.eps)) continue;
                const kind: HingeKind = congruent(fromPath, toPath, (len) => runTolerance(len, ctx.eps, ctx.deviationOf(face))) ? 'fold' : 'touch';
                // Two straight runs that disagree in length cannot meet at all.
                if (kind === 'touch' && (isStraightRun(fromPath) && isStraightRun(toPath))) continue;
                out.push({ edgeId: h.id, from: placed, to: other.id, fromPath, toPath, kind, length });
            }
            if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) break;
            h = h.next;
        } while (h !== start);
    }
    if (ctx.foldGlued) {
        const runOn = (id: string, h: HalfEdge) => runOf(id === face.id ? placed : ctx.pieces.get(id)!, h);
        for (const g of gluedRunHinges(face, remaining, ctx.foldGlued, runOn)) {
            out.push({ edgeId: g.edgeIds[0], from: placed, to: g.to, fromPath: g.fromPath, toPath: g.toPath, kind: 'fold', length: g.length, edgeIds: g.edgeIds, within: ctx.foldGlued.within });
        }
    }
    return out;
}

/**
 * Move `piece` rigidly onto `hinge`, on the far side of it from the face
 * it hinges to, and return the moved copy (and the hinge's run on it) —
 * or null when a fold's runs are not congruent or the moved piece would
 * overlap the island.
 */
function attach(
    hinge: Hinge,
    piece: FlatPiece,
    island: FlatIsland,
    eps: number,
    deviation: number,
): { piece: FlatPiece; toPath: Vector2[] } | null {
    const { fromPath, toPath } = hinge;
    const len = runLength(fromPath);
    // Register the runs: a fold by two points along them (the ends, or
    // the start and the middle of a closed run), a touch by the middle
    // and the tangent there.
    let p0: Vector2, p1: Vector2, q0: Vector2, q1: Vector2;
    if (hinge.kind === 'fold') {
        const closed = fromPath[0].distanceTo(fromPath[fromPath.length - 1]) <= Math.max(eps, len * RESIDUAL_REL);
        const s = closed ? 0.5 : 1;
        q0 = fromPath[0]; q1 = pointAt(fromPath, s);
        p0 = toPath[0]; p1 = pointAt(toPath, s);
    } else {
        q0 = pointAt(fromPath, 0.5); q1 = q0.clone().add(secantAt(fromPath));
        p0 = pointAt(toPath, 0.5); p1 = p0.clone().add(secantAt(toPath));
    }
    const reach = q0.distanceTo(q1);
    if (!(reach > eps)) return null;

    // Which side of the hinge is the placed face on? Probe just off the
    // run's midpoint.
    const mid = pointAt(fromPath, 0.5);
    const t = tangentAt(fromPath, 0.5);
    const normal = new Vector2(-t.y, t.x);
    // A glued run's two sides may miss by up to `within`: probe past that.
    const delta = Math.max(len * TOLERANCES.flatPatternProbeRel, 2 * (hinge.within ?? 0));
    const probe = (sgn: number) => mid.clone().addScaledVector(normal, sgn * delta);
    const fromSide = pieceContains(hinge.from, probe(1)) ? 1 : pieceContains(hinge.from, probe(-1)) ? -1 : 0;

    let map = hinge.within !== undefined ? runOntoRun(fromPath, toPath) : rigidMap(p0, p1, q0, q1, false);
    let moved = transformPiece(piece, map);
    if (fromSide !== 0 && pieceContains(moved, probe(fromSide))) {
        map = rigidMap(p0, p1, q0, q1, true);
        moved = transformPiece(piece, map);
    }
    if (hinge.kind === 'touch' && fromSide !== 0) {
        // Each run is a chord polygon of its curve, inside it by up to the
        // chord budget: stand the touching piece off by both budgets, so
        // the polygons meet the way the curves do, at a point.
        const gap = 2 * deviation;
        const off = normal.clone().multiplyScalar(-fromSide * gap);
        const shifted = map;
        map = (p: Vector2) => shifted(p).add(off);
        moved = transformPiece(piece, map);
    }
    const placedRun = toPath.map(map);
    const within = hinge.within;
    if (hinge.kind === 'fold' && !congruentPlaced(fromPath, placedRun, (l) => within ?? runTolerance(l, eps, deviation))) return null;
    for (const other of island.pieces) {
        if (piecesOverlap(moved, other, Math.max(eps, within ?? 0))) return null;
    }
    return { piece: moved, toPath: placedRun };
}

/** How far apart two runs of one edge may be and still be one curve: the chord budget each was drawn to. */
function runTolerance(len: number, eps: number, deviation: number): number {
    return Math.max(eps, Math.min(2 * deviation, len * TOLERANCES.flatPatternProbeRel));
}

// ─────────────────────────────────────────────────────────────────────
// Sheet
// ─────────────────────────────────────────────────────────────────────

/**
 * The islands laid out on one sheet, and its SVG.
 * @internal
 */
export interface FlatSheet {
    /** Each island translated to its place on the sheet. */
    islands: FlatIsland[];
    width: number;
    height: number;
    svg: string;
}

/**
 * Lay islands out left to right in rows (a shelf pack, tallest first), a
 * gap of 5 % of the largest between them, rows wrapping so the sheet
 * stays roughly square. One island is the degenerate sheet.
 * @internal
 */
export function layoutFlatSheet(input: readonly FlatIsland[]): FlatSheet {
    const boxes = input.map((island) => {
        const b = bounds(island.pieces.flatMap((p) => p.loops[0]));
        return { island, ...b, w: b.maxX - b.minX, h: b.maxY - b.minY };
    });
    const largest = boxes.reduce((m, b) => Math.max(m, b.w, b.h), 0);
    const gap = largest * 0.05;
    const totalArea = boxes.reduce((s, b) => s + (b.w + gap) * (b.h + gap), 0);
    const rowLimit = Math.max(largest, Math.sqrt(totalArea) * 1.2);

    const order = boxes.slice().sort((a, b) => b.h - a.h);
    const placed: FlatIsland[] = [];
    let x = 0, y = 0, rowH = 0, width = 0;
    for (const b of order) {
        if (x > 0 && x + b.w > rowLimit) { y += rowH + gap; x = 0; rowH = 0; }
        const dx = x - b.minX;
        const dy = y - b.minY;
        const move = (p: Vector2) => new Vector2(p.x + dx, p.y + dy);
        placed.push({
            pieces: b.island.pieces.map((piece) => transformPiece(piece, move)),
            folds: b.island.folds.map(([p, q]) => [move(p), move(q)]),
            curvedFolds: b.island.curvedFolds?.map(([p, q]) => [p.map(move), q.map(move)]),
            ...(b.island.foldDegrees ? { foldDegrees: [...b.island.foldDegrees] } : {}),
            ...(b.island.curvedFoldDegrees ? { curvedFoldDegrees: [...b.island.curvedFoldDegrees] } : {}),
            hinges: b.island.hinges?.map((h) => ({ ...h })),
        });
        x += b.w + gap;
        rowH = Math.max(rowH, b.h);
        width = Math.max(width, x - gap);
    }
    const height = y + rowH;
    return { islands: placed, width, height, svg: sheetSVG(placed, width, height) };
}

/**
 * ADR-098 P5 — the model's strain, face by face, under the viewer's
 * flat-pattern choices: `exact` holds the faces whose pattern is exact
 * (planar or developed), `fields` the approximate ones with where they
 * strain, `refused` the faces the flattener could not pattern.
 * @internal
 */
export interface ModelStrain {
    exact: Set<string>;
    fields: Map<string, StrainField>;
    refused: Set<string>;
}

/**
 * The strain of every face of `mesh`, for the viewport heatmap. `cache`
 * (keyed by face id) skips faces whose geometry and options are unchanged
 * since the last call — the stretch route is an iterative solve.
 * @internal
 */
export function modelStrain(
    mesh: HalfEdgeMesh,
    options: FlatOptions,
    cache?: Map<string, { key: string; piece: FlatPiece | FlatPieceRefusal }>,
): ModelStrain {
    const exact = new Set<string>();
    const fields = new Map<string, StrainField>();
    const refused = new Set<string>();
    const optionsKey = JSON.stringify([options.route ?? 'rigid', options.tolerance ?? DEFAULT_FLAT_TOLERANCE]);
    const seen = new Set<string>();
    withPartBudgets(mesh, () => { for (const face of mesh.faces.values()) {
        seen.add(face.id);
        const key = optionsKey + faceGeometryKey(face);
        let entry = cache?.get(face.id);
        if (!entry || entry.key !== key) {
            entry = { key, piece: flatPieceOfFace(mesh, face, options) };
            cache?.set(face.id, entry);
        }
        const piece = entry.piece;
        if (typeof piece === 'string') refused.add(face.id);
        else if (piece.exact) exact.add(face.id);
        else if (piece.field) fields.set(face.id, piece.field);
    } });
    if (cache) for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
    return { exact, fields, refused };
}

/** Everything a face's pattern depends on: its kind and every boundary edge's shape. */
function faceGeometryKey(face: Face): string {
    const parts: string[] = [face.surface.kind];
    for (const loop of [face.outerLoop, ...(face.innerLoops ?? [])]) {
        if (!loop) continue;
        let he: HalfEdge | null = loop;
        for (let i = 0; he && i < MAX_BOUNDARY_WALK_STEPS; i++) {
            const p = he.vertex.position;
            parts.push(`${p.x},${p.y},${p.z}`, JSON.stringify(he.curve));
            he = he.next;
            if (he === loop) break;
        }
        parts.push('|');
    }
    return parts.join(';');
}

export { buildClassOf, BUILD_ROUTE, type BuildClass } from './Buildability';
