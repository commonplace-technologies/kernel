/**
 * ADR-118 slice 2 — the imprint of two closed solids against each other,
 * and the classification of the pieces it leaves.
 *
 * {@link imprintSolids} takes the two operands of a Boolean (two closed
 * shells, each in its own mesh, as `MeshBoolean` takes them) and cuts
 * both along every curve where a face of one meets a face of the other,
 * so that the two boundaries meet only along edges of both:
 *
 * 1. **Pairs.** Every face of A against every face of B whose boxes
 *    overlap (padded by the weld band); the rest are pruned unsolved.
 * 2. **Curves.** Each pair is solved by ADR-108 K3 (`faceFaceCurves`)
 *    before anything changes. Each curve takes its exact form
 *    (`imprintCurveOfFaceCurve`: a line, an arc, an ellipse, a
 *    `surface-intersection`, or a `patch-intersection` where either face
 *    is a grid kind, E7) and is clipped to both trimmed faces. A
 *    coincident overlap (K3's `overlap`) gives each face the other's
 *    loops, so the shared region is a piece of each (as Imprint Intersections'
 *    overlap imprint does on one mesh).
 * 3. **Cuts.** Each face is cut by its curves one at a time (`imprint`,
 *    ADR-108 K7) over the pieces it has become so far, so a curve that
 *    crosses one cut earlier is split where it crosses, and a curve lying
 *    along an edge already made is left alone (`on-boundary`). The SAME
 *    curve value is imprinted on the face of A and on the face of B it
 *    came from (ADR-108 D10: one curve per seam).
 * 4. **Seams and partners.** A seam edge of A is an edge of A lying on
 *    B's boundary all along (new edges, and old edges a face of B lies
 *    on, such as an edge of a coplanar face); likewise of B. Where one
 *    side's seam has a vertex the other's has not (a closed curve is an
 *    island started at its own point on a flat face, and divides a band at
 *    its seam), the other side's edge is split there. Then each seam edge
 *    of A is paired with the seam edge of B joining the same two points
 *    along the same curve. A seam edge left without a partner is a
 *    refusal (`unpartnered`): the sewing slice needs every one. Before
 *    the cuts, a piece's run along an imported edge inside its trim
 *    tolerance is cut off, curve ends that the tolerance cannot tell
 *    apart are made one point, and pieces too short for any on-edge test
 *    are dropped (`trimTubeRuns`, `weldEndsInTubes`, `dropPointPieces`);
 *    a gap two curves leave along a tolerant edge lying on a flat face is
 *    closed by a line on it (`bridgeTubeGaps`, ADR-126 D4).
 *
 * Nothing is changed in the operands passed in: the cut copies come back
 * (unless `inPlace`). `CommitImprint.ts` still leaves two solids alone (it
 * composites them live, ADR-090); this is the Boolean's own entry.
 *
 * {@link classifyImprintedPieces} is ADR-118 D2 step 2: every face of
 * each cut operand is a piece; an interior sample point
 * (`interiorSamplePoint`) is classified against the other operand
 * (`classifyPointInSolid`). Since slice 5, one sample per region: the
 * pieces joined across edges that are not seams all lie on one side of
 * the other solid, so the cheapest piece of each such region to sample
 * (a flat one with a closed-form trim first) stands for all of them; a
 * piece no seam-free edge joins to another is sampled on its own. A
 * piece of a region that has another to stand for it no longer needs an
 * interior point of its own (a sliver beside a wide piece). A piece `on` the other (a coincident overlap)
 * has a sense: `same` when the two solids lie on the same side of the
 * shared surface (their outward normals agree), `opposed` otherwise. It
 * is read by stepping off the sample point along the surface normal and
 * classifying that point against both operands, so no face's orientation
 * convention is relied on.
 *
 * Selection by the Thibault–Naylor table and the sewing of the kept
 * pieces are slice 3, `bsp/ExactBoolean.ts`.
 *
 * The kernel only: nothing here imports tools, commands or the UI.
 *
 * @see ADR-118
 * @internal
 */
import { say, sentences } from '../messages/say';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { seamEndsOntoBands } from './SeamEndBands';
import { lendSeamTubes } from './SeamTubes';
import { conicSeamEndsOntoVertices } from './ConicSeamEnds';
import { coplanarBands, cosurfaceBands, railsInPlaneBand } from './CoplanarBand';
import { imprintSeamsAcrossFaces } from './SeamAcrossFace';
import type { EdgeCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { activeWeldTolerance } from './Cutter';
import { snapCoincidentCylinders } from './CoincidentCylinderSnap';
import { joinOverlapRings, overlapLoopOn, type InFace } from './CoaxialOverlap';
import { freeformPairsFirst, noteRefusedPair } from './ImprintPairOrder';
import { preparedContainmentOnSurface } from './FaceContainment';
import { onSense, touchSide, type Classify } from './SolidImprintSense';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { foldTwinHairs } from './TwinHairFaces';
import { pairEvenly } from './SeamParity';
import { cutTongues } from './TongueTips';
import { wireEndsOntoCorners } from './WireEndsOntoCorners';
import { laySeamsOverWalls } from './SeamOverWalls';
import { alongOwnPartnered, endsMatchedApart, pairAcrossTwoBands, splitAtLonelyChords } from './SeamPairing';
import {
    CONTACT_RUN_SAMPLES, contactNearSurfaceEdges, inBox, isPointContact, retracesItself, tangentContactAlongEdges, type LoopBoxes,
} from './TangentContact';
import { clipToFacesOf, imprintCurveOfFaceCurve, loopCurves, onImprintEdgeInterior, splitEdgeForImprint, type ImprintCurve, type ImprintSkipReason } from './Imprint';
import { meetsBothOnlyOnLoops, touchesAtOnePoint } from './ContactAlongLoops';
import { featureAwareImprint } from './SolidImprintFeatures';
import { interiorSamplePoint, shellBoundaryTest, shellClassifier, type SolidClassification, type SolidSide } from './ExactSolidClassify';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { isFlatFace } from './FlatFace';
import { cachedFaceModel } from '../math/FaceModelCache';
import { dropRimSlivers } from './ImprintRimSlivers';
import { withoutTwins } from './ImprintTwinFaces';
import { faceFaceCurves } from '../math/FaceIntersection';
import { holdingFaceModels } from '../math/FaceModelHold';
import type { Box3 } from '../math/CurveSurfaceSolve';
import { overlappingBoxPairs } from '../math/BoxPairs';
import { edgeStoresRadialRing } from './RadialRingCore';
import { collectVertexRing } from './VertexRingWalk';
import { TOLERANCES } from '../math/KernelTolerances';
import { crossingRingBands, cutBandChains, joinBandRings } from './BandRingJoin';
import { dropPiecesAlongBoundary } from './ImprintAlongBoundary';
import { curvesInCutOrder } from './ImprintOrder';
import { removeEdgeCopies, removeStubs, zipLoopSpikes } from './ImprintStubs';
import { edgeLineContacts, takeLineContacts, type LineContact } from './ImprintLineContact';
import { onWithinTolerance, onWithinWeld, regionReadsOn, weldOnTest } from './ImprintOnTolerance';
import { paddedCurveBox } from './FaceBounds';
import { PieceReach, reachOf } from './ImprintReach';
import { seatBezierEnds } from './ImprintSeatEnds';
import { ontoBothFaces, splitFaceCurveAtDoublePoint, splitSelfTouching } from './SelfTouchSplit';
import { bridgeTubeGaps, dropCoveredPieces, dropPointPieces, edgeHolds, edgesOf, offFaceOf, trimTubeRuns, tubeOf, weldEndsInTubes } from './ImprintTubes';
import { failsOnlyOverCap } from './ImprintOverCap'; import { dropStaleTrims } from './ParametricTrimEval';
import { adoptCoincidentOn } from './ImprintOnPairs';
import { contractCrossedSeams, contractSeamStubs, contractTangentCorners, snapTolerantCorners, dropPairedCopies, dropTouchWires, seamsOnlyTouch } from './SeamStubContract';
import { sharedEdgeUses, weldSharedEdgeSplits } from './SharedEdgeSplits';
import { splitAtTouchedCorners } from './ImprintTouchSplit';
import { snapCornersBothWays } from './CornerOnFace';
import { CoincidenceRecord } from '../bsp/CoincidenceRecord';
import { bridgesOnto } from './ImprintEndBridge'; import { continueLooseEnds } from './ImprintLooseEnds';
import { shapeSpan } from './BooleanScale';
import { missedOverlap } from './ImprintMissedOverlap';
import { clearOfEnds, edgeTolerance, vertexBand, vertexTolerance } from './TouchBand';

// ─── Public types ────────────────────────────────────────────────────

/**
 * Why two solids could not be imprinted. Each leads the Boolean to its
 * fallback (ADR-118 D6).
 *
 * - `not-loaded`: the face × face solver has not loaded yet;
 * - `surface-unresolved`: a face cannot be read;
 * - `surface-kind-unsupported`: a curve where two faces meet has no exact
 *   form the imprint can carry, or an overlapping face's loop holds a
 *   surface trim;
 * - `imprint-refused`: the imprint skipped a curve on a face for a reason
 *   other than its lying outside the face or along an edge;
 * - `unpartnered`: a seam edge on one operand has no partner on the other (`point-touch`: where they only touch);
 * - `invalid`: an operand fails `validateMesh` after the cut;
 * - `tolerance-over-cap`: it fails only because the imported part is
 *   less accurate than ADR-126 D2's cap allows where the cut met it
 *   (`ImprintOverCap`).
 * @internal
 */
export type SolidImprintRefusal =
    | 'not-loaded' | 'surface-unresolved' | 'surface-kind-unsupported' | 'imprint-refused' | 'unpartnered' | 'invalid'
    | 'tolerance-over-cap' | 'point-touch';

/**
 * A seam edge of A and its partner on B: the same two points, the same
 * curve. `curve` is A's (B's edge carries a copy of the same curve, or the
 * same point set in its own parametrization where one side was split).
 * @internal
 */
export interface SeamPartner {
    a: HalfEdge;
    b: HalfEdge;
    curve: EdgeCurve;
    /** ADR-309 D1: which end of `b` is which end of `a`, decided once (`seamEndsAt`). */
    ends: 'straight' | 'crossed';
}

/** @internal */
export interface SolidImprintStats {
    /** Face pairs whose boxes overlapped, and were solved. */
    pairs: number;
    /** Face pairs skipped by the box test. */
    pruned: number;
    /** Curves imprinted (after clipping), counted once per pair. */
    curves: number;
    /** Face pairs that lie on one surface over an area. */
    overlaps: number;
    /** Seam edges split so both sides have the same vertices. */
    refined: number;
    /** Curve ends moved onto another inside a tolerant edge's tube (`weldEndsInTubes`). */
    welded: number;
    /** Pieces dropped as points (`dropPointPieces`). */
    dropped: number;
    /** Piece ends cut back from a run along a tolerant edge inside its tube (`trimTubeRuns`). */
    tubeRuns: number;
    /** Lines closing a gap along a tolerant edge on a flat face (`bridgeTubeGaps`, ADR-126 D4). */
    bridged: number;
    /** Detached wires a few tolerances long taken out before the seams are paired (`removeStubs`). */
    stubs: number;
}

/**
 * The outcome of {@link imprintSolids}.
 * @internal
 */
export type SolidImprintResult =
    | {
        kind: 'imprinted';
        /** Operand A, cut. Every face is a piece. */
        a: HalfEdgeMesh;
        /** Operand B, cut. */
        b: HalfEdgeMesh;
        /** One entry per seam edge, every seam edge of each side in exactly one. */
        partners: SeamPartner[];
        /** The partner of a half-edge of either side's seam (its edge's partner's half-edge), or `null`. */
        partnerOf: (h: HalfEdge) => HalfEdge | null;
        /** Lines the solids touch along inside a face of one, from one side (`ImprintLineContact`). */
        lineContacts: LineContact[];
        /** ADR-309 D1: vertex ids the imprint's edge cuts made one point, one of A's and one of B's. */
        cuts: Array<{ a: string; b: string }>;
        /** ADR-309 stage 2: each operand's vertices decided on a face of the other, read by the classifier (D4). */ record: CoincidenceRecord;
        tol: number;
        stats: SolidImprintStats;
    }
    | { kind: 'refused'; reason: SolidImprintRefusal; message: string };

/** @internal */
export interface SolidImprintOptions {
    /** Cut the meshes passed in instead of copies. */
    inPlace?: boolean;
    /** The weld band, world units. Defaults to the imprint's own (scale-relative). */
    tol?: number;
    /** A is an open sheet, not a closed solid. */ openA?: boolean;
}

const refuse = (reason: SolidImprintRefusal, message: string): SolidImprintResult => ({ kind: 'refused', reason, message });

/** Skip reasons that only say the curve was not this face's to cut. */
const BENIGN_SKIPS: ReadonlySet<ImprintSkipReason> = new Set(['off-face', 'outside-face', 'on-boundary']);

/** Interior samples of an edge for the on-boundary test. */
const SEAM_SAMPLES = 7;

// ─── Helpers ─────────────────────────────────────────────────────────

/** A copy sharing nothing with `mesh`: what a JSON round trip gives, made directly (`MeshClone.ts`). */
function copyOf(mesh: HalfEdgeMesh): HalfEdgeMesh {
    return mesh.clone();
}

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/**
 * The edges of `mesh` lying all along on the boundary of the other solid.
 * A tolerant edge is on it within its own tube as well (ADR-126 D4): where
 * `bridgeTubeGaps` joined two section curves across the edge with a line,
 * the edge's run between them is that line's seam, though it bows off the
 * cutter's face by more than the band (ABC 00061495, 00069950: a run
 * 9.4e-7 long, 1e-7 off a box side, in a tube of 4.2e-7 at a band of 7.5e-8).
 */
function seamEdges(mesh: HalfEdgeMesh, on: OnBoundary, memo?: SeamMemo): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const h of edgesOf(mesh)) {
        if (!h.twin) continue;
        const tube = tubeOf(h);
        // ADR-309 D2: an end is on the other solid within its vertex's band as well, as the sew joins it
        // (a cut ended on a tolerant edge, 1e-5 thick, where the other solid's face stops short of it).
        const end0 = Math.max(tube, vertexBand(h.twin.vertex)), end1 = Math.max(tube, vertexBand(h.vertex));
        const was = memo?.get(h);
        const same = !!was && was.to === h.vertex && was.from === h.twin.vertex && was.curve === h.curve && was.trim === h.paramTrim
            && was.tube === tube && was.end0 === end0 && was.end1 === end1 && was.p1.equals(h.vertex.position) && was.p0.equals(h.twin.vertex.position);
        // Unchanged since the first pass, and on the other solid's faces at
        // every sample there: its faces have not changed, so it still is.
        if (same && was.ok && !was.byEdge) { out.push(h); continue; }
        const pts = sampleHalfEdgeUniform(h, SEAM_SAMPLES + 2, mesh);
        // Unchanged and off at a sample there: off unless that sample is now on.
        const tubeAt = (i: number): number => (i === 0 ? end0 : i === pts.length - 1 ? end1 : tube);
        if (same && !was.ok && was.fail >= 0 && !on.face(pts[was.fail], tubeAt(was.fail)) && !on.edge(pts[was.fail], tubeAt(was.fail))) continue;
        let fail = -1, byEdge = false;
        for (let i = 0; i < pts.length; i++) {
            if (on.face(pts[i], tubeAt(i))) continue;
            if (on.edge(pts[i], tubeAt(i))) { byEdge = true; continue; }
            fail = i;
            break;
        }
        const ok = fail < 0;
        memo?.set(h, {
            to: h.vertex, from: h.twin.vertex, curve: h.curve, trim: h.paramTrim, tube, end0, end1,
            p0: h.twin.vertex.position.clone(), p1: h.vertex.position.clone(), ok, fail, byEdge,
        });
        if (ok) out.push(h);
    }
    return out;
}

/**
 * Each edge's answer in a first {@link seamEdges} pass, read again by a
 * second over the same solids after `splitAlongSeams`: an edge the split
 * left as it was keeps its answer where its own faces' test decided it
 * (ABC 00060821: every edge of 3,564 cutter walls sampled against the
 * part twice, ~30 s, to the same answers).
 */
type SeamMemo = Map<HalfEdge, {
    to: Vertex; from: Vertex; curve: HalfEdge['curve']; trim: HalfEdge['paramTrim']; tube: number; end0: number; end1: number;
    p0: Vector3; p1: Vector3; ok: boolean; fail: number; byEdge: boolean;
}>;

/** {@link onBoundaryOf}'s two tests: on a face, else on an edge. */
interface OnBoundary { face: (p: Vector3, tube: number) => boolean; edge: (p: Vector3, tube: number) => boolean }

/**
 * On the boundary of `mesh`: on one of its faces (`onFace`, its surface
 * test), or else on one of its edges. The second catches a point the
 * surface test misses where a face's surface is hard to project onto (NIST
 * CTC 02: a plane x trimmed-rail curve's tail beside a rail pair's
 * near-degenerate end, where the projection stops 1e-4 short), though the
 * other operand's copy of the same curve is an edge here. The edges' boxes
 * are read only when a point first needs them. `tube`: the tested point's
 * own edge's tube, which widens the second test (`seamEdges`).
 */
function onBoundaryOf(mesh: HalfEdgeMesh, onFace: (p: Vector3, tube: number) => boolean, tol: number): OnBoundary {
    let boxes: Array<{ h: HalfEdge; lo: Vector3; hi: Vector3 }> | null = null;
    const edge = (p: Vector3, tube: number): boolean => {
        boxes ??= edgesOf(mesh).filter((h) => h.twin).map((h) => {
            const pts = sampleHalfEdgeUniform(h, SEAM_SAMPLES + 2, mesh);
            const lo = pts[0].clone(), hi = pts[0].clone();
            for (const q of pts) { lo.min(q); hi.max(q); }
            const pad = tubeOf(h) + tol + 0.25 * lo.distanceTo(hi) / (SEAM_SAMPLES + 1);
            return { h, lo: lo.subScalar(pad), hi: hi.addScalar(pad) };
        });
        return boxes.some(({ h, lo, hi }) =>
            p.x >= lo.x - tube && p.x <= hi.x + tube && p.y >= lo.y - tube && p.y <= hi.y + tube && p.z >= lo.z - tube && p.z <= hi.z + tube
            && edgeHolds(mesh, h, p, tol + tubeOf(h) + tube));
    };
    return { face: onFace, edge };
}

/**
 * Split each edge of `mesh` that another operand's seam edge runs along
 * (its middle on the edge) at that seam's ends, where they lie inside it.
 * Returns how many splits were made.
 */
function splitAlongSeams(mesh: HalfEdgeMesh, other: HalfEdgeMesh, others: readonly HalfEdge[], tol: number, cuts?: Array<[Vertex, Vertex]>): number {
    const hosts: HalfEdge[] = [];
    // Each edge's curve box, grown by its band: a point outside it is off the edge.
    const edges = edgesOf(mesh).map((e) => {
        const near = tol + tubeOf(e);
        return { e, near, box: paddedCurveBox(e, near) };
    });
    for (const o of others) {
        const mid = sampleHalfEdgeUniform(o, 3, other)[1];
        if (!mid) continue;
        const h = edges.find((x) => x.e.twin && (edgeTolerance(o) > 0 || inBox(x.box, mid)) && onImprintEdgeInterior(mesh, x.e, mid, x.near + edgeTolerance(o)))?.e;
        if (h && !hosts.includes(h)) hosts.push(h);
    }
    return hosts.length === 0 ? 0 : refineSeams(mesh, hosts, others, tol, cuts).splits;
}

/**
 * Split each edge of `seams` (in `mesh`) at every vertex of `others` on its interior, each vertex once: a
 * tangent contact's piece can swing back past its split point and was split there ~1,000 times (fuzz hunt
 * hang-verbs-revolve-push). Returns the seams after the splits and how many splits were made.
 */
function refineSeams(
    mesh: HalfEdgeMesh, seams: readonly HalfEdge[], others: readonly HalfEdge[], tol: number, cuts?: Array<[Vertex, Vertex]>,
): { seams: HalfEdge[]; splits: number } {
    const points: Array<[Vector3, number, Vertex]> = []; // with its seam's tolerance (ADR-126) and the vertex it is
    const seen = new Set<Vertex>();
    for (const h of others) {
        for (const v of [h.vertex, originOf(h)]) if (!seen.has(v)) { seen.add(v); points.push([v.position.clone(), vertexTolerance(v), v]); }
    }
    const work = [...seams];
    const out: HalfEdge[] = [];
    let splits = 0;
    while (work.length > 0) {
        const h = work.pop()!;
        if (!mesh.halfEdges.has(h.id)) continue;
        const near = tol + tubeOf(h);
        const box = paddedCurveBox(h, near);
        // ADR-309 D2: a point within an end's band plus the end's own is that end, as the sew joins it.
        const k = points.findIndex(([q, t]) => (t > 0 || inBox(box, q)) && clearOfEnds(h, q, near + t) && onImprintEdgeInterior(mesh, h, q, near + t));
        if (k < 0) { out.push(h); continue; }
        const [p, , from] = points.splice(k, 1)[0];
        const twinBefore = h.twin;
        const v = splitEdgeForImprint(mesh, h, p);
        cuts?.push([v, from]); // ADR-309 D1: the cut's vertex is the other operand's point, decided here.
        splits++;
        // The two pieces of the edge: the half-edges into and out of `v` along it (whichever object the split kept).
        for (const e of intoSplitVertex(mesh, v, h, twinBefore)) work.push(e);
    }
    // One half-edge per edge.
    const unique = new Map<string, HalfEdge>();
    for (const h of out) {
        if (!mesh.halfEdges.has(h.id)) continue;
        const key = [h.id, h.twin!.id].sort().join('|');
        if (!unique.has(key)) unique.set(key, h);
    }
    return { seams: [...unique.values()], splits };
}

/**
 * The half-edges into `v`, the vertex a split of `h` (twin `twinBefore`)
 * made, in the mesh's own order: the one that was there before the split
 * first. Read off `v`'s ring (not a scan of every half-edge
 * per split); an edge with other uses (ADR-110) has more, and is read the
 * long way.
 */
function intoSplitVertex(mesh: HalfEdgeMesh, v: Vertex, h: HalfEdge, twinBefore: HalfEdge | null): HalfEdge[] {
    const ring = edgeStoresRadialRing(h) ? null : collectVertexRing(v, mesh.loopWalkBound(), 'refineSeams');
    const into = ring?.map((o) => o.twin).filter((e): e is HalfEdge => !!e && e.vertex === v);
    if (!into || into.length !== 2) return [...mesh.halfEdges.values()].filter((e) => e.vertex === v && e.twin);
    const old = (e: HalfEdge) => (e === h || e === twinBefore ? 0 : 1);
    return into.sort((x, y) => old(x) - old(y));
}

// ─── Tangent contact along an edge (`TangentContact.ts`) ─────────────

export { contactNearSurfaceEdges, isPointContact, tangentContactAlongEdges, type LoopBoxes, type SolidImprintFace } from './TangentContact';

// ─── The imprint ─────────────────────────────────────────────────────

export { lendSeamTubes } from './SeamTubes';

/**
 * Cut two closed solids against each other (see the module doc). The
 * face × face solver must have loaded (`loadFaceIntersectionSolver`), and
 * the curve evaluators (`loadDevelopedArcEvaluator`,
 * `loadCurveIntersectionSolver`); patch walls also need `loadHostPatchImpl`.
 * Never throws for a refusal; returns it.
 * @internal
 */
export function imprintSolids(meshA: HalfEdgeMesh, meshB: HalfEdgeMesh, opts: SolidImprintOptions = {}): SolidImprintResult {
    const a = opts.inPlace ? meshA : copyOf(meshA);
    const b = opts.inPlace ? meshB : copyOf(meshB);
    const merged = new Map<string, Face>([...a.faces, ...b.faces]);
    const stats: SolidImprintStats = { pairs: 0, pruned: 0, curves: 0, overlaps: 0, refined: 0, welded: 0, dropped: 0, tubeRuns: 0, bridged: 0, stubs: 0 };

    // 1. Boxes.
    const boxes = new Map<Face, Box3>();
    const models = new Map<Face, ReturnType<typeof faceModel>>();
    for (const [mesh, f] of [...[...a.faces.values()].map((f) => [a, f] as const), ...[...b.faces.values()].map((f) => [b, f] as const)]) {
        const m = faceModel(f, { faces: mesh.faces });
        if (typeof m === 'string') return refuse('surface-unresolved', `Face ${f.id}: ${m}`);
        boxes.set(f, m.bounds);
        models.set(f, m);
    }
    const diag = shapeSpan([a, b]);
    const tol = opts.tol ?? Math.max(activeWeldTolerance(), TOLERANCES.railSurfaceIncidenceRel * diag);
    const contactBand = Math.max(tol, Math.sqrt(2 * tol * diag));
    // ADR-309 stage 2: a corner of either within the band of a flat face of the other, on it.
    const record = new CoincidenceRecord(() => tol, tol);
    const corners = snapCornersBothWays(a, b, tol, models, record);
    // B's walls on A's cylinders within the band, made one surface with them.
    if (snapCoincidentCylinders(a, b, tol) > 0 || corners > 0) {
        for (const [mesh, f] of [...[...a.faces.values()].map((f) => [a, f] as const), ...[...b.faces.values()].map((f) => [b, f] as const)]) {
            const m = faceModel(f, { faces: mesh.faces });
            if (typeof m === 'string') return refuse('surface-unresolved', `Face ${f.id}: ${m}`);
            boxes.set(f, m.bounds);
        }
    }

    // 2. Every pair solved before anything changes.
    const facesA = [...a.faces.values()];
    const facesB = [...b.faces.values()];
    const onA = new Map<Face, ImprintCurve[]>();
    const onB = new Map<Face, ImprintCurve[]>();
    // A curved face's coincident overlap curves (`CoaxialOverlap`), whose
    // arcs round one circle are joined once every pair is solved.
    const fromOverlap = new Set<ImprintCurve>(), sharedFaces = new Map<Face, (p: Vector3) => number | null>();
    const ringed = new Set<Face>();
    // Each face's containment read once for the pass: no face is cut before step 3.
    const inFaces = new Map<Face, InFace>();
    const inFaceOf = (mesh: HalfEdgeMesh, face: Face): InFace => inFaces.get(face) ?? inFaces.set(face, preparedContainmentOnSurface(mesh, face)).get(face)!;
    const loopBoxes: LoopBoxes = new Map();
    const laid: Parameters<typeof push>[][] = [];
    const push = (m: Map<Face, ImprintCurve[]>, f: Face, cs: readonly ImprintCurve[]): void => {
        if (cs.length === 0) return;
        const list = m.get(f);
        if (list) list.push(...cs); else m.set(f, [...cs]);
    };
    // The faces stand still until step 3, and a face is read against every face of the other solid: its
    // model is read once, not per pair (ABC 00060833: past the cache's key, rebuilt for each pair).
    const coplanar = coplanarBands(a, b, merged, tol), cosurface = cosurfaceBands(a, b, merged, tol), fanInPlane = railsInPlaneBand(a, b, merged, tol);
    const refused = holdingFaceModels((): SolidImprintResult | null => {
        // The pairs whose boxes overlap, in the all-pairs order (a sweep, not every pair).
        const near = overlappingBoxPairs(facesA.map((f) => boxes.get(f)!), facesB.map((f) => boxes.get(f)!), tol);
        // Freeform pairs first, their curves laid in the all-pairs order (`ImprintPairOrder`).
        for (const [k, i, j] of freeformPairsFirst(withoutTwins(near, facesA, facesB, boxes, tol), facesA, facesB, stats)) {
            const fa = facesA[i], fb = facesB[j], put = (...p: Parameters<typeof push>): number => (laid[k] ??= []).push(p);
            stats.pairs++;
            let r = faceFaceCurves(fa, fb, { faces: merged, overlap: 'exists' }), inBand = false;
            // Two faces the solve read apart, on one surface in the imprint's band: flat, or curved (kept for its overlap only).
            // Two faces the solve read as touching only along tangent curves are re-solved in their
            // band too, and read as overlapping where that finds the overlap (ABC 00073076:
            // a cutter's cap a few ulps off the plate's top, met along its rim arcs).
            const tangentOnly = r.kind === 'intersection' && r.curves.length > 0 && r.curves.every((c) => c.tangent);
            if (r.kind === 'intersection' && (r.curves.length === 0 || tangentOnly) && !r.overlap) {
                const band = coplanar(fa, fb), curved = band === null ? cosurface(fa, fb) : null;
                if (band !== null) {
                    const w = faceFaceCurves(fa, fb, { faces: merged, tol: band, overlap: 'exists' });
                    if (!tangentOnly || (w.kind === 'intersection' && w.overlap)) r = w;
                }
                else if (curved !== null) {
                    const w = faceFaceCurves(fa, fb, { faces: merged, tol: curved, overlap: 'exists' }), missed = missedOverlap(fa, fb, w);
                    if (missed) return refuse('imprint-refused', missed);
                    if (w.kind === 'intersection' && w.overlap) r = w; else if (w.kind === 'intersection' && w.curves.length > 0 && w.curves.every((c) => c.tangent)) inBand = true; // only rulings in the band of one surface: an overlap in a strip too thin for the solve (`cosurfaceBands`)
                }
                else if (fanInPlane(fa, fb)) inBand = true; // a flat face and a rail pair in its plane: an overlap, not tangent rulings
            }
            if (r.kind === 'not-loaded') return refuse('not-loaded', sentences(say('not-loaded#face-face-solver')));
            if (r.kind === 'refused') return refuse('surface-unresolved', r.message);
            const cuts: ImprintCurve[] = []; for (const fc of inBand ? [] : r.curves) { // `cuts`: the pair's so far (`ImprintEndBridge`)
                // A curve that never leaves a point is a point contact (a corner of one face touching the other): nothing to cut.
                // Two flat faces crossing make a line, however short: a link of a cut across slivers (`dropPointPieces`).
                if (isPointContact(fc, tol) && !(!fc.tangent && isFlatFace(a, fa) && isFlatFace(b, fb))) continue;
                // A tangent contact along an edge one face already has: that
                // edge, imprinted on the other face (or nothing, where both
                // have it). Its chart is ill-conditioned there (NIST FTC 08:
                // a cutter's cap tangent to a round along the round's rim).
                // So is a curve the solve could not certify: a carve's wall
                // ruled on a tolerant Bézier edge meets the host patch only
                // along the wall's own edge, where both surfaces hold the
                // line exactly, and the march reads that line as loops out
                // and back along it (ABC 00069438), which no imprint cuts (nor one certified, where there is no edge).
                const edges = (fc.tangent || !fc.certified || retracesItself(fc, tol) ? tangentContactAlongEdges(fc, { mesh: a, face: fa }, { mesh: b, face: fb }, merged, tol, loopBoxes) : null)
                    // A curve solved near a tangency, within its band of
                    // edges lying on the other face (√(2·tol·size): two
                    // surfaces a band apart, curving away from each other).
                    // ABC 00067529: a fillet tangent to the wall the push's
                    // prism doubles, its rim on the prism wall to 1e-10, the
                    // marched curve 1e-6 off it; the chart of such a curve
                    // runs so close to the rim that no imprint can cut it.
                    ?? contactNearSurfaceEdges(fc, { mesh: a, face: fa }, { mesh: b, face: fb }, merged, tol, contactBand, loopBoxes) ?? (retracesItself(fc, tol) ? [] : null);
                if (edges) {
                    for (const { curve, onto } of edges) {
                        const pieces = clipToFacesOf(onto.mesh, curve, [onto], { sharpEnds: true, inFace: [inFaceOf(onto.mesh, onto.face)] }); // cut where it leaves the face, not a band past (a torus rim across a revolve's 30° pieces)
                        stats.curves += pieces.length;
                        put(onto.mesh === a ? onA : onB, onto.face, pieces);
                    }
                    continue;
                }
                const ic = imprintCurveOfFaceCurve(fc, fa, fb, merged);
                // No chart of the curve, but it runs along an edge a face already
                // has: that edge's own curve (a carve's cutter wall swept from
                // a `patch-intersection` edge meets the host along that edge).
                const along = ic ? null : tangentContactAlongEdges(fc, { mesh: a, face: fa }, { mesh: b, face: fb }, merged, tol, loopBoxes);
                if (along) {
                    for (const { curve, onto } of along) {
                        const pieces = clipToFacesOf(onto.mesh, curve, [onto], { sharpEnds: true, inFace: [inFaceOf(onto.mesh, onto.face)] });
                        stats.curves += pieces.length;
                        put(onto.mesh === a ? onA : onB, onto.face, pieces);
                    }
                    continue;
                }
                // No chart of the whole curve: its two loops, where it passes one point twice.
                const split = ic ? null : splitFaceCurveAtDoublePoint(fc, tol, ontoBothFaces(fa, fb, tol))?.map((l) => imprintCurveOfFaceCurve(l, fa, fb, merged));
                // No exact form, but a tangent contact that meets the inside of
                // both faces only along boundary both hold: nothing to cut.
                if (!ic && !split?.every((l) => l) && (fc.tangent || !fc.certified)
                    && (meetsBothOnlyOnLoops((t) => fc.point(t), [{ mesh: a, face: fa }, { mesh: b, face: fb }], tol, CONTACT_RUN_SAMPLES) || (fc.tangent && touchesAtOnePoint((t) => fc.point(t), [a, b], tol, CONTACT_RUN_SAMPLES)))) continue;
                if (!ic && !split?.every((l) => l)) { noteRefusedPair(fa, fb); return refuse('surface-kind-unsupported', /* internal */ `Faces ${fa.id} × ${fb.id}: a curve has no exact form to imprint.`); }
                const loops = ic ? splitSelfTouching(ic, a, tol) ?? [ic] : split as ImprintCurve[];
                const pair = [{ mesh: a, face: fa }, { mesh: b, face: fb }];
                // Each stretch split where it touches a corner of either face (`ImprintTouchSplit`).
                const inPair = pair.map((s) => inFaceOf(s.mesh, s.face));
                const pieces = loops.flatMap((l) => clipToFacesOf(a, l, pair, { inFace: inPair })).flatMap((c) => splitAtTouchedCorners(a, c, pair, tol));
                stats.curves += pieces.length; cuts.push(...pieces); // each face's own, and bridges to its corners and between cuts (`ImprintEndBridge`)
                for (const [onX, s] of [[onA, pair[0]], [onB, pair[1]]] as const) put(onX, s.face, [...pieces, ...bridgesOnto(pieces, pair, s, merged, tol, inFaceOf(s.mesh, s.face), cuts)]);
            }
            if (r.overlap || inBand) {
                const la = loopCurves(a, fa), lb = loopCurves(b, fb);
                if (!la || !lb) return refuse('surface-kind-unsupported', /* internal */ `Faces ${fa.id} × ${fb.id} overlap, and a loop holds a surface trim.`);
                stats.overlaps++; for (const [m, f] of [[a, fa], [b, fb]] as const) if (!sharedFaces.has(f)) sharedFaces.set(f, offFaceOf(m, f) ?? (() => null));
                for (const [m, onX, f, l] of [[a, onA, fa, lb], [b, onB, fb, la]] as const) {
                    const cs = overlapLoopOn(m, f, l, inFaces, tol);
                    if (f.surface.kind !== 'planar') { for (const c of cs) fromOverlap.add(c); ringed.add(f); }
                    put(onX, f, cs);
                }
            }
        }
        for (const l of laid) for (const p of l ?? []) push(...p);
        return null;
    });
    if (refused) return refused;

    for (const on of [onA, onB]) {
        for (const f of ringed) if (on.has(f)) on.set(f, joinOverlapRings(f, on.get(f)!, fromOverlap, tol));
    }

    const onward = continueLooseEnds(a, b, onA, onB, merged, tol); // A cut stopping in the middle of a face, continued on the face next door.
    dropRimSlivers(a, b, onA, onB, tol, onward); // 2b. Crossings that are the edge a cutter's wall stands on (`ImprintRimSlivers.ts`).
    stats.tubeRuns = trimTubeRuns(a, b, [onA, onB], tol); // Runs along a tolerant edge inside its tube cut off; curve ends such an edge cannot tell apart made one point.
    const welded = weldEndsInTubes(a, b, [onA, onB], tol);
    stats.welded = welded.size;
    stats.dropped = dropPointPieces([onA, onB], welded, tol, [a, b]);
    stats.bridged = bridgeTubeGaps(a, b, [onA, onB], tol);
    // 2c. Pieces round a closed band on one of its circles: that circle; along a face's own edges: dropped.
    dropPiecesAlongBoundary(a, onA, tol);
    dropPiecesAlongBoundary(b, onB, tol);
    dropCoveredPieces([onA, onB], [a, b], tol, fromOverlap); // the same stretch solved by two face pairs: once
    joinBandRings(a, onA, tol);
    joinBandRings(b, onB, tol);
    // 2d. Bands two crossing rings divide: cut as pieces on the whole band.
    const crossed = new Set([...crossingRingBands(a, onA, tol), ...crossingRingBands(b, onB, tol)]);
    // An edge two closed shells of one operand both hold (ADR-110 ruling
    // 4), as each was before the cuts: its uses are split at one vertex
    // again once the seams are refined (`weldSharedEdgeSplits`).
    const shared = ([a, b] as const).map((m) => {
        const uses = sharedEdgeUses(m);
        return { uses, before: uses.length > 0 ? copyOf(m) : null };
    });
    // 3. Cut each face by its curves, one at a time, over its pieces.
    for (const [mesh, curves] of [[a, onA], [b, onB]] as const) {
        const cutBy = featureAwareImprint(mesh, curves); // a window or decal on a band, cut with it (`SolidImprintFeatures.ts`)
        for (const [face, all] of cutBy.entries) {
            // 3a. A cut round a closed band in several pieces: as one.
            const chained = crossed.has(face) ? { rest: all, pieces: [face] } : cutBandChains(mesh, face, all, tol);
            const list = curvesInCutOrder(chained.rest, tol);
            let pieces: Face[] = chained.pieces;
            const pieceReach = new PieceReach(face, boxes.get(face), tol);
            for (const ic of list) {
                const live = pieces.filter((f) => mesh.faces.get(f.id) === f);
                if (live.length === 0) break;
                // Only the pieces the curve can reach: each cut divides the
                // face, and every piece is otherwise read for every curve
                // (ABC 00060833: a side patch the carve's walls lie on, cut
                // by hundreds of their rims).
                const reach = reachOf(ic, tol);
                const near = reach ? live.filter((f) => pieceReach.mayReach(f, reach)) : live;
                if (near.length === 0) continue;
                const res = cutBy.cut(face, ic, near, crossed.has(face) ? { wholeBandRails: true } : {});
                const next = new Set<Face>(live);
                for (const fr of res.faces) {
                    if (fr.edges.length > 0 || fr.wires.length > 0) for (const p of fr.pieces) pieceReach.changed(p);
                    for (const p of fr.pieces) next.add(p);
                    const hard = fr.skipped.find((s) => !BENIGN_SKIPS.has(s.reason));
                    if (hard && fr.edges.length === 0) {
                        return refuse('imprint-refused', `Face ${fr.faceId}: ${hard.reason} (${hard.message})`);
                    }
                }
                pieces = [...next];
            }
        }
    }

    // 4. Seams, refined to one set of vertices, then paired.
    stats.stubs = removeStubs(a, tol) + removeStubs(b, tol);
    // Each test reads its shell's faces once and is asked of every sample
    // of every edge of the other: a face too large to key keeps its loop
    // pieces' points and crossings while the test is held (ABC 00069438's
    // carve: a flat face bounded by hundreds of `patch-intersection` edges,
    // whose every containment query re-solved their samples).
    const testA = shellBoundaryTest(a, { tol }, true), testB = shellBoundaryTest(b, { tol }, true);
    if (typeof testA === 'string') return refuse('surface-unresolved', testA);
    if (typeof testB === 'string') return refuse('surface-unresolved', testB);
    // A seam of one operand lying along a longer edge of the other (two
    // walls touching along a line, each with an edge there: OCCT J1) ends
    // inside that edge; the edge is split at its ends first, so the piece
    // it shares is a seam of both.
    const memoA: SeamMemo = new Map(), memoB: SeamMemo = new Map();
    const cutsA: Array<[Vertex, Vertex]> = [], cutsB: Array<[Vertex, Vertex]> = []; // [cut vertex, the other's point]
    stats.refined += splitAlongSeams(a, b, seamEdges(b, onBoundaryOf(a, testA.on, tol), memoB), tol, cutsA)
        + splitAlongSeams(b, a, seamEdges(a, onBoundaryOf(b, testB.on, tol), memoA), tol, cutsB);
    let seamA = seamEdges(a, onBoundaryOf(b, testB.on, tol), memoA);
    let seamB = seamEdges(b, onBoundaryOf(a, testA.on, tol), memoB);
    const rA = refineSeams(a, seamA, seamB, tol, cutsA);
    seamA = rA.seams;
    const rB = refineSeams(b, seamB, seamA, tol, cutsB);
    seamB = rB.seams;
    stats.refined = rA.splits + rB.splits;
    for (const [i, m] of ([a, b] as const).entries()) {
        const { uses, before } = shared[i];
        if (before) weldSharedEdgeSplits(m, before, uses, tol);
    }
    // The splits can make an edge a wire already copies (`isCopyOfEdge`):
    // those copies go too, and out of the seams (ABC 00073076).
    removeEdgeCopies(a, tol); removeEdgeCopies(b, tol);
    if (zipLoopSpikes(a, tol) + zipLoopSpikes(b, tol) > 0 && (memoA.clear(), memoB.clear(), true)) [seamA, seamB] = [seamEdges(a, onBoundaryOf(b, testB.on, tol), memoA), seamEdges(b, onBoundaryOf(a, testA.on, tol), memoB)]; // a cut beside an edge in the band, as one (`ImprintSpikes.ts`)

    // ADR-309 D1: each seam's partner decided once, in no order (`pairSeams`); one that can divide nothing left out (`SeamParity.ts`).
    let grazing = false;
    const pair = () => {
        [seamA, seamB] = [seamA.filter((h) => a.halfEdges.get(h.id) === h), seamB.filter((h) => b.halfEdges.get(h.id) === h)];
        return pairEvenly(a, seamA, b, seamB, { on: testA.on, shared: [...sharedFaces.values()] }, { on: testB.on, shared: [...sharedFaces.values()] }, tol, grazing);
    };
    const reseam = () => { [seamA, seamB] = [seamEdges(a, onBoundaryOf(b, testB.on, tol), memoA), seamEdges(b, onBoundaryOf(a, testA.on, tol), memoB)]; return pair(); };
    let { partners, lonelyA, lonelyB } = pair();
    // A seam edge one operand has only a vertex for (two cuts' ends a band or two apart at one corner) is contracted, and the seams paired again; then partnered seams whose ends are one corner solved twice (the partners map one vertex onto two), on both operands.
    const stubs = () => contractSeamStubs(a, lonelyA, seamA, seamB, tol, partners) + contractSeamStubs(b, lonelyB, seamB, seamA, tol, partners.map((p) => ({ a: p.b, b: p.a })));
    if ((lonelyA.length > 0 || lonelyB.length > 0) && stubs() > 0) ({ partners, lonelyA, lonelyB } = pair());
    if (contractCrossedSeams(a, b, partners, { a: lonelyA, b: lonelyB }, tol) > 0) ({ partners, lonelyA, lonelyB } = pair());
    if (contractTangentCorners(a, b, partners, { a: lonelyA, b: lonelyB }, tol, { a: testA.on, b: testB.on }) > 0) { memoA.clear(); memoB.clear(); ({ partners, lonelyA, lonelyB } = reseam()); } // one touch solved as several corners
    const dropCopies = () => dropPairedCopies(a, lonelyA, b, partners.map((p) => p.b), tol) + dropPairedCopies(b, lonelyB, a, partners.map((p) => p.a), tol);
    if (dropCopies() > 0) ({ partners, lonelyA, lonelyB } = pair()); // before a copy is laid on the other solid
    // A tolerant seam over walls narrower than it is long, laid across each (`SeamOverWalls.ts`); then a tongue or strip one operand has two sides of and the other one edge (`TongueTips.ts`).
    const overWalls = laySeamsOverWalls(a, b, lonelyB, tol) + laySeamsOverWalls(b, a, lonelyA, tol);
    if (overWalls > 0) ({ partners, lonelyA, lonelyB } = reseam());
    const tips = cutTongues(a, lonelyA, b, lonelyB, partners, tol);
    if (tips > 0) ({ partners, lonelyA, lonelyB } = pair());
    if (overWalls + tips > 0 && stubs() > 0) ({ partners, lonelyA, lonelyB } = pair());
    if (tips > 0 && lonelyA.length + lonelyB.length > 0) { grazing = true; ({ partners, lonelyA, lonelyB } = pair()); } // `grazingPairs`
    // A seam lying across a face of the other with no edge under it (a partial overlap the solve missed): imprinted there.
    if ((lonelyA.length > 0 || lonelyB.length > 0) && imprintSeamsAcrossFaces(a, b, lonelyB, merged, tol) + imprintSeamsAcrossFaces(b, a, lonelyA, merged, tol) > 0) ({ partners, lonelyA, lonelyB } = reseam());
    // A sliver's end the other operand cut along and this one read as its own boundary: split there (`SeamPairing.ts`).
    if (lonelyA.length + lonelyB.length > 0 && splitAtLonelyChords(b, lonelyA, tol) + splitAtLonelyChords(a, lonelyB, tol) + splitAlongSeams(a, b, lonelyB, tol, cutsA) + splitAlongSeams(b, a, lonelyA, tol, cutsB) + snapTolerantCorners(a, lonelyA, b, lonelyB, tol) + snapTolerantCorners(b, lonelyB, a, lonelyA, tol) > 0) ({ partners, lonelyA, lonelyB } = reseam());
    // Two of one operand's shells touching along a line the other has one seam on (`SeamPairing.ts`).
    const drop = { a: alongOwnPartnered(a, lonelyA, partners.map((p) => p.a), testB.on, tol), b: alongOwnPartnered(b, lonelyB, partners.map((p) => p.b), testA.on, tol) };
    if (drop.a.size + drop.b.size > 0) {
        [seamA, seamB] = [seamA.filter((h) => !drop.a.has(h)), seamB.filter((h) => !drop.b.has(h))]; ({ partners, lonelyA, lonelyB } = pair());
    }
    for (const p of lonelyA.length > 0 && lonelyB.length > 0 ? pairAcrossTwoBands(a, lonelyA, b, lonelyB, tol) : []) {
        partners.push({ ...p, curve: p.a.curve });
        [lonelyA, lonelyB] = [lonelyA.filter((x) => x !== p.a), lonelyB.filter((x) => x !== p.b)];
    }
    // Wires on one operand only, at a point the solids touch: not a cut (`dropTouchWires`); or copies of a paired cut (`dropPairedCopies`).
    if (dropTouchWires(a, lonelyA, lonelyB, testB.on, tol) + dropTouchWires(b, lonelyB, lonelyA, testA.on, tol) + dropCopies() > 0) [lonelyA, lonelyB] = [lonelyA.filter((h) => a.halfEdges.get(h.id) === h), lonelyB.filter((h) => b.halfEdges.get(h.id) === h)];
    if (lonelyA.length + lonelyB.length === 0 && wireEndsOntoCorners(a, b, partners, tol) > 0) ({ partners, lonelyA, lonelyB } = reseam()); // a cut that stops short of a corner on one operand only
    if (lonelyA.length + lonelyB.length === 0 && foldTwinHairs(a, b, partners, tol) > 0) ({ partners, lonelyA, lonelyB } = pair()); // a cut beside a tolerant edge, on both (`TwinHairFaces.ts`)
    if (lonelyA.length > 0 && lonelyB.length > 0 && contractTangentCorners(a, b, partners, { a: lonelyA, b: lonelyB }, tol, { a: testA.on, b: testB.on }, true) > 0) { memoA.clear(); memoB.clear(); ({ partners, lonelyA, lonelyB } = reseam()); } // a tangent crossing solved once on each operand, apart
    const edgeTouches = edgeLineContacts(a, lonelyA, b, lonelyB, tol); // Edges of one solid the other only touches along (`edgeLineContacts`).
    if (edgeTouches.length === 0 && (lonelyA.length > 0 || lonelyB.length > 0)) {
        const at = (h: HalfEdge) => `${h.curve.type} ${originOf(h).position.toArray().map((x) => x.toFixed(4))} → ${h.vertex.position.toArray().map((x) => x.toFixed(4))}`;
        return refuse(seamsOnlyTouch(lonelyA, lonelyB, testB.on, tol, a) || seamsOnlyTouch(lonelyB, lonelyA, testA.on, tol, b) ? 'point-touch' : 'unpartnered', /* internal */ `Seam edges with no partner: A ${lonelyA.length} [${lonelyA.slice(0, 4).map(at).join('; ')}], B ${lonelyB.length} [${lonelyB.slice(0, 4).map(at).join('; ')}].`);
    }
    // 4e. A line one solid touches the inside of the other's face along, left there as a loose wire: a contact.
    const lines = takeLineContacts(a, b, partners, tol); if (typeof lines !== 'string') partners = lines.partners;

    // 5. Both operands still valid closed shells. Without the sign, so
    // rule 10 (the volume's sign, measured on a tessellation for a curved shell) is not run: cutting faces along curves does not
    // turn a shell over, the caller has checked each operand's sign on the way in (`prepareExactBoolean`), and the result is
    // measured again after the sew. A seam vertex is judged with its partner's tube as well as its own (`lendSeamTubes`).
    const lent = lendSeamTubes(a, b, partners);
    seamEndsOntoBands(partners, lent.a, lent.b); // 4b. Charted seams onto their vertices, in the bands just lent.
    conicSeamEndsOntoVertices(a, b, partners, tol); // 4c. Vertices onto their conic seams' ends.
    // 4d. Bézier ends onto their vertices; a seam keeps its own edge's curve.
    if (seatBezierEnds(a, tol) + seatBezierEnds(b, tol) > 0) for (const p of partners) p.curve = p.a.curve;
    for (const [name, mesh, lentVertexTubes] of [['A', a, lent.a], ['B', b, lent.b]] as const) {
        dropStaleTrims(mesh); // the operands came in with none: a corner above was moved off one
        const errs = validateMesh(mesh, undefined, { expectClosed: !(opts.openA && name === 'A'), lentVertexTubes });
        if (errs.length > 0) {
            const why = `Operand ${name} after the imprint: ${errs.slice(0, 3).map(String).join('; ')}`;
            return refuse(failsOnlyOverCap(mesh, errs) ? 'tolerance-over-cap' : 'invalid', why);
        }
    }

    const across = new Map<HalfEdge, HalfEdge>();
    for (const p of partners) {
        for (const [x, y] of [[p.a, p.b], [p.a.twin!, p.b], [p.b, p.a], [p.b.twin!, p.a]] as const) across.set(x, y);
    }
    // ADR-309 D1: each cut's vertex and the other operand's point it was made at, where both are still there.
    const live = (m: HalfEdgeMesh, v: Vertex) => m.vertices.get(v.id) === v, apart = endsMatchedApart(partners, tol);
    const cuts = [...cutsA, ...cutsB.map(([x, y]): [Vertex, Vertex] => [y, x])].filter(([x, y]) => live(a, x) && live(b, y) && !apart(x, y)).map(([x, y]) => ({ a: x.id, b: y.id }));
    return { kind: 'imprinted', a, b, partners, partnerOf: (h) => across.get(h) ?? null, lineContacts: [...edgeTouches, ...(typeof lines === 'string' ? [] : lines.contacts)], tol, stats, cuts, record };
}

// ─── Classification (ADR-118 D2 step 2) ──────────────────────────────

/**
 * Where a piece lies against the other operand. `sense` is set for `on`:
 * `same` when both solids lie on the same side of the shared surface.
 * @internal
 */
export interface PieceClassification {
    face: Face;
    side: SolidSide;
    sense?: 'same' | 'opposed';
    /**
     * The interior sample point that stood for the piece: its own, or
     * (ADR-118 slice 5) that of the piece that stood for its seam-bounded
     * region, which has the same side.
     */
    point: Vector3;
}

/** @internal */
export type PieceClassifyRefusal = 'no-interior' | 'face-unresolved' | 'no-clean-ray' | 'empty-shell' | 'on-sense-unresolved' | 'seams-do-not-divide';

/** @internal */
export type PieceClassifyResult =
    | { kind: 'classified'; a: PieceClassification[]; b: PieceClassification[] }
    | { kind: 'refused'; reason: PieceClassifyRefusal; message: string; face: Face };

/**
 * The pieces of `own` in connected regions bounded only by seam edges
 * (ADR-118 slice 5): two pieces across an edge that is not a seam are in
 * one region. Such an edge's interior does not meet the other solid's
 * boundary (every edge of `own` lying on it is a seam), so it lies wholly
 * inside or wholly outside the other solid, and so do the pieces on both
 * sides of it near it; a piece does not cross the other's boundary (the
 * imprint cut it there), so all of it is on that side. Every piece of a
 * region therefore has the same in / out classification. A piece `on` the
 * other solid is bounded by seams only (its edges lie on the other's
 * boundary), so it is a region of its own and keeps its own sense.
 * Regions in the order of their first face; faces in iteration order.
 */
function seamBoundedRegions(own: HalfEdgeMesh, isSeam: (h: HalfEdge) => boolean): Face[][] {
    const regionOf = new Map<Face, Face[]>();
    const out: Face[][] = [];
    for (const start of own.faces.values()) {
        if (regionOf.has(start)) continue;
        const region: Face[] = [];
        const stack: Face[] = [start];
        regionOf.set(start, region);
        while (stack.length > 0) {
            const f = stack.pop()!;
            region.push(f);
            for (const head of [f.outerLoop, ...f.innerLoops]) {
                let h = head;
                for (let i = 0; h && i < own.halfEdges.size; i++) {
                    const across = h.twin?.face ?? null;
                    if (across && !regionOf.has(across) && !isSeam(h)) {
                        regionOf.set(across, region);
                        stack.push(across);
                    }
                    h = h.next;
                    if (h === head) break;
                }
            }
        }
        out.push(region);
    }
    // Faces in the mesh's own order within each region (deterministic, whatever the walk).
    const order = new Map([...own.faces.values()].map((f, i) => [f, i] as const));
    for (const r of out) r.sort((x, y) => order.get(x)! - order.get(y)!);
    return out;
}

/**
 * How costly a piece is to sample, lowest first: a flat face before a
 * curved one, and a face whose trim reads a sampled loop piece (a
 * `surface-intersection` or `patch-intersection` edge, or a rail-pair
 * band's rails, read by evaluation) after one whose trim is in closed
 * form; then fewer loop pieces. `Infinity` when the face cannot be read.
 */
function sampleCost(mesh: HalfEdgeMesh, face: Face): number {
    let m: ReturnType<typeof faceModel>;
    try {
        m = cachedFaceModel(face, { faces: mesh.faces }, faceModel);
    } catch {
        return Infinity;
    }
    if (typeof m === 'string') return Infinity;
    let pieces = 0, sampled = false;
    for (const l of [m.region.outer, ...m.region.holes]) {
        if (!l || l.kind !== 'path') continue;
        pieces += l.pieces.length;
        if (l.pieces.some((p) => p.kind === 'fn')) sampled = true;
    }
    return (sampled ? 2 : 0) + (m.space === 'plane' ? 0 : 1) + pieces / (pieces + 1);
}

/** Classify one piece by its own sample (and its own sense when `on`). */
function classifyPiece(
    own: HalfEdgeMesh, other: HalfEdgeMesh, face: Face, classify: Classify,
): PieceClassification | Extract<PieceClassifyResult, { kind: 'refused' }> {
    const s = interiorSamplePoint(face, { faces: own.faces });
    if (s.kind === 'refused') return { kind: 'refused', reason: s.reason, message: s.message, face };
    const c = classify(other, s.point);
    if (c.kind === 'refused') return { kind: 'refused', reason: c.reason, message: c.message, face };
    const loose = c.side === 'on' ? 0 : onWithinTolerance(own, other, face, s.point, classify) || onWithinWeld(own, other, face, s, classify);
    if (c.side !== 'on' && !loose) return { face, side: c.side, point: s.point };
    // The sample only touches the other solid (on an edge of it, or on a line where the piece is tangent to it): the piece is on the side the other keeps there.
    const touch = c.side === 'on' ? touchSide(own, other, face, s.point, s.at, s.clearance, classify) : null;
    if (touch) return { face, side: touch, point: s.point };
    const sense = onSense(own, other, face, s.point, s.at, Math.max(s.clearance, 4 * loose), classify);
    if (!sense) return { kind: 'refused', reason: 'on-sense-unresolved', message: sentences(say('on-sense-unresolved')), face };
    return { face, side: 'on', sense, point: s.point };
}

const isRefusal = (
    x: PieceClassification | Extract<PieceClassifyResult, { kind: 'refused' }>,
): x is Extract<PieceClassifyResult, { kind: 'refused' }> => 'kind' in x && x.kind === 'refused';

function classifySide(
    own: HalfEdgeMesh, other: HalfEdgeMesh, isSeam: (h: HalfEdge) => boolean, classify: Classify,
): PieceClassification[] | Extract<PieceClassifyResult, { kind: 'refused' }> {
    const byFace = new Map<Face, PieceClassification>();
    for (const region of seamBoundedRegions(own, isSeam)) {
        if (region.length === 1) {
            const c = classifyPiece(own, other, region[0], classify);
            if (isRefusal(c)) return c;
            byFace.set(region[0], c);
            continue;
        }
        // One sample stands for the region: its cheapest piece that has
        // one (a sliver beside it no longer needs its own).
        const ranked = region
            .map((f, i) => ({ f, i, cost: sampleCost(own, f) }))
            .sort((x, y) => x.cost - y.cost || x.i - y.i);
        // A piece the solver cannot read refuses the Boolean, as before.
        for (const { f, cost } of ranked) {
            if (cost !== Infinity) continue;
            const c = classifyPiece(own, other, f, classify);
            if (isRefusal(c)) return c;
        }
        let first: Extract<PieceClassifyResult, { kind: 'refused' }> | null = null;
        let rep: PieceClassification | null = null;
        for (const { f } of ranked) {
            const s = interiorSamplePoint(f, { faces: own.faces });
            if (s.kind === 'refused') {
                first ??= { kind: 'refused', reason: s.reason, message: s.message, face: f };
                continue;
            }
            const c = classify(other, s.point);
            if (c.kind === 'refused') return { kind: 'refused', reason: c.reason, message: c.message, face: f };
            // ADR-309 D1: the sample is asked "on the other solid?" as a lone piece's is (`classifyPiece`), tolerances included.
            const loose = c.side !== 'on' && (onWithinTolerance(own, other, f, s.point, classify) || onWithinWeld(own, other, f, s, classify)) > 0;
            rep = { face: f, side: loose && regionReadsOn(region, (g) => classifyPiece(own, other, g, classify), c.side) ? 'on' : c.side, point: s.point };
            break;
        }
        if (!rep) return first!;
        const leak = rep.side === 'on' ? null : splitRegionPiece(own, other, region, rep, isSeam, classify);
        if (leak) return leak;
        if (rep.side === 'on') {
            // Not expected (an `on` piece is bounded by seams), but not
            // assumed either: every piece of the region on its own.
            for (const f of region) {
                const c = classifyPiece(own, other, f, classify);
                if (isRefusal(c)) return c;
                byFace.set(f, c);
            }
            continue;
        }
        for (const f of region) byFace.set(f, { face: f, side: rep.side, point: rep.point });
    }
    return [...own.faces.values()].map((f) => byFace.get(f)!);
}

/**
 * The check behind one sample per region: a region is bounded by seams,
 * so where a seam has the region on both sides, the pieces beside it were
 * joined round some other way, and that way must not cross the other
 * solid. It does when the other solid crosses a face of `own` narrower
 * than the imprint's tolerance, which is never cut (a torus face pushed
 * in 2.5e-6, a step the other torus crosses: the step joins the pieces
 * inside the other torus to those outside, and every piece read as
 * outside; the revolve-push soak, seed 14). Each piece beside such
 * a seam is classified on its own (a seam that only touches, as a
 * cylinder lying on a box's face, has the same side on both sides); a
 * piece on the other side of the region's sample refuses
 * (`seams-do-not-divide`), as the cut cannot be decided at the solids'
 * tolerance. Null when every such piece agrees.
 */
function splitRegionPiece(
    own: HalfEdgeMesh, other: HalfEdgeMesh, region: readonly Face[], rep: PieceClassification,
    isSeam: (h: HalfEdge) => boolean, classify: Classify,
): Extract<PieceClassifyResult, { kind: 'refused' }> | null {
    if (region.length < 2) return null;
    const inRegion = new Set(region);
    const beside = new Set<Face>();
    for (const f of region) {
        for (const head of [f.outerLoop, ...f.innerLoops]) {
            let h = head;
            for (let i = 0; h && i < own.halfEdges.size; i++) {
                const across = h.twin?.face ?? null;
                if (across && across !== f && inRegion.has(across) && isSeam(h)) beside.add(f);
                h = h.next;
                if (h === head) break;
            }
        }
    }
    beside.delete(rep.face);
    for (const f of region) {
        if (!beside.has(f)) continue;
        const s = interiorSamplePoint(f, { faces: own.faces });
        if (s.kind === 'refused') continue;
        const c = classify(other, s.point);
        if (c.kind === 'refused' || c.side === 'on' || c.side === rep.side) continue;
        return {
            kind: 'refused', reason: 'seams-do-not-divide', face: f,
            message: sentences(say('seams-do-not-divide', { side: c.side })),
        };
    }
    return null;
}

/**
 * Classify every piece of both cut operands against the other (ADR-118
 * D2 step 2; see the module doc). Refuses, naming the piece, when a piece
 * has no interior point, a point cannot be classified, or an `on`
 * piece's sense cannot be read. `readA` reads points against A (`sheetClassifier`).
 * @internal
 */
export function classifyImprintedPieces(r: Extract<SolidImprintResult, { kind: 'imprinted' }>, readA = shellClassifier): PieceClassifyResult {
    const lineEdges = new Set(r.lineContacts.flatMap((c) => [c.a, c.b]).flatMap((s) => ('edge' in s ? [s.edge, s.edge.twin] : [])));
    const isSeam = (h: HalfEdge) => r.partnerOf(h) !== null || (h.twin !== null && r.partnerOf(h.twin) !== null) || lineEdges.has(h);
    // Each operand stands still while the pieces are classified: its faces are read once, for every point asked of it.
    const held = new Map<HalfEdgeMesh, (p: Vector3) => SolidClassification>();
    // Both read 'on' within the band of the smaller operand (ADR-083 D2, a
    // ceiling): a 1 mm pin's wall 0.5 mm under a 10 km slab's top is in it,
    // not on it, as it is beside a 1 m slab.
    const scaleCap = Math.min(shapeSpan([r.a]) || Infinity, shapeSpan([r.b]) || Infinity);
    const classify: Classify = (mesh, p) => {
        let c = held.get(mesh);
        if (!c) { c = (mesh === r.a ? readA : shellClassifier)(mesh, { scaleCap }, true); held.set(mesh, c); }
        return c(p);
    };
    classify.weld = weldOnTest(r.tol, r.record);
    // Models held: dropped for room and read again on every ray otherwise (ABC 00067941, a thread's side: 328 s, held 19).
    const [ca, cb] = holdingFaceModels(() => { const first = classifySide(r.a, r.b, isSeam, classify); return [first, Array.isArray(first) ? classifySide(r.b, r.a, isSeam, classify) : first]; });
    if (!Array.isArray(ca)) return ca;
    if (!Array.isArray(cb)) return cb;
    adoptCoincidentOn(r.a, r.b, ca, cb, r.partnerOf);
    return { kind: 'classified', a: ca, b: cb };
}
