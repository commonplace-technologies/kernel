/**
 * R1 (decision 2026-10-18: no facets where the exact result is in the
 * vocabulary) — the inward push of a flat face carved into a part that has
 * curved faces.
 *
 * A push the plane solve cannot slide (a flat face with holes, or one whose
 * neighbors it cannot hold) is carved: the solid minus the prism the face
 * sweeps. The polyhedral composer rebuilds its whole result from triangles,
 * so on a part with curved faces it returned every one of them as facets,
 * cut or not (NIST FTC 08 AP242-e2: 247 faces → 17,661 flat ones, 111 s).
 *
 * Here the prism is the face's own outline with its curves (a Bézier rim
 * stays a Bézier, its wall ruled), carved by the exact Boolean first and the
 * BSP Boolean with the curved re-fit second (`carveCutterExactly`). A result
 * either leaves faceted is refused rather than committed. A face whose
 * outline cannot be given its curves keeps the composer's polygon prism.
 *
 * A push deeper than the solid behind the face takes the whole solid: the
 * prism holds it and nothing is left. That is refused as too far (plan 101
 * Q8: past the first edge that would vanish the push is refused), not as a
 * carve that could not be made exactly (DeepCAD 0021, 0051, 0067, 0079).
 * @internal
 */
import { outlinePlane } from './FaceFlatness';
import { toleranceContext } from '../ToleranceContext';
import { TOLERANCES } from '../math/KernelTolerances';
import { say, sentences } from '../messages/say';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { vertexTolerance } from './ToleranceOps';
import { sampleHalfEdgeAtParameters, selfLoopArcForward } from './EdgeTessellation';
import { flatFaceNormal } from './FaceRegion';
import { addCurvedPolygonPrismShell, closeBottomFromNullFaceLoop, reverseEdgeCurve } from './CuboidBuilder';
import './CurvedSurfaceBuilders'; // `discCylinder` extrudes
import { edgeCurveFromJSON, edgeCurveToJSON, type EdgeCurve, type EdgeCurveJSON, type EllipseCurve } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { ellipseNormal, pointOnEllipse, pointToEllipseAngle } from '../math/EllipseMath';
import { setEdgeCurve } from './RadialRingCore';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL } from '../math/tolerances/basis';
import { computeSignedVolume } from './MeshValidator';
import { carriedPositions, clonePatchIntersection } from './PatchIntersectionCarry';
import { RENDER_DEVIATION_REL } from '../math/tolerances/halfEdge';
import { seamedFace, seamedSweep } from './SeamedSweep';
/** @internal */
export { seamedFace };
import { faceFrame } from './PlaneResolveFrames';
import { freeformSweep, freeformSweepFolds } from './FreeformShift';
import { sweepsOverItself } from './SweptOverItself';
import { splitBezierKindAt, type BezierKind } from '../math/BezierKindSplit';
import type { RailCurveValue } from '../math/RailPairEval';
import { densifiedLoop } from './FaceRegionLoop';
import { newellNormal } from './ShortCurvedLoop';
import { closedBandPastReach, endsOffFlat } from './ClosedBandPastReach';
import { hypot2 } from '../math/hypot';
import type { WritableRecord } from '../math/Writable';
import { offsetSaid } from './OffsetSaid';
import { cylinderWallSweep, patchOnCylinder } from './CylinderWallSweep';

/**
 * Why an exact carve was not made: `emptied` when the cutter holds the
 * whole solid (nothing would be left), else the Boolean's refusal or the
 * faces it would leave faceted. `disjoint` when the two do not meet.
 * @internal
 */
export interface CarveRefusal {
    emptied: boolean;
    detail: string;
    disjoint?: boolean;
}

/**
 * The BSP chunk's exact carve (`bsp/TrimmedRailDrill.carveCutterExactly`):
 * why the carve was not made, or `null` when it was.
 * @internal
 */
export interface ExactCarver {
    /**
     * `cutter` carved out of `mesh` in place, nothing faceted; why not, `mesh` untouched, else `null`.
     * A sheet standing on `mesh` is joined to the result no farther than `sheetJoinWithin` from it.
     */
    carveCutterExactly(mesh: HalfEdgeMesh, cutter: HalfEdgeMesh, sheetJoinWithin?: number): CarveRefusal | null;
    /** `tool` (a closed solid) unioned into `mesh` in place, nothing faceted; why not, `mesh` untouched, else `null`. */
    fuseSolidExactly(mesh: HalfEdgeMesh, tool: HalfEdgeMesh): CarveRefusal | null;
    /**
     * ADR-126 D5 before the carve: the tolerant edges of `face`'s loops
     * made exact where they can be (their vertices solved onto their
     * faces, their curves solved again between them). Returns what puts
     * them back, for a carve that is refused, or `null` when nothing
     * changed.
     */
    tightenFaceEdges?(mesh: HalfEdgeMesh, face: Face): (() => void) | null;
}

/**
 * What a carve asks for its carver: the carver, `'loading'` while its chunk
 * loads, or `null` in a build without it.
 * @internal
 */
export type CarverOrLoading = ExactCarver | 'loading' | null;

/**
 * Does the composer facet something of `mesh`: has it a face that is not flat?
 * @internal
 */
export function hasCurvedFace(mesh: HalfEdgeMesh): boolean {
    // A flat quad is tagged `ruled` too.
    for (const f of mesh.faces.values()) if (f.surface.kind !== 'planar' && !flatFaceNormal(mesh, f)) return true;
    return false;
}

/**
 * Is an edge of flat `face`'s outline not a line (an arc, an ellipse, a
 * spline)? The composer would chord it.
 * @internal
 */
export function hasCurvedOutline(mesh: HalfEdgeMesh, face: Face): boolean {
    return mesh.getFaceEdges(face, 'outer').some((h) => h.curve.type !== 'line');
}

/** Where a curve starts (`t = 0`), for the kinds a flat face's outline carries; `null` otherwise. */
function curveStart(c: EdgeCurve): Vector3 | null {
    switch (c.type) {
        case 'arc': return pointOnArc(c, 0);
        case 'ellipse': return pointOnEllipse(c, 0);
        case 'bezier-cubic':
        case 'rational-bezier-cubic':
        case 'bezier-general':
        case 'rational-bezier-general':
            return c.controls[0].clone();
        case 'patch-intersection': return c.points[0]?.clone() ?? null;
        default: return null;
    }
}

/**
 * The prism `face` (flat) sweeps through `distance` along its outward
 * normal (negative: into the solid), its outline's curves kept; `null` when
 * an outline edge is a closed curve or of a kind the prism cannot carry.
 * A disc sweeps as a cylinder (`discCylinder`), else as a prism: an outline
 * of fewer than three edges (a circle in two halves, DeepCAD 0078) has its
 * arcs, ellipses and Bézier curves cut in half (ABC 00063715: two rational
 * cubics), as a disc the cylinder cannot take is cut
 * in thirds: the prism needs three corners.
 * @internal
 */
export function flatFacePrism(host: HalfEdgeMesh, face: Face, distance: number): HalfEdgeMesh | null {
    const loop = host.getFaceEdges(face, 'outer');
    const prism = (loop.length === 1 ? discCylinder(loop[0], distance) : null) ?? loopPrism(loop, distance);
    const normal = face.surface.kind === 'planar' ? flatFaceNormal(host, face) ?? outlinePlane(host, face, toleranceContext.linear)?.n ?? null : null;
    if (prism && normal) capsKeepPlanar(prism, normal, distance);
    return prism;
}

/**
 * The caps of `prism` (the faces of a {@link loopPrism} swept `distance`
 * along `normal` whose corners all lie at one height along it: the face's
 * own corners or theirs moved) made `planar`, as the face whose outline it
 * is. A cap of four edges is otherwise read as a `ruled` quad
 * (`makeQuadRuledSurface`), and a flat face a corner of which sits a
 * millionth off its plane (a corner an earlier Boolean moved onto a
 * touching solid's) is, as a ruled quad, twisted: the carve's floor, the
 * cap the face is pushed to, came out not paper (fuzz-hunt bucket
 * 472692e461, run 81). The face is flat to its own tolerance; so is the
 * cap, which is the face moved. Read by height, not by which corners are
 * the outline's: a disc's cylinder puts its seam on the circle, a hair
 * from the disc's own corner, so its wall has no outline corner either,
 * and is curved (ABC 00067752).
 *
 * An imported face can stand further off flat than the kernel's own test
 * allows, its edges' tolerance the record of it. The prism is built without
 * those: a cap off flat has each corner's distance off its plane put on
 * record as the corner's tolerance, or no point would read as inside the
 * cap, and what it cuts stayed uncut (ABC-0007 00070634).
 */
function capsKeepPlanar(prism: HalfEdgeMesh, normal: Vector3, distance: number): void {
    const half = Math.abs(distance) / 2;
    for (const f of prism.faces.values()) {
        const heights = prism.getFaceVertices(f).map((v) => v.position.dot(normal));
        if (Math.max(...heights) - Math.min(...heights) >= half) continue;
        f.surface = { kind: 'planar' };
        const plane = prism.isFaceOuterLoopPlanar(f, TOLERANCES.facePlanarity) ? null : outlinePlane(prism, f, toleranceContext.linear);
        for (const v of plane ? prism.getFaceVertices(f) : []) v.tol = Math.abs(v.position.dot(plane!.n) - plane!.d);
    }
}

/**
 * The shaft inner loop `start` of flat `face` sweeps: from `distance` behind
 * the face to twice `distance` in front of it, along the face's outward
 * normal `normal` (the loop is wound against it), so a prism `distance` deep
 * on the face, carved by it, loses the hole's column without the two
 * sharing a cap. `null` as for {@link flatFacePrism}.
 * @internal
 */
export function innerLoopShaft(start: HalfEdge, normal: Vector3, distance: number): HalfEdgeMesh | null {
    const loop: HalfEdge[] = [];
    for (let h: HalfEdge | null = start; h && (loop.length === 0 || h !== start); h = h.next) {
        if (loop.includes(h)) return null; // a loop that does not come back to its start
        loop.push(h);
    }
    return loopPrism(loop, -3 * distance, normal.clone().multiplyScalar(-distance));
}

/**
 * The cylinder a disc (`he`, one closed circle walked as its face's outer
 * loop) sweeps through `distance` along its face's outward normal: one wall
 * between two whole circles, its seam on the disc's own vertex, so the hole
 * it carves has one wall, as the exact Boolean's rod makes (three thirds of
 * a wall otherwise). `null` when `he` is not a whole circle or the cylinder
 * cannot be built.
 */
function discCylinder(he: HalfEdge, distance: number): HalfEdgeMesh | null {
    const c = he.curve;
    if ((c.type !== 'arc' && c.type !== 'ellipse') || he.twin?.vertex !== he.vertex || distance === 0) return null;
    const n = c.type === 'arc' ? c.normal.clone() : ellipseNormal(c)?.normalize();
    if (!n) return null;
    const outward = n.multiplyScalar(selfLoopArcForward(he) ? 1 : -1);
    const mesh = new HalfEdgeMesh();
    try {
        const { face: disc } = c.type === 'arc'
            ? mesh.makeCircleEdge(c.center, c.radius, outward.multiplyScalar(Math.sign(distance)), he.vertex.position.clone().sub(c.center))
            : ellipseDisc(mesh, c, outward.multiplyScalar(Math.sign(distance)), he.vertex.position);
        const back = disc.outerLoop!.twin!;
        mesh.extrudeFace(disc, Math.abs(distance));
        closeBottomFromNullFaceLoop(mesh, back);
    } catch {
        return null;
    }
    return mesh;
}

/**
 * A loose elliptic disc on `e`'s ellipse, facing `normal`, its one vertex
 * at `seam` (on the ellipse): the circle's topology (`makeCircleEdge`),
 * then the curve made the ellipse, swept `+2π` about `normal` from `seam`
 * (as `EllipseDraw.makeEllipseMonogon` builds a drawn one).
 */
function ellipseDisc(mesh: HalfEdgeMesh, e: EllipseCurve, normal: Vector3, seam: Vector3): { face: Face } {
    const flip = ellipseNormal(e)!.dot(normal) < 0;
    const curve: WritableRecord<EllipseCurve> = {
        type: 'ellipse', center: e.center.clone(), axisU: e.axisU.clone(),
        axisV: flip ? e.axisV.clone().negate() : e.axisV.clone(), startAngle: 0, sweepAngle: 2 * Math.PI,
    };
    curve.startAngle = pointToEllipseAngle(curve, seam);
    const start = pointOnEllipse(curve, 0);
    const built = mesh.makeCircleEdge(curve.center.clone(), start.distanceTo(curve.center), normal, start.clone().sub(curve.center));
    setEdgeCurve(built.edge, curve);
    built.vertex.position.copy(start);
    mesh.spatialIndex.update({ id: built.vertex.id, position: built.vertex.position, type: 'vertex' });
    mesh.syncCurvedEdgeIndex();
    return built;
}

/**
 * The prism of `loop` (half-edges walked as a face's outer loop walks its
 * outline), swept `distance` along its Newell normal, its start moved by
 * `shift`; `null` as for {@link flatFacePrism}.
 */
function loopPrism(loop: readonly HalfEdge[], distance: number, shift = new Vector3()): HalfEdgeMesh | null {
    let pieces: OutlinePiece[] = [];
    const loose: Vertex[] = []; // the tolerant corners a curve ends at
    if (loop.length === 1) {
        const disc = discPieces(loop[0]);
        if (!disc) return null;
        pieces = disc;
    }
    for (const he of loop.length === 1 ? [] : loop) {
        const from = he.twin?.vertex.position;
        const to = he.vertex.position;
        if (!from) return null;
        if (he.curve.type === 'line') { pieces.push({ from: from.clone(), curve: null }); continue; }
        const start = curveStart(he.curve);
        if (!start || from.equals(to)) return null;
        for (const v of [he.twin!.vertex, he.vertex]) if (vertexTolerance(v) > 0) loose.push(v);
        pieces.push({ from: from.clone(), curve: start.distanceToSquared(from) <= start.distanceToSquared(to) ? edgeCurveToJSON(he.curve) : reverseEdgeCurve(edgeCurveToJSON(he.curve)) });
    }
    if (pieces.length < 3) pieces = pieces.flatMap(halved);
    if (pieces.length < 3) return null;
    if (cornersTurnOver(pieces)) pieces = pieces.flatMap(quartered);
    // A Bézier piece is not cut by turn: halved, every piece, until the corners agree (ABC 00066670: a thread's
    // end face, its outline all Bézier pieces whose corners alone wind against it).
    for (let k = 0; k < CORNER_HALVINGS && cornersTurnOver(pieces); k++) pieces = pieces.flatMap(halved);
    const curves: EdgeCurveJSON[] = [];
    for (const p of pieces) {
        const c = p.curve ? translateCurve(p.curve, shift) : { type: 'line' } as const;
        if (!c) return null;
        curves.push(c);
    }
    const prism = new HalfEdgeMesh();
    try {
        addCurvedPolygonPrismShell(prism, pieces.map((p) => p.from.clone().add(shift)), curves, distance);
    } catch {
        return null;
    }
    if (loose.length > 0) keepCornerTolerance(prism, pieces.map((p) => p.from.clone().add(shift)), loose, shift);
    return prism;
}

/**
 * A curve that ends off a tolerant corner of the face ends as far off the
 * prism's two copies of that corner: each is given the corner's tolerance,
 * or the prism reads as broken and the exact Boolean refuses it.
 */
function keepCornerTolerance(prism: HalfEdgeMesh, corners: readonly Vector3[], loose: readonly Vertex[], shift: Vector3): void {
    const base = new Set([...prism.vertices.values()].filter((v) => corners.some((c) => c.equals(v.position))));
    for (const corner of loose) {
        const at = corner.position.clone().add(shift), tol = vertexTolerance(corner);
        for (const h of prism.halfEdges.values()) {
            const from = h.twin!.vertex;
            // The edge up from the corner's copy in the base to its copy in the cap.
            if (base.has(from) && !base.has(h.vertex) && from.position.equals(at)) from.tol = h.vertex.tol = tol;
        }
    }
}

/** How many times {@link loopPrism} halves every piece of an outline whose corners wind against it. */
const CORNER_HALVINGS = 3;

/** One edge of a flat face's outline: where it starts, and its curve walked from there (`null`: a line). */
interface OutlinePiece {
    from: Vector3;
    curve: EdgeCurveJSON | null;
}

/** `piece` cut at its middle when it is an arc, an ellipse or a Bézier kind (de Casteljau, the same curve); else itself. */
function halved(piece: OutlinePiece): OutlinePiece[] {
    const c = piece.curve;
    if (c?.type === 'bezier-cubic' || c?.type === 'rational-bezier-cubic' || c?.type === 'bezier-general' || c?.type === 'rational-bezier-general') {
        const [first, second] = splitBezierKindAt(edgeCurveFromJSON(c) as BezierKind, 0.5);
        return [{ from: piece.from, curve: edgeCurveToJSON(first) }, { from: second.controls[0].clone(), curve: edgeCurveToJSON(second) }];
    }
    if (c?.type !== 'arc' && c?.type !== 'ellipse') return [piece];
    const half = c.sweepAngle / 2;
    const first = { ...c, sweepAngle: half } as EdgeCurveJSON;
    const second = { ...c, startAngle: c.startAngle + half, sweepAngle: half } as EdgeCurveJSON;
    const mid = curveStart(edgeCurveFromJSON(second));
    return mid ? [{ from: piece.from, curve: first }, { from: mid, curve: second }] : [piece];
}

/**
 * Does the polygon of the pieces' corners face the other way from the
 * outline itself? The prism builder orients its outline by its corners,
 * and an arc's bulge can outweigh them: a half turn across from a small
 * notch (ABC 69613: a semicircle over a bump of a fifth its area) built
 * the prism inside out. The outline is read as the corners of its pieces
 * each cut in eight.
 */
function cornersTurnOver(pieces: readonly OutlinePiece[]): boolean {
    const dense = pieces.flatMap(halved).flatMap(halved).flatMap(halved);
    return newellNormal(pieces.map((p) => p.from)).dot(newellNormal(dense.map((p) => p.from))) <= 0;
}

/** An arc or ellipse piece cut into pieces of at most a quarter turn (any other piece as it is). */
function quartered(piece: OutlinePiece): OutlinePiece[] {
    const c = piece.curve;
    if ((c?.type !== 'arc' && c?.type !== 'ellipse') || Math.abs(c.sweepAngle) <= Math.PI / 2 + ANGULAR_RESOLUTION) return [piece];
    const parts = halved(piece);
    return parts.length > 1 ? parts.flatMap(quartered) : parts;
}

/**
 * A disc's outline (one closed circle) as three pieces, each a third of the
 * circle walked as `he` walks it; `null` for any other closed curve.
 */
function discPieces(he: HalfEdge): OutlinePiece[] | null {
    const c = he.curve;
    if (c.type !== 'arc' || he.twin?.vertex !== he.vertex) return null;
    const corners = sampleHalfEdgeAtParameters(he, THIRDS);
    const forward = selfLoopArcForward(he);
    const third = c.sweepAngle / THIRDS.length;
    return THIRDS.map((t, k) => {
        // The third walked from corner k, in the arc's own parameter: reversed when `he` walks it backward.
        const json = edgeCurveToJSON({ ...c, startAngle: c.startAngle + (forward ? t : 1 - t - 1 / THIRDS.length) * c.sweepAngle, sweepAngle: third });
        return { from: corners[k], curve: forward ? json : reverseEdgeCurve(json) };
    });
}

/** Where a disc's circle is cut for its prism. */
const THIRDS = [0, 1 / 3, 2 / 3];

/**
 * Carve the inward push of flat `face` exactly when the composer would facet
 * the part. `'unused'` when it would not (no curved face and an outline of
 * lines: the composer carves flat solids exactly); else whether it was
 * carved, a refusal said through `refuse` with the mesh untouched. R1: on a
 * part with curved faces nothing goes to the composer, so a push with no
 * exact cutter (a slanted push, an outline the prism cannot carry, no
 * `carver` in the build), or one the exact carve cannot make, is refused
 * (DeepCAD 0058, 0078: 2 and 5 curved faces became 69 and 215 facets).
 * `carver` is asked only when it is needed (asking starts its load).
 *
 * A curved outline on a part of flat faces (a circle drawn on a box's top,
 * pushed through) is carved exactly too: the composer chorded its arcs into
 * a faceted hole. There the composer stays the fallback (`'unused'`) when no
 * exact cutter can be made or loaded, or the exact carve declines, as before
 * this carve took such faces; only a push that would take the whole solid
 * is refused here.
 * @internal
 */
export function carveFlatFaceExactly(
    host: HalfEdgeMesh,
    face: Face,
    distance: number,
    slanted: boolean,
    carver: () => CarverOrLoading,
    refuse: (code: string, message: string, detail: string) => void,
): 'unused' | boolean {
    const strict = hasCurvedFace(host);
    if (!strict && !hasCurvedOutline(host, face)) return 'unused';
    const notExact = (detail: string): 'unused' | false => {
        if (!strict) return 'unused';
        refuse('removes-solid', FACETS, detail);
        return false;
    };
    if (slanted) return notExact(/* internal */ 'a slanted carve of a flat face has no exact cutter');
    let prism = flatFacePrism(host, face, distance);
    if (!prism) return notExact(/* internal */ `the outline (${host.getFaceEdges(face, 'outer').map((h) => h.curve.type).join(', ')}) has an edge the prism cannot carry`);
    const drill = strict ? loadedCarver(carver, refuse) : carver();
    if (!drill || drill === 'loading') return strict ? false : 'unused';
    // The cutter's walls stand on the face's rim: an imported rim edge
    // made exact first, so the walls meet its neighbors exactly and not
    // only within its tolerance (ABC 00069438).
    const untighten = drill.tightenFaceEdges?.(host, face) ?? null;
    if (untighten) prism = flatFacePrism(host, face, distance);
    const done = prism ? carveWithPrism(host, face, distance, prism, drill, strict, refuse) : false;
    if (done !== true) untighten?.();
    if (!prism) return notExact(/* internal */ 'the outline, made exact, has an edge the prism cannot carry');
    return done;
}

/** {@link carveFlatFaceExactly} with its carver loaded and its cutter built. */
function carveWithPrism(
    host: HalfEdgeMesh, face: Face, distance: number, prism: HalfEdgeMesh, drill: ExactCarver, strict: boolean,
    refuse: (code: string, message: string, detail: string) => void,
): 'unused' | boolean {
    const islands = standingLoops(host, face);
    const undercut = moatAround(host, face, islands, prism, distance, drill);
    if (undercut) {
        if (!strict) return 'unused';
        refuse('undercuts', sentences(say('undercuts')), undercut);
        return false;
    }
    // The outline is read before the carve: a carve that succeeds rewrites
    // the host, and `face` is then no longer one of its faces (its old loop
    // need not even close).
    const outline = host.getFaceEdges(face, 'outer');
    // A sheet standing on the face's edges (a Skin hung from them) is joined
    // back only to an edge nearer it than half the push: an edge the push
    // moved off it is not the one it stood on. Joined within the Boolean's
    // chord, a push a hair over the weld moved the sheet's corners off its
    // surface and the push was undone (fuzz hunt bucket 601336d9b9).
    const joinWithin = Math.abs(distance) / 2;
    let why = drill.carveCutterExactly(host, prism, joinWithin);
    // A disc's cylinder the exact Boolean cannot sew (ABC 00061495: `sew:seam-rail-conflict`) is cut in thirds instead, as before the cylinder.
    const thirds = why && !why.emptied && outline.length === 1 && islands.length === 0 ? loopPrism(outline, distance) : null;
    if (thirds) why = drill.carveCutterExactly(host, thirds, joinWithin);
    if (why === null) return true;
    if (!strict && !why.emptied) return 'unused';
    if (why.emptied) refuse('too-far', ...tooFar(why.detail));
    else refuse('removes-solid', FACETS, why.detail);
    return false;
}

/**
 * The exact carver, or `null` with the refusal said: still loading (try
 * again), or not in this build (a carve that cannot be exact).
 */
function loadedCarver(carver: () => CarverOrLoading, refuse: (code: string, message: string, detail: string) => void): ExactCarver | null {
    const drill = carver();
    if (drill === 'loading') refuse('loading', sentences(say('loading#rail-sweep')), /* internal */ 'the exact carve has not loaded');
    else if (!drill) refuse('removes-solid', FACETS, /* internal */ 'the exact carve is not loaded in this build');
    return drill === 'loading' ? null : drill;
}

/** A push past the solid behind the face: the short sentence and the full one, with the carve's own reason after it. */
function tooFar(more: string): [string, string] {
    const said = offsetSaid('offset/too-far', { what: 'emptied' }, String);
    return [said.message, `${said.detail} ${more}`];
}

/**
 * Refuse, before its sweep is measured, the push of a curved wall whose
 * only cutter is its shift's sweep and whose shift folds back over itself
 * along `nn` (either way): {@link carveCurvedFaceExactly} would refuse it
 * `removes-solid` at any distance, after the cutter's span had
 * been measured (ABC 0007 00076995: a thread's patch, whose flanks face
 * both ways along the rod, spent ten minutes there). A cone, a `ruled` or
 * `trimmed-rail` wall, a patch on a cylinder and a `planar` face may have
 * another cutter, and are left to it. `false` when not refused.
 * @internal
 */
export function refusedFoldedCarve(
    host: HalfEdgeMesh,
    face: Face,
    nn: Vector3,
    sweep: number,
    refuse: (code: string, message: string, detail: string) => void,
): boolean {
    const kind = face.surface.kind;
    if (kind === 'ruled' || kind === 'trimmed-rail' || kind === 'planar') return false;
    const cone = faceFrame(host, face);
    if (cone?.kind === 'cone' && cone.slope !== 0) return false;
    const over = sweepsOverItself(host, face, nn.clone().setLength(Math.abs(sweep)).multiplyScalar(Math.sign(sweep)));
    if (!over && !freeformSweepFolds(host, face, nn)) return false;
    // A patch on a cylinder is carved along its normals (`cylinderWallSweep`), which no fold stops.
    if (patchOnCylinder(host, face)) return false;
    refuse('removes-solid', FACETS, /* internal */ `the ${kind} wall is not an extrusion square to the push, and it ${over ? 'runs into itself' : 'folds back over itself'} along the push, so its sweep has no exact cutter`);
    return true;
}

/** What a carve that cannot be exact says. */
const FACETS = 'Pushing this face is not supported on this curved part yet: the cut it needs cannot be made exactly. Try a different distance.';

/**
 * A face across an inner loop of flat `face` that rises out of its front
 * (a boss or a pin standing in the face, not a hole going into the solid),
 * or `null`.
 * @internal
 */
export function solidStandingOn(host: HalfEdgeMesh, face: Face): Face | null {
    const [k] = standingLoops(host, face);
    return k === undefined ? null : face.innerLoops[k].twin?.face ?? null;
}

/**
 * The inner loops of flat `face` that something stands on, by index; each judged by the face beside its first edge.
 * @internal
 */
export function standingLoops(host: HalfEdgeMesh, face: Face): number[] {
    const n = flatFaceNormal(host, face);
    const origin = host.getFaceVertices(face, 'outer')[0]?.position;
    if (!n || !origin) return [];
    const box = host.boundingBox();
    const tol = APPROXIMATION_REL * (box ? box.max.clone().sub(box.min).length() : 1);
    const rises = (beside: Face) => host.getFaceVertices(beside, 'outer').some((v) => v.position.clone().sub(origin).dot(n) > tol);
    return face.innerLoops.flatMap((loop, k) => (loop.twin?.face && rises(loop.twin.face) ? [k] : []));
}

/**
 * The inner loops of flat `face` a pull of `distance` leaves open, by index: a hole, and what stands in the face where it is
 * passed on the way, which keeps a pit over it (decision 2026-12-28). Left out is what stands taller than the pull: it fills its loop.
 * @internal
 */
export function loopsLeftOpen(host: HalfEdgeMesh, face: Face, distance: number): number[] {
    const n = flatFaceNormal(host, face);
    const origin = host.getFaceVertices(face, 'outer')[0]?.position;
    const standing = new Set(standingLoops(host, face));
    return face.innerLoops.flatMap((_, k) => {
        if (!standing.has(k) || !n || !origin) return [k];
        const foot = new Set(host.getFaceVertices(face, k));
        const fills = host.getFaceHalfEdges(face, k).every((h) => !!h.twin?.face && host.getFaceVertices(h.twin.face, 'outer')
            .every((v) => foot.has(v) || v.position.clone().sub(origin).dot(n) >= distance));
        return fills ? [] : [k];
    });
}

/**
 * How far past the face and the push's end an island's prism reaches, as a fraction of the push.
 * @internal
 */
export const ISLAND_OVERHANG = 0.01;

/**
 * Take from `prism` (the outline's sweep) the sweep of the inner loops
 * `islands` of `face` (those something stands on), so the carve leaves a moat around it
 * and the ground beneath it (DeepCAD 0008, 0078: a pin standing in a pushed
 * floor; the outline's prism cut it loose). Each island's prism reaches a
 * little past both ends of the push so no cap lies in a cap of `prism`.
 * Why not, or `null` when done (`prism` changed in place).
 */
function moatAround(host: HalfEdgeMesh, face: Face, islands: readonly number[], prism: HalfEdgeMesh, distance: number, drill: ExactCarver): string | null {
    const n = flatFaceNormal(host, face);
    for (const k of islands) {
        const over = Math.abs(distance) * ISLAND_OVERHANG;
        // The loop's twins walked backward walk it as an outer loop would: the prism sweeps along the face's normal.
        const loop = host.getFaceEdges(face, k).map((h) => h.twin!).reverse();
        const island = n && loopPrism(loop, Math.sign(distance) * (Math.abs(distance) + 2 * over), n.clone().multiplyScalar(-Math.sign(distance) * over));
        if (!island) return `the outline of what stands on inner loop ${k} has no exact prism`;
        const why = drill.carveCutterExactly(prism, island);
        if (why) return `the moat around inner loop ${k} could not be cut: ${why.detail}`;
    }
    return null;
}

/** `curve` moved by `by`, for the kinds {@link curveStart} reads; `null` otherwise. */
function translateCurve(curve: EdgeCurveJSON, by: Vector3): EdgeCurveJSON | null {
    const moved = (p: readonly number[]): [number, number, number] => [p[0] + by.x, p[1] + by.y, p[2] + by.z];
    switch (curve.type) {
        case 'arc':
        case 'ellipse':
            return { ...curve, center: moved(curve.center) } as EdgeCurveJSON;
        case 'bezier-cubic':
        case 'rational-bezier-cubic':
        case 'bezier-general':
        case 'rational-bezier-general':
            return { ...curve, controls: curve.controls.map(moved) } as EdgeCurveJSON;
        case 'patch-intersection': {
            // Its surfaces are held by value: every position in them moves (PatchIntersectionCarry).
            const c = edgeCurveFromJSON(curve);
            if (c.type !== 'patch-intersection') return null;
            const copy = clonePatchIntersection(c);
            for (const p of carriedPositions(copy)) p.add(by);
            return edgeCurveToJSON(copy);
        }
        default:
            return null;
    }
}

/** Where a curved wall's rail and its rulings are checked. */
const RAIL_SAMPLES = Array.from({ length: 33 }, (_, i) => i / 32);

/**
 * The volume a curved wall sweeps, pushed `sweep` along `nn`, when the
 * wall is an extrusion: a `ruled` face between a curved rail and the same
 * rail moved by one vector `r` (an extruded profile's arc or Bézier wall),
 * and the push square to `r`. Seen along `r` the wall is its rail; the
 * sweep is the plane region between the rail and the rail moved by the
 * push, extruded along `r`, so the rail keeps its curve and the walls of
 * the pocket are the wall's own surface and planes.
 *
 * `null` for any other wall (rulings that are not one vector, a rail out
 * of the plane square to them, a push with a component along them), or a
 * region the prism builder refuses.
 * @internal
 */
export function extrudedWallPrism(host: HalfEdgeMesh, face: Face, nn: Vector3, sweep: number): HalfEdgeMesh | null {
    if (face.surface.kind !== 'ruled' || face.innerLoops.length > 0 || nn.lengthSq() === 0) return null;
    const loop = host.getFaceEdges(face, 'outer');
    if (loop.length !== 4) return null;
    const rails = new Set([face.surface.railA, face.surface.railB]);
    for (let k = 0; k < 2; k++) {
        const [rail, up, top, down] = [loop[k], loop[k + 1], loop[k + 2], loop[(k + 3) % 4]];
        if (!rails.has(rail) || !rails.has(top) || up.curve.type !== 'line' || down.curve.type !== 'line') continue;
        const prism = extrusionSweep(rail, top, nn, sweep);
        if (prism) return prism;
    }
    return null;
}

/** The unit normal of the plane a rail lies in: an arc's own, else its samples' (Newell). */
function railPlaneNormal(c: EdgeCurve, samples: readonly Vector3[]): Vector3 | null {
    if (c.type === 'arc') return c.normal.clone().normalize();
    const n = new Vector3();
    for (let i = 0; i < samples.length; i++) n.add(new Vector3().crossVectors(samples[i], samples[(i + 1) % samples.length]));
    return n.lengthSq() > 0 ? n.normalize() : null;
}

/** {@link extrudedWallPrism} of the wall between `rail` and `top` (walked back along it), or `null`. */
function extrusionSweep(rail: HalfEdge, top: HalfEdge, nn: Vector3, sweep: number): HalfEdgeMesh | null {
    const a = rail.twin?.vertex.position;
    const b = rail.vertex.position;
    if (!a || rail.curve.type === 'line' || a.equals(b)) return null;
    const r = top.twin ? top.twin.vertex.position.clone().sub(b) : null;
    if (!r || r.lengthSq() === 0) return null;
    const lower = sampleHalfEdgeAtParameters(rail, RAIL_SAMPLES);
    const upper = sampleHalfEdgeAtParameters(top, RAIL_SAMPLES.map((t) => 1 - t));
    const size = r.length() + a.distanceTo(b);
    const near = APPROXIMATION_REL * size;
    const axis = r.clone().normalize();
    // One ruling vector, the rail square to it, the push square to it.
    if (Math.abs(nn.dot(axis)) > ANGULAR_RESOLUTION) return null;
    for (let i = 0; i < lower.length; i++) {
        if (upper[i].distanceTo(lower[i].clone().add(r)) > near) return null;
        if (Math.abs(lower[i].clone().sub(a).dot(axis)) > near) return null;
    }
    // The rail a graph over the line square to the push and the rulings: else the region
    // between it and its moved copy folds over itself (a rail past a half turn, DeepCAD 0095).
    const across = new Vector3().crossVectors(axis, nn);
    const w = lower.map((p) => p.dot(across));
    const rising = Math.sign(w[w.length - 1] - w[0]);
    if (rising === 0 || w.some((x, i) => i > 0 && Math.sign(x - w[i - 1]) !== rising)) return null;
    const json = edgeCurveToJSON(rail.curve);
    const start = curveStart(rail.curve);
    if (!start) return null;
    const along = start.distanceToSquared(a) <= start.distanceToSquared(b) ? json : reverseEdgeCurve(json);
    // In the rail's own plane exactly: the push's drift out of it (under
    // ANGULAR_RESOLUTION, and the rulings' own) stands the region's cap
    // off the face the rail bounds, which the imprint then reads as a
    // curved face crossing that face's plane, not lying on it (ABC 00060833).
    const pn = railPlaneNormal(rail.curve, lower) ?? axis;
    const by = nn.clone().addScaledVector(pn, -nn.dot(pn)).multiplyScalar(sweep);
    const moved = translateCurve(along, by);
    if (!moved) return null;
    const corners = [a.clone(), b.clone(), b.clone().add(by), a.clone().add(by)];
    // Which way the region winds about `r` (the rail may bulge either way).
    const outline = [...lower, ...lower.map((p) => p.clone().add(by)).reverse()];
    const n = new Vector3();
    for (let i = 0; i < outline.length; i++) n.add(new Vector3().crossVectors(outline[i], outline[(i + 1) % outline.length]));
    const turn = n.dot(axis);
    if (turn === 0) return null;
    const prism = new HalfEdgeMesh();
    try {
        addCurvedPolygonPrismShell(prism, corners, [along, { type: 'line' }, reverseEdgeCurve(moved), { type: 'line' }], Math.sign(turn) * r.length());
    } catch {
        return null;
    }
    // The builder's outline must have closed the region it was given. The volume is measured on
    // the composer's triangles, whose chords sag by RENDER_DEVIATION_REL of the rail's size: the
    // rail and its moved copy need not be cut alike, so the measure may miss by about that
    // fraction of the bulge between the rail and its chord (NIST CTC 03 AP242-e2's half-circle
    // rail: 1.5e-6 of the region). A region closed on the wrong side of the rail, or not closed,
    // misses by the whole bulge or more.
    const expected = Math.abs(turn) / 2 * r.length();
    const allowed = APPROXIMATION_REL * expected + RENDER_DEVIATION_REL * bulgeArea(lower, axis) * r.length();
    return Math.abs(computeSignedVolume(prism) - expected) <= allowed ? prism : null;
}

/**
 * The cutter of a cylinder wall pushed in along its own normals: the
 * region between the wall and the coaxial wall `|sweep|` nearer its back,
 * across the wall's arc, along its rulings (an annular sector extruded
 * along the axis): the circle shrinks (a boss) or grows (a hole) by the
 * push, concentric, and the cut is exact (two cylinders, two flat ends
 * square to the arc, two flat caps). A round wall offsets about its axis
 * (ADR-028), and a piece of one as the whole wall does (decision
 * 2026-12-27: a rigid shift of the piece kept its radius about a moved
 * center, and pushing it back out was refused). Before that this cutter
 * served only where the shift had none (an arc past a half turn: ABC
 * 00065397, 00068336, 0007-00070238, a slot's or a keyhole's round end).
 * `null` unless the face is a 4-sided `ruled` wall whose rails are
 * coaxial arcs of one radius short of a whole turn with straight rulings
 * along the axis, `nn` (its outline's Newell normal) tells which side it
 * faces, and the offset radius stays above zero.
 * @internal
 */
export function concentricWallPrism(host: HalfEdgeMesh, face: Face, nn: Vector3, sweep: number): HalfEdgeMesh | null {
    return sweep < 0 ? concentricWallSector(host, face, nn, sweep) : null;
}

/**
 * {@link concentricWallPrism} either way: pushed in (`push < 0`), the
 * region the wall leaves; pushed out, the region it takes (between the wall
 * and the coaxial wall `push` beyond it). `null` as there.
 * @internal
 */
export function concentricWallSector(host: HalfEdgeMesh, face: Face, nn: Vector3, push: number): HalfEdgeMesh | null {
    const s = face.surface;
    const sweep = push;
    if (face.innerLoops.length > 0 || nn.lengthSq() === 0 || !(sweep !== 0)) return null;
    // A `ruled` wall's rails are two of its edges; a `trimmed-rail` one (what a Boolean leaves of
    // a cylinder wall) is cut from a rail pair of two arcs, and its own edges are arcs of theirs.
    const cylinder = s.kind === 'trimmed-rail' ? coaxialArcs(s.rails.railA, s.rails.railB) : null;
    if (s.kind !== 'ruled' && !cylinder) return null;
    const loop = host.getFaceEdges(face, 'outer');
    if (loop.length !== 4) return null;
    for (let k = 0; k < 2; k++) {
        const [rail, up, top, down] = [loop[k], loop[k + 1], loop[k + 2], loop[(k + 3) % 4]];
        if (up.curve.type !== 'line' || down.curve.type !== 'line') continue;
        if (s.kind === 'ruled' ? !(s.railA === rail || s.railB === rail) || !(s.railA === top || s.railB === top) : !cylinder || !onCylinder(rail.curve, cylinder) || !onCylinder(top.curve, cylinder)) continue;
        const prism = annularSweep(rail, top, nn, -sweep);
        if (prism) return prism;
    }
    return null;
}

/** Two arcs of one radius on one axis (a rail pair that is a cylinder): its axis and radius, or `null`. */
function coaxialArcs(a: RailCurveValue, b: RailCurveValue): { center: Vector3; axis: Vector3; radius: number } | null {
    if (a.type !== 'arc' || b.type !== 'arc' || Math.abs(a.radius - b.radius) > APPROXIMATION_REL * a.radius) return null;
    if (Math.abs(Math.abs(a.normal.dot(b.normal)) - 1) > ANGULAR_RESOLUTION) return null;
    const off = b.center.clone().sub(a.center);
    if (off.clone().addScaledVector(a.normal, -off.dot(a.normal)).length() > APPROXIMATION_REL * a.radius) return null;
    return { center: a.center, axis: a.normal, radius: a.radius };
}

/**
 * Whether `face` is a piece of a round wall: across each of its straight
 * edges lies another piece of the same cylinder. Such a piece moves about
 * the wall's axis as the whole wall does (decision 2026-12-27); a round
 * wall between faces of other shapes keeps its swept carve.
 */
function betweenCoaxialPieces(host: HalfEdgeMesh, face: Face): boolean {
    const loop = host.getFaceEdges(face, 'outer');
    const arc = loop.find((h) => h.curve.type === 'arc')?.curve;
    if (!arc || arc.type !== 'arc') return false;
    const cylinder = { center: arc.center, axis: arc.normal, radius: arc.radius };
    const sides = loop.filter((h) => h.curve.type === 'line');
    return sides.length > 0 && sides.every((h) => {
        const other = h.twin?.face;
        return !!other && other !== face && host.getFaceEdges(other, 'outer').some((g) => onCylinder(g.curve, cylinder));
    });
}

/** An arc on the cylinder: its radius, its center on the axis, its plane square to it. */
function onCylinder(c: EdgeCurve, cyl: { center: Vector3; axis: Vector3; radius: number }): boolean {
    if (c.type !== 'arc' || Math.abs(c.radius - cyl.radius) > APPROXIMATION_REL * cyl.radius) return false;
    const off = c.center.clone().sub(cyl.center);
    return Math.abs(Math.abs(c.normal.dot(cyl.axis)) - 1) <= ANGULAR_RESOLUTION
        && off.addScaledVector(cyl.axis, -off.dot(cyl.axis)).length() <= APPROXIMATION_REL * cyl.radius;
}

/** {@link concentricWallPrism} of the wall between arc `rail` and arc `top` (walked back along it), pushed in by `depth`. */
function annularSweep(rail: HalfEdge, top: HalfEdge, nn: Vector3, depth: number): HalfEdgeMesh | null {
    const c = rail.curve;
    if (c.type !== 'arc' || top.curve.type !== 'arc' || !rail.twin || !top.twin) return null;
    if (!(Math.abs(c.sweepAngle) < 2 * Math.PI - ANGULAR_RESOLUTION) || Math.abs(top.curve.radius - c.radius) > APPROXIMATION_REL * c.radius) return null;
    const a = rail.twin.vertex.position;
    const b = rail.vertex.position;
    const r = top.twin.vertex.position.clone().sub(b);
    const length = r.length();
    if (!(length > 0) || a.equals(b)) return null;
    const axis = r.clone().divideScalar(length);
    const near = APPROXIMATION_REL * (length + c.radius);
    // The rulings along the arc's axis, the far rail the near one moved along them.
    if (Math.abs(Math.abs(axis.dot(c.normal)) - 1) > ANGULAR_RESOLUTION) return null;
    const lower = sampleHalfEdgeAtParameters(rail, RAIL_SAMPLES);
    const upper = sampleHalfEdgeAtParameters(top, RAIL_SAMPLES.map((t) => 1 - t));
    for (let i = 0; i < lower.length; i++) if (upper[i].distanceTo(lower[i].clone().add(r)) > near) return null;
    // Which side the wall faces: its vector area points out of the arc's bulge (a boss) or into it (a hole).
    const mid = sampleHalfEdgeAtParameters(rail, [0.5])[0];
    const bulge = mid.clone().sub(c.center);
    bulge.addScaledVector(c.normal, -bulge.dot(c.normal));
    const facing = Math.sign(nn.dot(bulge));
    if (facing === 0) return null;
    // Pushed in, the wall moves against its facing: a boss's circle shrinks, a hole's grows.
    const radius = c.radius - facing * depth;
    if (!(radius > near)) return null;
    const json = edgeCurveToJSON(c);
    const start = curveStart(c);
    if (!start || json.type !== 'arc') return null;
    const along = start.distanceToSquared(a) <= start.distanceToSquared(b) ? json : reverseEdgeCurve(json);
    if (along.type !== 'arc') return null;
    const center = new Vector3(...along.center);
    const scaled = (p: Vector3) => p.clone().sub(center).multiplyScalar(radius / c.radius).add(center);
    // The arc in pieces of at most a quarter turn: the builder orients its outline by the polygon of
    // its corners, which a single chord across an arc past a half turn turns inside out.
    const pieces = Math.max(1, Math.ceil(Math.abs(along.sweepAngle) / (Math.PI / 2) - ANGULAR_RESOLUTION));
    const ts = Array.from({ length: pieces + 1 }, (_, k) => k / pieces);
    const onRail = sampleHalfEdgeAtParameters(rail, ts);
    onRail[0] = a.clone();
    onRail[pieces] = b.clone();
    const piece = (k: number, rad: number): EdgeCurveJSON => ({ ...along, radius: rad, startAngle: along.startAngle + k * along.sweepAngle / pieces, sweepAngle: along.sweepAngle / pieces });
    const corners = [...onRail, ...onRail.map(scaled).reverse()];
    const curves: EdgeCurveJSON[] = [
        ...ts.slice(1).map((_, k) => piece(k, c.radius)), { type: 'line' },
        ...ts.slice(1).map((_, k) => reverseEdgeCurve(piece(pieces - 1 - k, radius))), { type: 'line' },
    ];
    const build = (height: number): HalfEdgeMesh => {
        const m = new HalfEdgeMesh();
        addCurvedPolygonPrismShell(m, corners, curves, height);
        return m;
    };
    // The builder extrudes along its outline's normal, which is along the rulings or against them as
    // the region runs round (a boss's and a hole's run opposite ways): the prism must reach the far rail.
    const reach = (m: HalfEdgeMesh) => Math.max(...[...m.vertices.values()].map((v) => v.position.clone().sub(a).dot(axis)));
    let prism: HalfEdgeMesh;
    try {
        prism = build(length);
        if (reach(prism) < length / 2) prism = build(-length);
    } catch {
        return null;
    }
    // The builder must have closed the annular sector it was given (measured on its triangles, as in `extrusionSweep`).
    const expected = Math.abs(c.sweepAngle) / 2 * Math.abs(c.radius * c.radius - radius * radius) * length;
    const allowed = APPROXIMATION_REL * expected + RENDER_DEVIATION_REL * (bulgeArea(lower, axis) + bulgeArea(lower.map(scaled), axis)) * length;
    return Math.abs(computeSignedVolume(prism) - expected) <= allowed ? prism : null;
}

/** The area between a sampled rail and its chord, seen along `axis` (a rail bending both ways counts both bulges). */
function bulgeArea(rail: readonly Vector3[], axis: Vector3): number {
    let twice = 0;
    for (let i = 1; i + 1 < rail.length; i++) {
        twice += Math.abs(new Vector3().crossVectors(rail[i].clone().sub(rail[0]), rail[i + 1].clone().sub(rail[0])).dot(axis));
    }
    return twice / 2;
}

/**
 * A cylinder wall pushed past the reach of its slide (`slideFace` in
 * `OffsetCore.ts`: a wall beside it would run into another part of the
 * solid, or an edge beside it would shrink to nothing). A flat face past
 * its slide is carved as a pocket, or grown as a prism; the wall is too,
 * along its own normals: the annular sector between its radius and the
 * pushed one ({@link concentricWallSector}) is cut out of the solid
 * (pushed in) or fused onto it (pushed out), so the wall comes out where
 * the slide would have put it, and what it meets is cut or joined
 * exactly. `'unused'` when the face is no such wall (or its pushed-in
 * radius would not stay above zero), or the exact Boolean declines the
 * sector: the slide's own reach refusal then stands, since the push is
 * still past that reach (NIST CTC 05, ABC 67499). Else whether it was
 * pushed, a refusal said through `refuse` when it was not.
 * @internal
 */
export function pushCylinderWallPastReach(
    host: HalfEdgeMesh,
    face: Face,
    distance: number,
    carver: () => CarverOrLoading,
    refuse: (code: string, message: string, detail: string) => void,
): boolean | 'unused' {
    if (flatFaceNormal(host, face)) return 'unused';
    // One closed band (a hole cut exactly as tall as its plate): the cylinder of the pushed radius, or the ring it shrinks by.
    const band = closedBandPastReach(host, face, distance);
    if (band) {
        const drill = loadedCarver(carver, refuse);
        if (!drill) return false;
        for (const trim of band.trims) if (drill.carveCutterExactly(band.cylinder, trim) !== null) return 'unused';
        if (band.hollow && drill.carveCutterExactly(band.cylinder, band.hollow) !== null) return 'unused';
        const why = band.carve ? drill.carveCutterExactly(host, band.cylinder) : drill.fuseSolidExactly(host, band.cylinder);
        if (why === null) return true;
        if (!why.emptied) return 'unused';
        refuse('too-far', ...tooFar(why.detail));
        return false;
    }
    if (endsOffFlat(host, face)) return 'unused';
    const nn = newellNormal(densifiedLoop(host, host.getFaceHalfEdges(face, 'outer')));
    if (nn.lengthSq() === 0) return 'unused';
    nn.normalize();
    const sector = concentricWallSector(host, face, nn, distance);
    if (!sector) return 'unused';
    const drill = loadedCarver(carver, refuse);
    if (!drill) return false;
    const why = distance < 0 ? drill.carveCutterExactly(host, sector) : drill.fuseSolidExactly(host, sector);
    if (why === null) return true;
    if (!why.emptied) return 'unused';
    refuse('too-far', ...tooFar(why.detail));
    return false;
}

/**
 * Carve the inward push of a curved wall exactly, or refuse it: the
 * composer would return the wall and every curved face of its part as
 * facets (NIST FTC 10 AP242-e2's ruled wall: 264 faces → 140,890 flat
 * ones). A wall that is an extrusion is carved by the exact Boolean (with
 * the BSP re-fit after it) with {@link extrudedWallPrism}, a freeform or
 * ruled face by its shift's sweep, a cylinder wall pushed in by its offset
 * about its own axis ({@link concentricWallPrism}, tried first for a piece
 * of a round wall between pieces of the same cylinder, which moves as the
 * whole wall does, decision 2026-12-27; or
 * `cylinderWallSweep` for one held as a NURBS patch), and a `planar`
 * face its outline does not hold flat (an imported Bézier rim, ABC 0007
 * 00070489) by its prism; any
 * other is refused `removes-solid`, as is a carve either Boolean would
 * leave faceted, and a slanted or inscribed carve (`plain` false). `false`
 * when refused (said through `refuse`, the mesh untouched).
 * @internal
 */
export function carveCurvedFaceExactly(
    host: HalfEdgeMesh,
    face: Face,
    nn: Vector3,
    sweep: number,
    plain: boolean,
    carver: () => CarverOrLoading,
    refuse: (code: string, message: string, detail: string) => void,
): boolean {
    const message = FACETS;
    if (!plain) {
        refuse('removes-solid', message, /* internal */ 'a slanted or inscribed carve of a curved wall has no exact cutter');
        return false;
    }
    // A whole-turn cone face (its tip, or a band of it) sweeps by its own topology (the shift's sweep doubles
    // its seam), along its axis as far as moves the cone `sweep` along its normals, as its slide does.
    const cone = faceFrame(host, face);
    const seamed = cone?.kind === 'cone' && cone.slope !== 0
        ? seamedSweep(host, face, cone.axis.clone().multiplyScalar(Math.sign(cone.axis.dot(nn)) * sweep * hypot2(1, cone.slope) / Math.abs(cone.slope)))
        : null;
    const piece = betweenCoaxialPieces(host, face) ? concentricWallPrism(host, face, nn, sweep) : null;
    const prism = seamed ?? piece ?? extrudedWallPrism(host, face, nn, sweep) ?? freeformSweep(host, face, nn.clone().multiplyScalar(sweep)) ?? concentricWallPrism(host, face, nn, sweep) ?? (sweep < 0 ? cylinderWallSweep(host, face, sweep) : null) ?? (face.surface.kind === 'planar' ? flatFacePrism(host, face, sweep) : null);
    if (!prism) {
        refuse('removes-solid', message, /* internal */ `the ${face.surface.kind} wall is not an extrusion square to the push, so its sweep has no exact cutter`);
        return false;
    }
    const drill = loadedCarver(carver, refuse);
    if (!drill) return false;
    // Pulled out, the sweep is joined on (a cone's tip drawn out along its axis).
    const why = seamed && sweep > 0 ? drill.fuseSolidExactly(host, prism) : drill.carveCutterExactly(host, prism);
    if (why === null) return true;
    if (why.emptied) refuse('too-far', ...tooFar(why.detail));
    else refuse('removes-solid', message, why.detail);
    return false;
}
