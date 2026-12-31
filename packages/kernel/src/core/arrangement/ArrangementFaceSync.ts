/**
 * ArrangementFaceSync — the ADR-080 D4 sync contract. Phase 1 scope:
 * the z=0 free-drawing sketch plane. Phase 2 (first slice): coplanar
 * face clusters on solids (see the "Phase 2" section below and
 * `PlanarClusters.ts` for cluster identification).
 *
 * # The contract (ADR-080 D4)
 *
 * The arrangement is the AUTHORITY for planar face-hood; the half-edge
 * mesh remains the REPRESENTATION. A line tool draw or an eraser delete
 * that is entirely z=0-planar routes through here: the mutation is
 * applied to a 2D
 * arrangement of the plane's segments, the before/after cell-diff is
 * computed, and the mesh is reconciled to the derived cell set —
 * cells created ⇒ faces created, cells killed ⇒ faces killed,
 * surviving cells keep their `Face` OBJECT (stable identity via the
 * spike's mutual-containment cell matching), so color / semanticType /
 * ADR-010 attributes survive edits that don't destroy the region.
 * `detectFace` never runs on this path; face splitting and merging are
 * not operations but consequences, so they cannot disagree.
 *
 * # Statelessness (the ADR's open-question-4 answer, taken fully)
 *
 * The sync holds NO persistent arrangement. Every routed mutation
 * (1) REBUILDS the arrangement from the mesh's current z=0 geometry
 * (Phase 0 measured 0.7 ms at realistic sketch sizes), (2) applies the
 * mutation, (3) reconciles. This makes undo trivial — `SnapshotCommand`
 * restores the mesh and the next mutation adopts whatever it finds —
 * and it makes desync structurally impossible: legacy-path mutations,
 * deserialization, and tool bypasses all just become part of the next
 * adoption. Incremental arrangements with staleness tracking are a
 * Phase 2 perf option, not a Phase 1 correctness need.
 *
 * # Reconciliation shape
 *
 * Rather than emitting an imperative Euler-op script against threading
 * that legacy code maintains, the reconciliation applies the diff
 * declaratively — the observable result is exactly the minimal
 * MEF/KEF/MEV/KEV script's (same faces created/killed, same surviving
 * identities, Euler–Poincaré preserved after every sync), with the
 * plane's `.next`/`.prev` threading mirrored VERBATIM from the
 * arrangement's dart cycles. The arrangement's DCEL — built on exact
 * predicates — is thereby the authority for the plane's threading too,
 * so the mesh's face loops on the plane are correct by construction
 * (no dependence on `sortEdgesAtVertex`'s event-order-sensitive fan
 * sorting, the root of the Phase 0 divergence findings).
 *
 * Kernel conventions mirrored 1:1 so every downstream consumer
 * (validator, renderer, eraser, Path Y label readers) sees ordinary
 * kernel state:
 *  - bounded CCW cell ⇒ `Face` with the cell's outer cycle as the
 *    threaded outer loop; surface via the `detectFace` polarity
 *    (`makeQuadRuledSurface` for rulable 4-loops, else planar);
 *  - CW hole contour ⇒ `face.innerLoops` entry with `face` set along
 *    the loop (the H2 `punchHole` representation);
 *  - slit excursion in a cycle (dart + its reverse in the same cycle)
 *    ⇒ a wire (`face = null` on both halves, detached: ADR-109 phase 4,
 *    which retired ADR-058 Path Y's threaded, labeled slit), and an
 *    island a bridge excursion reached ⇒ an inner loop of the face;
 *  - zero-area detached wire trees inside a cell ⇒ plain wires
 *    (`face = null`), matching the legacy path for floating wires.
 *
 * # Eligibility (safe-side gating — OFF-plane input never routes here)
 *
 * A mutation routes through the sync only when the WHOLE plane graph is
 * "pure": every mesh edge with both endpoints on z=0 (scale-relative
 * tolerance, consistent with the spike's welding form: `WELD_REL ×`
 * model diagonal) is a straight line edge, no z=0 vertex carries an
 * off-plane edge (a cuboid base is NOT a sketch), no off-plane edge
 * pierces the drawn segment, and the mesh's plane wireframe corresponds
 * 1:1 to its own arrangement rebuild (noded, welded). Anything else
 * falls back to the legacy path unchanged — flag ON never degrades
 * off-plane behavior, and flag OFF is byte-identical everywhere.
 *
 * # Where the parts live (plan 080 A4)
 *
 * This file is the draw router: the entry points, `drawPlainLine`, and the
 * routes that call back into the router (reorientation, crossing splits,
 * the wire-plane and two-plane routes). The rest, by job:
 * `SketchPlaneDraw.ts` and `ClusterSync.ts` (the plane and cluster
 * routes), `ArrangementErase.ts`, `ClusterAdoption.ts` (reading a plane
 * into an arrangement), `EntangledSyncPlan.ts`, `LoopFill.ts`, and
 * `ArrangementSync.ts` (the sync core every route shares).
 */
import { drawWithLiftedFeet } from './LiftedFeet';
import { say, sentences } from '../messages/say';
import { tallyEngine } from './EngineTally';
import { removeEnclosedFaces } from '../half-edge/EnclosedFace';
import { pairClosedShell } from '../half-edge/ClosedShellPairs';
import { newDrawSession, type DrawSession } from './DrawSession';
import { coincidesWithEnd, crossingsOnSharedFace, endTouchingFace, resolveCoincidentEndpoints } from '../half-edge/CoincidentVertices';
import { NonManifoldRejection } from '../half-edge/NonManifoldRejection';
import { leavesOnNoFace } from '../half-edge/NonManifoldSanitizer';
import { fillDividedOpenings } from '../half-edge/DividedOpening';
import { closeSheetOnSharedEdges, resolveCoincidentEdgeEndpoints, sheetOnLoop, type SheetOnSharedEdge, type SheetOptions } from '../half-edge/SheetOnSharedEdge';
import { collectVertexRing } from '../half-edge/VertexRing';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { TOLERANCES } from '../math/KernelTolerances';
import { withShellClosure } from '../half-edge/ShellClosure';
import { windFreeFacesAway } from '../half-edge/FreeFaceWinding';
import { planReorientation, reorientSheetsToClose, reorientingMayApply } from '../half-edge/SheetReorientation';
import { tryHostArrangementDraw } from './HostArrangementDraw';
import { CHECK_LOCAL_READS, boxAround, halfEdgesNearBox } from '../half-edge/LocalReach';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { segmentLiesInFlatFace } from '../half-edge/HoleBridge';
import { drawFilledFromArrangement, registerPlanarLoopFill, withoutPlanarFaceDetection } from '../half-edge/FaceDetection';
import { activeWeldTolerance } from '../half-edge/Cutter';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { Arrangement2D } from './Arrangement2D';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { arcAtPartedCorner, arcEndsOnOneFace, cornerOnSideEnds } from '../half-edge/PartedCornerEnds';
import { SKETCH_FRAME } from './CurveFrame';
import { curvedArrangementReady } from './Curve2D';
import { makeBezierEdgeWithCrossings } from '../half-edge/BezierCrossings';
import type { BezierKindCurve } from '../half-edge/CurvedEdgeGeometry';
import { edgeStoresRadialRing, facesAroundEdge, halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { buildPlaneFrame, faceContainsInFrame, findSeedFace, planeDistance, projectToPlane, type PlaneFrame } from './PlanarClusters';
import { canonicalizePlaneNormal } from '../math/CanonicalPlaneOrientation';
import { faceMayContainPoint } from '../half-edge/FacePrefilter';
import { enclosingFaceCandidates } from '../half-edge/FaceBoxIndex';
import { facesWithForeignLoopMember, facesWithForeignLoopMemberScan } from '../half-edge/ForeignLoopMembers';
import { TANGENT_PARALLELISM } from '../math/tolerances/shared';
import { intersectLineArc } from '../math/ArcMath';
import { planeTolerance, type Adoption } from './ArrangementSync';
import { adoptSketchPlane } from './ClusterAdoption';
import { cellCutsThroughSolid } from './CrossSection';
import { checkPlainDivide, sharedFlatFaceAreas } from './PlainDivide';
import { tryClusterDraw, tryClusterDrawCurve, tryFaceDraw } from './ClusterSync';
import { fillDrawnLoops, fillLoopInPlane, loopNeedingCorners, noteIfClosing, wirePlaneCandidates } from './LoopFill';
import { probeOnMesh, tryOnMesh } from '../half-edge/LiveSpeculation';
import { tryArrangementDraw, tryArrangementDrawCurve } from './SketchPlaneDraw';
import { resortFreeWireCorner } from '../half-edge/FreeWireCorner';
import { edgeChainAlongSegment } from '../half-edge/EdgeChainAlong';
import { reverseFreeSheet } from '../half-edge/MeshReverse';

// ---------------------------------------------------------------------------
// Public routing entry points
// ---------------------------------------------------------------------------

/**
 * The line tool draw entry point. A segment the arrangement can take (a
 * plane it adopts, a face cluster, another plane its wires lie in) is
 * inserted through the arrangement sync and faces derive from the
 * cell-diff. Otherwise the edges it crosses are split and each piece
 * between crossings is routed again; a piece that crosses nothing is the
 * kernel's own edge (`plainRoute`).
 *
 * Returns the chain of half-edges from `v1` to `v2` (one per crossing
 * span).
 * @internal
 */
export function sketchDrawSegment(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HalfEdge[] {
    return sketchDrawSegmentReport(mesh, v1, v2).drawn;
}

/**
 * {@link sketchDrawSegment}, also reporting the face the draw closed on an
 * edge that already had two faces (joined there as a new use, ADR-110
 * phase 4; a separate sheet with `join: false`, the ruling of
 * 2026-10-14), or `null`.
 * @internal
 */
export function sketchDrawSegmentReport(
    mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, opts: SheetOptions = {},
): { drawn: HalfEdge[]; sheet: SheetOnSharedEdge | null } {
    const corners = new Set<Vertex>();
    const out = closingSheet(mesh, drawSegmentRouted(mesh, v1, v2), opts, corners);
    if (opts.join !== false) out.sheet = closeWithOwnCorners(mesh, out.drawn, opts, corners) ?? out.sheet;
    fillDividedOpenings(mesh, out.drawn, opts);
    // (A face the draw closed on an edge of several uses can enclose one
    // drawn before, a section through a solid: it goes, as it does beside a
    // closing sheet.)
    const faces = new Set(out.drawn.filter((h) => mesh.halfEdges.get(h.id) === h).flatMap((h) => facesAroundEdge(h)));
    let removed = 0;
    for (const f of faces) {
        if (mesh.faces.get(f.id) === f && mesh.getFaceHalfEdges(f).some(edgeStoresRadialRing)) removed += removeEnclosedFaces(mesh, f, corners).length;
    }
    if (removed > 0) out.drawn = out.drawn.filter((h) => mesh.halfEdges.get(h.id) === h);
    fillLoopsAtFreedCorners(mesh, corners);
    if (opts.join !== false) pairClosedShell(mesh, out.sheet ? [out.sheet.face, ...faces] : faces);
    return out;
}

/**
 * A loop drawn while a section lay inside a solid stayed lines where it met
 * the section's corner (a solid's corner then: a loop that touches a solid at
 * a corner stays lines, ADR-110). Once the section is gone, the loops of the
 * wires at its corners are filled (an icosahedron drawn face by face).
 */
function fillLoopsAtFreedCorners(mesh: HalfEdgeMesh, corners: ReadonlySet<Vertex>): void {
    if (corners.size === 0) return;
    const wires = [...mesh.halfEdges.values()].filter((h) => corners.has(h.vertex) && mesh.vertices.get(h.vertex.id) === h.vertex
        && !h.face && !!h.twin);
    if (wires.length > 0) withShellClosure(mesh, () => fillDrawnLoops(mesh, wires, false, true));
}

function drawSegmentRouted(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HalfEdge[] {
    if (v1 === v2) return [];
    // A shell the draw closes, on any route, is turned right side out.
    const session = newDrawSession();
    const drawn = withShellClosure(mesh, () => {
        const out = drawSegmentOnRoute(mesh, v1, v2, session);
        windFreeFacesAway(mesh, out);
        return out;
    });
    tallyEngine(session.plainDraws > 0 ? 'draw:plain' : 'draw:routed');
    // A plane's route orders a corner's wires in its own plane; a corner
    // whose wires are not in one plane is ordered round its cone.
    for (const h of drawn) {
        for (const v of [h.vertex, h.twin?.vertex]) if (v && mesh.vertices.get(v.id) === v) resortFreeWireCorner(mesh, v);
    }
    return drawn;
}

function drawSegmentOnRoute(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, session: DrawSession): HalfEdge[] {
    // ADR-108 K9 row 4 — two shells may hold vertices at one position;
    // every route draws between the pair that can carry the line.
    [v1, v2] = resolveCoincidentEndpoints(mesh, v1, v2);
    // Decision 2026-10-14 — and a point split on an edge a sheet
    // shares with a solid goes to the one whose face holds the line.
    [v1, v2] = resolveCoincidentEdgeEndpoints(mesh, v1, v2);
    // And a corner of one sheet lying inside a side of another, parted
    // there, goes to a point split on that side when the line is the face's.
    [v1, v2] = cornerOnSideEnds(mesh, v1, v2);
    const routed = tryArrangementDraw(mesh, v1, v2);
    if (routed !== null) return routed;
    // ADR-080 Phase 2 (first slice): a draw that lands inside a
    // coplanar face cluster on a solid routes through the same D4
    // sync against the cluster's plane arrangement. `null` → not
    // this substrate's case → legacy path unchanged.
    // Not where it would cross an arc off the cluster's plane (as below).
    const pierced = arcsCrossedInside(mesh, v1, v2);
    const pastArc = pierced.length > 0 && crossesArcOff(pierced, seedNormal(mesh, v1, v2));
    const clusterRouted = pastArc ? null : tryClusterDraw(mesh, v1, v2);
    if (clusterRouted !== null) return clusterRouted;
    // ADR-080 Phase 3 ("every plane", decision 2026-10-17): a
    // draw among wires in another plane — a wall drawn edge by edge —
    // adopts that plane as a sketch plane.
    const planeRouted = tryWirePlaneDraw(mesh, v1, v2);
    if (planeRouted !== null) {
        // A piece another edge meets at each end, which the plane's sync left
        // open on both sides: another plane may hold a loop it closes.
        const open = planeRouted.filter((h) => !h.face && !h.twin?.face && h.rotationNext !== h && h.twin?.rotationNext !== h.twin);
        if (open.length > 0) fillDrawnLoops(mesh, open);
        return planeRouted;
    }
    // A line that divides a face together with the foot of a sheet standing
    // in it: the sheet lifted off, the face divided, the sheet set back.
    const lifted = drawWithLiftedFeet(mesh, v1, v2, (m, a, b) => drawSegmentOnRoute(m, a, b, newDrawSession()));
    if (lifted !== null) return lifted;
    // Last, the plane with no face where one would need a half that a
    // face off the plane has: wires, made a sheet by `closingSheet`.
    const routedVoid = tryArrangementDraw(mesh, v1, v2, SKETCH_FRAME, false, true) ?? tryWirePlaneDraw(mesh, v1, v2, true);
    if (routedVoid !== null) return routedVoid;
    // A vertex lying on the segment (the foot of a wall standing on
    // the plane, which the plane sees only as an anchor): the draw is
    // two draws, through it, as the kernel's cutter welds it. So is an
    // edge it crosses in space, split there, when every piece then takes
    // a route. A segment the mesh already holds as edges end to end is
    // those edges: split at a vertex on it, it could pass through another
    // shell's corner there and join the shells with wires beside them.
    const along = edgeChainAlongSegment(mesh, v1, v2);
    if (along) return along;
    const through =vertexOnSegment(mesh, v1, v2) ?? (crossingSplitRoutes(mesh, v1, v2, session) ? splitEdgeCrossingSegment(mesh, v1, v2) : null);
    if (through) {
        const first = drawSegmentOnRoute(mesh, v1, through, session);
        return [...first, ...drawSegmentOnRoute(mesh, liveEndAt(mesh, through, first), v2, session)];
    }
    // A loop the segment closes that a sheet's winding or a provisional
    // lid blocks: the sheet turned over, or the lid taken out, as the
    // kernel's cutter does before face detection (`SheetReorientation`).
    // Both ends inside a curved wall: the wall's own (u, v) arrangement.
    const onWall = tryHostArrangementDraw(mesh, v1, v2);
    if (onWall) return onWall;
    const reoriented = routeAfterReorienting(mesh, v1, v2, session);
    if (reoriented) return reoriented;
    // Last, the loops beside a lid (the last edge of an octahedron drawn
    // middle square first): wires, made sheets by
    // `closingSheet`, the lid kept.
    const besideLids = tryArrangementDraw(mesh, v1, v2, SKETCH_FRAME, false, 'besideLids') ?? tryWirePlaneDraw(mesh, v1, v2, 'besideLids');
    if (besideLids !== null) return besideLids;
    const inFace = pastArc ? null : tryFaceDraw(mesh, v1, v2);
    if (inFace !== null) return inFace;
    session.plainDraws++;
    return plainRoute.draw(mesh, v1, v2, session);
}

/**
 * The vertex the second half of a draw split at `through` starts from.
 * The first half may have moved its end off `through`: a point splitting
 * an edge a sheet shares with a solid is healed away and split on the
 * other edge instead (`resolveCoincidentEdgeEndpoints`), so `through` is
 * gone and the drawn half ends at its replacement, at the same point.
 */
function liveEndAt(mesh: HalfEdgeMesh, through: Vertex, drawn: readonly HalfEdge[]): Vertex {
    if (mesh.vertices.get(through.id) === through) return through;
    const tol = activeWeldTolerance();
    for (const h of drawn) {
        for (const v of [h.vertex, h.twin?.vertex]) {
            if (v && mesh.vertices.get(v.id) === v && v.position.distanceTo(through.position) <= tol) return v;
        }
    }
    return through;
}

/**
 * A straight draw no arrangement route took that left a face's loop
 * holding a half-edge of another face (validator rule 3). The draw is
 * refused and its command rolls the mesh back: what the production
 * postcondition gate already does to it, said where it happens (ADR-080
 * W23, decision "Teach, then refuse", 2026-10-21). A draw verb returns it
 * as its typed refusal `edge-unplaceable` (`reason`), not as a throw: a
 * segment from one solid to another lying in a face of each, along the
 * line where the faces of two overlapping solids cross, is one.
 * @internal
 */
export class DrawRejection extends Error {
    /** The draw verbs' refusal code (`verbCodes.ts`). */
    readonly reason = 'edge-unplaceable';
    /** What the cutter left: the face whose loop holds another face's half-edge. */
    readonly detail: string;
    constructor(detail: string) {
        super(sentences(say('edge-unplaceable')));
        this.name = 'DrawRejection';
        this.detail = /* internal */ `draw refused: ${detail}`;
    }
}

/**
 * Is `v` another vertex within the weld tolerance of an end of the line
 * `a b`? It is not a crossing: the piece from that end to it is shorter
 * than the tolerance, and the piece from it on is the whole line again,
 * which finds the end as its own crossing (a draw that recursed without
 * end between two shells' corners 7e-12 apart, fuzz hunt 7d1ad5a6a1).
 */
function weldsToEnd(v: Vertex, a: Vertex, b: Vertex): boolean {
    if (v === a || v === b) return false;
    const tol = activeWeldTolerance();
    return v.position.distanceTo(a.position) <= tol || v.position.distanceTo(b.position) <= tol;
}

/**
 * A draw no route takes (ADR-080 W23): the edges it crosses are split
 * where it crosses them and each piece is drawn on a route again; a piece
 * that crosses nothing and no route takes is a plain line, one kernel edge
 * with its planar face detection off. A flat loop the line closes is filled
 * from the arrangement of a plane it lies in ({@link fillDrawnLoops}), or
 * left as lines; a loop that is not flat is still detected (an n-gon that
 * folds, ADR-003). A line across a curved face divides it here; one across
 * a flat face does only where no route may rewrite the face
 * (`PlainDivide.ts`, which checks the parts under vitest).
 */
function drawPlainLine(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, session: DrawSession = newDrawSession()): HalfEdge[] {
    const before = foreignLoopFaces(mesh);
    const crossings = crossingsOnSharedFace(
        mesh, v1, v2,
        mesh.splitEdgesBySegment(v1.position, v2.position).filter((v) => !coincidesWithEnd(v, v1, v2) && !weldsToEnd(v, v1, v2)),
    ).filter((v) => v !== v1 && v !== v2);
    let drawn: HalfEdge[];
    if (crossings.length > 0) {
        drawn = [];
        // A piece's route may weld or merge a vertex of the chain: each
        // piece starts where the last one ended, and goes to the vertex now
        // at the next crossing.
        let last = v1;
        for (const at of [...crossings, v2]) {
            const next = mesh.vertices.get(at.id) === at ? at : mesh.findVertexAt(at.position) ?? at;
            if (next === last) continue;
            const piece = drawSegmentOnRoute(mesh, last, next, session);
            drawn.push(...piece);
            last = piece.length > 0 ? piece[piece.length - 1].vertex : next;
        }
    } else {
        // (`allowDigon`: beside a curved edge between the same ends.)
        const shared = CHECK_LOCAL_READS ? sharedFlatFaceAreas(mesh, v1, v2) : null;
        drawn = withoutPlanarFaceDetection(() => [plainEdge(mesh, v1, v2)]);
        if (shared) checkPlainDivide(mesh, drawn[0], shared);
        fillDrawnLoops(mesh, drawn);
    }
    if ([...foreignLoopFaces(mesh)].some((id) => !before.has(id))) {
        // Named as a walk of every face finds it first.
        for (const id of facesWithForeignLoopMemberScan(mesh)) {
            if (!before.has(id)) throw new DrawRejection(/* internal */ `face ${id}'s loop holds another face's half-edge`);
        }
    }
    return drawn;
}

/**
 * The kernel edge of a plain line. A corner of another sheet that only
 * touches the face the line lies in lends it no vertex. A line that lies on
 * no face at either end is a wire, whatever sheets meet there: the plane
 * fills the loops it closes (`fillDrawnLoops`).
 */
function plainEdge(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HalfEdge {
    try {
        return mesh.makeFaceEdge(v1, v2, false, true);
    } catch (e) {
        if (!(e instanceof NonManifoldRejection)) throw e;
        const touching = endTouchingFace(mesh, v1, v2);
        if (touching) {
            const own = mesh.addVertex(touching.position);
            return mesh.makeFaceEdge(touching === v1 ? own : v1, touching === v2 ? own : v2, false, true);
        }
        if (!leavesOnNoFace(mesh, v1, v2, facesAtCorner(mesh, v1)) || !leavesOnNoFace(mesh, v2, v1, facesAtCorner(mesh, v2))) throw e;
        return mesh.makeFaceEdge(v1, v2, true, true);
    }
}

function facesAtCorner(mesh: HalfEdgeMesh, v: Vertex): Set<Face> {
    return new Set(collectVertexRing(v, mesh.loopWalkBound(), 'arrangementFaceSync/plainEdge').flatMap((h) => (h.face ? [h.face] : [])));
}

registerPlanarLoopFill(fillDrawnLoops);

/**
 * The faces with a loop (outer or inner) holding a half-edge whose face is
 * not the face, kept from the change journal (`ForeignLoopMembers.ts`).
 */
function foreignLoopFaces(mesh: HalfEdgeMesh): Set<string> {
    const out = facesWithForeignLoopMember(mesh);
    if (CHECK_LOCAL_READS) {
        const whole = facesWithForeignLoopMemberScan(mesh);
        if (whole.size !== out.size || [...whole].some((id) => !out.has(id))) {
            throw new Error('facesWithForeignLoopMember: the kept walks and the whole mesh disagree');
        }
    }
    return out;
}

/**
 * The draw routed after the free sheets that block the shortest flat loop
 * through it are turned over (`planReorientation`, the kernel's own plan: a
 * box's top drawn the same way round as its floor). The plan is read off
 * the mesh holding the segment as a bare edge, then rolled back; it is
 * applied and the segment routed, and kept only when that routes with no
 * plain line and puts a face beside the segment (`tryOnMesh`). `null`, the
 * mesh as it was, otherwise.
 */
function routeAfterReorienting(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, session: DrawSession): HalfEdge[] | null {
    if (session.reorienting || !reorientingMayApply(mesh, v1, v2)) return null;
    // A plan that changes nothing needs no edit to read it off.
    const plan = probeOnMesh(mesh, [v1, v2], (m, [w1, w2]) => planReorientation(m, m.makeFaceEdge(w1, w2, true)));
    if (!plan || plan.sheets.length === 0) return null;
    const sheetIds = plan.sheets.map((f) => f.id);
    return tryOnMesh(mesh, [v1, v2], (m, [w1, w2]) => {
        for (const id of sheetIds) {
            const f = m.faces.get(id);
            if (!f || !reverseFreeSheet(m, f)) return null;
        }
        const drawnBefore = session.plainDraws;
        session.reorienting = true;
        try {
            const drawn = drawSegmentOnRoute(m, w1, w2, session);
            const he = m.findHalfEdge(w1, w2);
            return session.plainDraws === drawnBefore && he && (he.face || he.twin!.face) ? drawn : null;
        } finally {
            session.reorienting = false;
            session.plainDraws = drawnBefore;
        }
    });
}

/**
 * The draw no route takes, behind an object so a test can spy on it to pin
 * a draw as declined, or routed (ADR-080 W23).
 * @internal
 */
export const plainRoute: { draw: (mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, session?: DrawSession) => HalfEdge[] } = { draw: drawPlainLine };

/**
 * Whether splitting the edge the segment crosses in space
 * ({@link splitEdgeCrossingSegment}) lets every piece of the draw take a
 * route, tried on the mesh and rolled back. A piece that would be drawn as a
 * plain line, starting from the split point, is left to `drawPlainLine`
 * whole, as before (it threads the split point itself).
 */
function crossingSplitRoutes(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, session: DrawSession): boolean {
    // Most draws cross no edge in space: say so before copying the mesh.
    if (!edgeCrossingSegment(mesh, v1, v2)) return false;
    const before = session.plainDraws;
    const routed = probeOnMesh(mesh, [v1, v2], (m, [c1, c2]) => {
        const at = splitEdgeCrossingSegment(m, c1, c2);
        if (!at) return null;
        drawSegmentOnRoute(m, c1, at, session);
        drawSegmentOnRoute(m, at, c2, session);
        return session.plainDraws === before;
    });
    session.plainDraws = before;
    return routed === true;
}

/**
 * A straight edge the segment `v1 v2` crosses in space, inside both: it
 * is split there, as the kernel's cutter splits it, and the new vertex is
 * returned (the draw then goes through it). `null` when there is none.
 */
function splitEdgeCrossingSegment(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): Vertex | null {
    const best = edgeCrossingSegment(mesh, v1, v2);
    return best ? mesh.splitEdge(best.he, best.at) : null;
}

/**
 * The straight edge {@link splitEdgeCrossingSegment} splits and the point
 * where, the mesh untouched; `null` when there is none. The face-plane
 * test runs only on an edge the segment crosses: it is the costly one.
 */
function edgeCrossingSegment(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): { he: HalfEdge; at: Vector3 } | null {
    const tol = activeWeldTolerance();
    if (v1.position.distanceTo(v2.position) <= 2 * tol) return null;
    // Through the spatial index: an edge crossing the segment passes
    // within `tol` of it, so in a cell its box (grown by `tol`) meets.
    const { min, max } = boxAround([v1.position, v2.position], tol);
    const near = halfEdgesNearBox(mesh, min, max);
    const found = edgeCrossingSegmentAmong(mesh, v1, v2, tol, near ?? mesh.halfEdges.values());
    if (near && CHECK_LOCAL_READS) {
        const whole = edgeCrossingSegmentAmong(mesh, v1, v2, tol, mesh.halfEdges.values());
        if (whole?.he !== found?.he) throw new Error('edgeCrossingSegment: the local read and the whole mesh disagree');
    }
    return found;
}

function edgeCrossingSegmentAmong(
    mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, tol: number, halfEdges: Iterable<HalfEdge>,
): { he: HalfEdge; at: Vector3 } | null {
    const p = v1.position;
    const d = v2.position.clone().sub(p);
    const len = d.length();
    const seen = new Set<string>();
    let best: { he: HalfEdge; at: Vector3; t: number } | null = null;
    const w0 = new Vector3();
    for (const he of halfEdges) {
        if (seen.has(he.id) || !he.twin) continue;
        for (const x of halfEdgesOfEdge(he)) seen.add(x.id);
        if (he.curve.type !== 'line') continue;
        const a = he.twin.vertex;
        const b = he.vertex;
        if (a === v1 || a === v2 || b === v1 || b === v2) continue;
        const e = b.position.clone().sub(a.position);
        const elen = e.length();
        if (elen <= 2 * tol) continue;
        // Closest points of the two lines.
        w0.copy(p).sub(a.position);
        const A = d.dot(d), B = d.dot(e), C = e.dot(e), D = d.dot(w0), E = e.dot(w0);
        const den = A * C - B * B;
        if (den <= TOLERANCES.tangentParallelism * A * C) continue; // parallel (sin² of the angle)
        const sc = (B * E - C * D) / den;
        const tc = (A * E - B * D) / den;
        if (sc * len <= tol || (1 - sc) * len <= tol || tc * elen <= tol || (1 - tc) * elen <= tol) continue;
        if (best && sc >= best.t) continue;
        const ps = p.clone().addScaledVector(d, sc);
        const qs = a.position.clone().addScaledVector(e, tc);
        if (ps.distanceTo(qs) > tol) continue;
        // An edge between two flat faces the segment lies in the plane of
        // is the arrangement's to cut, and it declined. An edge with a
        // face of the plane on one side only bounds the plane's faces
        // there: a segment crossing it leaves them (a line from inside a
        // box's top out past its edge), and each piece may take a route. So
        // may the pieces either side of a wall standing on the edge
        // (ADR-110): the split gives each of its uses the new vertex (D6).
        const inPlane = (f: Face | null): boolean => {
            const n = f ? flatFaceNormal(mesh, f) : null;
            const o = f ? mesh.getFaceVertices(f)[0]?.position : undefined;
            return !!n && !!o && Math.abs(n.dot(v1.position.clone().sub(o))) <= tol && Math.abs(n.dot(v2.position.clone().sub(o))) <= tol;
        };
        if (halfEdgesOfEdge(he).every((x) => inPlane(x.face))) continue;
        best = { he, at: qs, t: sc };
    }
    return best;
}

/** The vertex nearest `v1` lying inside the segment `v1 v2` (within the weld tolerance), or `null`. */
function vertexOnSegment(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): Vertex | null {
    const p = v1.position;
    const d = v2.position.clone().sub(p);
    const len = d.length();
    const tol = activeWeldTolerance();
    if (len <= 2 * tol) return null;
    d.divideScalar(len);
    let best: Vertex | null = null;
    let bestT = Infinity;
    for (const w of mesh.vertices.values()) {
        if (w === v1 || w === v2) continue;
        const r = w.position.clone().sub(p);
        const t = r.dot(d);
        if (t <= tol || t >= len - tol || t >= bestT) continue;
        if (r.addScaledVector(d, -t).length() <= tol) {
            best = w;
            bestT = t;
        }
    }
    return best;
}

/**
 * ADR-110 phase 4 (and the decision of 2026-10-14 before it): a draw
 * that closes a loop through an edge that already has two faces makes the
 * loop a face of its own, joined onto that edge as a new use
 * (`SheetOnSharedEdge.ts`; a separate sheet while the radial-edge
 * operations are still loading). The drawn chain is returned as drawn,
 * except that a drawn half-edge that WAS the shared edge is replaced by
 * the new face's half of it (the user's segment is that face's edge now).
 */
function closingSheet(
    mesh: HalfEdgeMesh, drawn: HalfEdge[], opts: SheetOptions, corners?: Set<Vertex>,
): { drawn: HalfEdge[]; sheet: SheetOnSharedEdge | null } {
    // A segment can close a sheet on each side (the last edge of an
    // octahedron drawn middle square first closes the two lower faces
    // either side of it): a second pass looks for the other one. A face
    // the sheets enclose then goes (`removeEnclosedFaces`).
    const open = drawn.filter((h) => mesh.halfEdges.get(h.id) === h);
    let sheet = closeSheetOnSharedEdges(mesh, drawn, opts);
    if (!sheet && opts.join !== false && open.length > 0) {
        sheet = closeSheetOnSharedEdges(mesh, open, { ...opts, oneFaced: true });
    }
    if (!sheet) return { drawn, sheet: null };
    const after = afterSheet(mesh, drawn, sheet);
    const second = closeSheetOnSharedEdges(mesh, after, { ...opts, afterSheet: true });
    const result = second ? afterSheet(mesh, after, second) : after;
    let removed = 0;
    for (const s of second ? [sheet, second] : [sheet]) {
        if (mesh.faces.get(s.face.id) === s.face) removed += removeEnclosedFaces(mesh, s.face, corners).length;
    }
    return { sheet, drawn: removed > 0 ? result.filter((h) => mesh.halfEdges.get(h.id) === h) : result };
}

/**
 * The last look: a loop through `drawn` that only something else meeting it
 * at a corner kept open gets corners of its own there and is a sheet, joined
 * along the edges it shares. One on each side of each piece at most. The
 * first sheet made, or `null`. `touching`: see {@link loopNeedingCorners}.
 * @internal
 */
export function closeWithOwnCorners(mesh: HalfEdgeMesh, drawn: readonly HalfEdge[], opts: SheetOptions, corners?: Set<Vertex>, touching = false): SheetOnSharedEdge | null {
    let first: SheetOnSharedEdge | null = null;
    for (let k = 0; k < 2 * drawn.length; k++) {
        const loop = loopNeedingCorners(mesh, drawn.filter((h) => mesh.halfEdges.get(h.id) === h), touching);
        const sheet = loop && sheetOnLoop(mesh, loop, { ...opts, oneFaced: true });
        if (!sheet) break;
        removeEnclosedFaces(mesh, sheet.face, corners);
        first ??= sheet;
    }
    return first;
}

/** `drawn` after `sheet` was made: a drawn shared edge is the sheet's use now. */
function afterSheet(mesh: HalfEdgeMesh, drawn: HalfEdge[], sheet: SheetOnSharedEdge): HalfEdge[] {
    return drawn.map((h) => {
        const use = sheet.uses.get(h);
        if (use) return use;
        const o = h.twin ? copyOrMerged(mesh, sheet, h.twin.vertex) : undefined;
        const d = copyOrMerged(mesh, sheet, h.vertex);
        if (!o || !d || !(h.face && h.twin?.face)) return h;
        return mesh.findHalfEdge(o, d) ?? h;
    });
}

/**
 * The sheet's vertex for the loop vertex `v`: its copy, or `v` itself when
 * the join merged the copy back into it (`addEdgeUse` merges a joined
 * edge's ends into the solid's, deleting the copy). `undefined` when `v`
 * was not copied.
 */
function copyOrMerged(mesh: HalfEdgeMesh, sheet: SheetOnSharedEdge, v: Vertex): Vertex | undefined {
    const c = sheet.copies.get(v);
    if (!c) return undefined;
    return mesh.vertices.get(c.id) === c ? c : v;
}

/**
 * ADR-108 K6 — the curve sibling of {@link sketchDrawSegment}: an arc (the
 * Arc tools, the Circle tool's three arcs) or a cubic Bézier from `v1` to
 * `v2`. When the curve's solver has loaded and the curve lies in a plane the sync adopts (the z = 0 sketch plane, or
 * a coplanar face cluster on a solid), the curve is inserted through the
 * arrangement and faces derive from the cell-diff, exactly as a drawn line.
 * Otherwise this is the legacy call: `makeArcEdgeWithCrossings` for an
 * arc, `makeBezierEdgeWithCrossings` (`BezierCrossings.ts`) for a Bézier
 * of any kind, which splits every edge it crosses and the faces it
 * divides (ADR-108 K7).
 *
 * Returns the half-edges from `v1` to `v2` in order along the curve (one
 * per span between crossings).
 * @internal
 */
export function sketchDrawCurve(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    curve: ArcCurve | BezierKindCurve,
    allowDigon: boolean = true,
): HalfEdge[] {
    // An arc drawn again from another sheet's vertex at its end is the arc.
    const again = curve.type === 'arc' ? arcAtPartedCorner(mesh, v1, v2, curve) : null;
    if (again) return [again];
    if (curve.type === 'arc') [v1, v2] = arcEndsOnOneFace(mesh, v1, v2, curve);
    const drawn = drawCurveRouted(mesh, v1, v2, curve, allowDigon);
    // A piece left a line between two sheets wound against each other (the
    // pieces beside it closed them, one each): one is turned over.
    for (const h of drawn) reorientSheetsToClose(mesh, h, () => fillDrawnLoops(mesh, [h], true));
    closeWithOwnCorners(mesh, drawn, {});
    return drawn;
}

function drawCurveRouted(
    mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, curve: ArcCurve | BezierKindCurve, allowDigon: boolean,
): HalfEdge[] {
    if (v1 !== v2 && curvedArrangementReady()) {
        const routed = tryArrangementDrawCurve(mesh, v1, v2, curve);
        if (routed !== null) return routed;
        const clusterRouted = tryClusterDrawCurve(mesh, v1, v2, curve);
        if (clusterRouted !== null) return clusterRouted;
    }
    // ADR-080 W23: as for a plain line, no planar face detection; the
    // arrangement fills the loops the curve closes.
    return drawFilledFromArrangement(mesh, () => (curve.type === 'arc'
        ? mesh.makeArcEdgeWithCrossings(v1, v2, curve, allowDigon)
        : makeBezierEdgeWithCrossings(mesh, v1, v2, curve)), true);
}

/**
 * Whether the segment `a → b` touches a face: an end or its midpoint
 * lies on a flat face, or in the box of a curved one.
 */
function segmentOnAnyFace(mesh: HalfEdgeMesh, a: Vector3, b: Vector3, tol: number): boolean {
    const pts = [a, a.clone().lerp(b, 0.5), b];
    const holds = (f: Face, n: Vector3 | null): boolean => {
        const o = f.outerLoop!.vertex.position;
        if (!n) return true;
        return pts.every((p) => Math.abs(n.dot(p.clone().sub(o))) <= tol) && pts.some((p) => mesh.pointInFaceTrimmed(p, f));
    };
    return [...mesh.faces.values()].some(
        (f) => !!f.outerLoop && pts.some((p) => faceMayContainPoint(p, f)) && holds(f, flatFaceNormal(mesh, f)),
    );
}

/**
 * The plane through `a → b` holding the vertical (or, for a vertical
 * segment, the x axis), its normal canonical.
 */
function uprightPlaneThrough(a: Vector3, b: Vector3): PlaneFrame {
    const dir = b.clone().sub(a).normalize();
    const n = new Vector3().crossVectors(dir, new Vector3(0, 0, 1));
    if (n.length() <= TANGENT_PARALLELISM) n.crossVectors(dir, new Vector3(1, 0, 0));
    canonicalizePlaneNormal(n.normalize());
    return buildPlaneFrame(n, a);
}

/**
 * The sketch route on each plane {@link wirePlaneCandidates} finds (and
 * z = 0 entangled, step 2). A segment lies in many planes; the draw goes
 * to the first in which it closes a loop, else the first in which it lies
 * in a face (a line into a floor from a wall's foot is the floor's), else
 * the first that takes it.
 */
function tryWirePlaneDraw(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, voidForeignCells: Adoption['voidForeignCells'] = false): HalfEdge[] | null {
    if (v1 === v2) return null;
    // A straight edge drawn again changes nothing: it is the draw (a
    // plane's sync would re-derive the faces on it). Beside a curve
    // joining the same ends it is a new edge.
    if (mesh.findHalfEdge(v1, v2)) {
        let ring: HalfEdge[];
        try {
            ring = collectVertexRing(v1, mesh.halfEdges.size + 1, 'arrangementFaceSync/redraw');
        } catch {
            return null;
        }
        const again = ring.find((h) => h.vertex === v2 && h.curve.type === 'line');
        if (again) return [again];
    }
    // A segment between two points of a flat face's boundary that lies in
    // the face is a chord of it: the kernel splits the face, where a
    // plane's sync would wind a face over part of it against it. The
    // last try (`besideLids`) asks the plane after all.
    if (voidForeignCells !== 'besideLids' && chordOfFlatFace(mesh, v1, v2)) return null;
    const tol = planeTolerance(mesh, [v1.position, v2.position]);
    const frames = wirePlaneCandidates(mesh, v1, v2, tol);
    if (Math.abs(v1.position.z) <= tol && Math.abs(v2.position.z) <= tol) frames.push(SKETCH_FRAME);
    // A segment with nothing at its ends off its line closes no loop in
    // any plane: it is drawn in the upright plane through it (a free line
    // in space). One lying on a face is the face's: the plain line's.
    else if (frames.length === 0 && v1.position.distanceTo(v2.position) > tol && !segmentOnAnyFace(mesh, v1.position, v2.position, tol)) {
        frames.push(uprightPlaneThrough(v1.position, v2.position));
    }
    const viable: Array<{ frame: PlaneFrame; entangled: boolean; rank: number }> = [];
    const pierced = arcsCrossedInside(mesh, v1, v2);
    for (const frame of frames) {
        // An arc the segment crosses between corners, off this plane: the
        // plane's sync would draw the segment past it with no corner there.
        if (crossesArcOff(pierced, frame.normal)) continue;
        // A loop drawn on a face out of the plane (a window on a curved
        // wall) is that face's hole, which the plane's arrangement cannot
        // see: the plain line nests it (ADR-006 H2). A segment with one
        // end on such a face only touches it.
        // On a flat face out of the plane, the segment lies on the line the
        // two planes share: the face's own plane takes it, not this one.
        const offPlane = bothOnFaceOffPlane(mesh, v1, v2, frame, tol);
        if (offPlane === 'curved') return null;
        if (offPlane === 'flat') continue;
        // z = 0 untangled is the sketch route's, tried first.
        for (const entangled of frame === SKETCH_FRAME ? [true] : [false, true]) {
            const rank = drawRank(mesh, v1, v2, frame, entangled);
            if (rank === null) continue;
            viable.push({ frame, entangled, rank });
            break;
        }
    }
    viable.sort((p, q) => q.rank - p.rank);
    // A segment that closes a loop in two planes (the ridge of a roof, the
    // last edge of a box) makes two faces: one plane's sync makes the edge
    // and its face, and the loop it closed in the other plane is filled
    // ({@link fillLoopInPlane}). Tried on a copy first: both or neither.
    const closing = viable.filter((c) => c.rank === 3);
    if (closing.length > 2) return null;
    if (closing.length === 2) return closeInTwoPlanes(mesh, v1, v2, closing[0], closing[1], voidForeignCells);
    // Only the planes that take the draw best: a loop the best plane would
    // close is not drawn as a wire in another.
    for (const c of viable.filter((c) => c.rank === viable[0].rank)) {
        const routed = tryArrangementDraw(mesh, v1, v2, c.frame, c.entangled, voidForeignCells);
        if (routed !== null) return routed;
        // A face that shares an edge with a face off the plane is wound
        // to suit it, which may be against the plane's normal.
        if (!c.entangled) continue;
        const flipped = tryArrangementDraw(mesh, v1, v2, buildPlaneFrame(c.frame.normal.clone().negate(), c.frame.origin), true, voidForeignCells);
        if (flipped !== null) return flipped;
    }
    return null;
}

/** The arcs the segment `v1 v2` crosses in their own plane, away from its ends and theirs. */
function arcsCrossedInside(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): ArcCurve[] {
    const tol = activeWeldTolerance();
    const { min, max } = boxAround([v1.position, v2.position], tol);
    const out: ArcCurve[] = [];
    for (const h of halfEdgesNearBox(mesh, min, max) ?? mesh.halfEdges.values()) {
        if (h.curve.type !== 'arc' || out.includes(h.curve)) continue;
        const arc = h.curve;
        if ([v1, v2].some((v) => Math.abs(v.position.clone().sub(arc.center).dot(arc.normal)) > tol)) continue;
        const ends = [v1, v2, h.vertex, h.twin!.vertex].map((v) => v.position);
        const hits = intersectLineArc(v1.position, v2.position, arc, undefined, tol);
        if (hits.some((x) => x.tLine > 0 && x.tLine < 1 && ends.every((e) => e.distanceTo(x.point) > tol))) out.push(arc);
    }
    return out;
}

/** Whether one of the arcs `pierced` lies off the plane with normal `n`. */
function crossesArcOff(pierced: readonly ArcCurve[], n: Vector3 | null): boolean {
    return n !== null && pierced.some((c) => Math.abs(c.normal.dot(n)) < 1 - TANGENT_PARALLELISM);
}

/** The normal of the flat face the cluster route would seed from, if any. */
function seedNormal(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): Vector3 | null {
    const tol = planeTolerance(mesh, [v1.position, v2.position]);
    const seed = tol > 0 ? findSeedFace(mesh, v1.position, v2.position, tol, undefined, [v1, v2]) : null;
    return seed ? flatFaceNormal(mesh, seed) : null;
}

/** Whether some flat face has `v1` and `v2` on its boundary and the segment between them in it. */
function chordOfFlatFace(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): boolean {
    const facesAt = (v: Vertex): Set<Face> => {
        const out = new Set<Face>();
        if (!v.halfEdge) return out;
        try {
            for (const h of collectVertexRing(v, mesh.loopWalkBound(), 'arrangementFaceSync/chord')) {
                if (h.face) out.add(h.face);
                if (h.twin?.face) out.add(h.twin.face);
            }
        } catch {
            out.clear();
        }
        return out;
    };
    const at2 = facesAt(v2);
    for (const f of facesAt(v1)) if (at2.has(f) && segmentLiesInFlatFace(mesh, f, v1, v2)) return true;
    return false;
}

/**
 * The draw from `v1` to `v2` routed in plane `a` (its sync makes the edge
 * and the face it closes there), then the loop the edge closes in plane `b`
 * filled (or the other way round, if that order fails). Each order is
 * tried on the mesh and rolled back unless it takes (`tryOnMesh`), so
 * either both faces are made or the mesh is left as it was (`null`: the
 * draw takes another route).
 */
function closeInTwoPlanes(
    mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex,
    a: { frame: PlaneFrame; entangled: boolean }, b: { frame: PlaneFrame; entangled: boolean },
    voidForeignCells: Adoption['voidForeignCells'] = false,
): HalfEdge[] | null {
    type Plane = { frame: PlaneFrame; entangled: boolean };
    // Both loops, the first plane's by its sync and the second's filled.
    const both = (m: HalfEdgeMesh, w1: Vertex, w2: Vertex, first: Plane, second: Plane): HalfEdge[] | null => {
        const routed = routeInPlane(m, w1, w2, first, voidForeignCells);
        if (!routed) return null;
        const he = m.findHalfEdge(w1, w2);
        const made = he?.face ?? he?.twin?.face ?? null;
        // Beside a lid both loops may be left to `closingSheet`, which
        // makes a sheet of each.
        if (!made && voidForeignCells === 'besideLids') return routed;
        const filled = he && made ? fillLoopInPlane(m, he, second.frame) : null;
        if (!made || !filled) return null;
        // Each judged against the faces it meets other than its sibling: the
        // base of a pyramid faces away from its sides, and a side faces away
        // only from the base.
        noteIfClosing(m, filled, made);
        noteIfClosing(m, made, filled);
        return routed;
    };
    return tryOnMesh(mesh, [v1, v2], (m, [w1, w2]) => both(m, w1, w2, a, b))
        ?? tryOnMesh(mesh, [v1, v2], (m, [w1, w2]) => both(m, w1, w2, b, a));
}

/** The draw routed through `c`'s plane, its normal flipped if need be (as {@link tryWirePlaneDraw} does). */
function routeInPlane(
    mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, c: { frame: PlaneFrame; entangled: boolean }, voidForeignCells: Adoption['voidForeignCells'] = false,
): HalfEdge[] | null {
    return tryArrangementDraw(mesh, v1, v2, c.frame, c.entangled, voidForeignCells)
        ?? (c.entangled ? tryArrangementDraw(mesh, v1, v2, buildPlaneFrame(c.frame.normal.clone().negate(), c.frame.origin), true, voidForeignCells) : null);
}

/**
 * How well `frame`'s plane takes the draw: 3 when it closes a loop there
 * that can take a face, 2 when every loop it closes runs along edges with
 * a face on both sides, 1 when the segment lies in a face of the plane, 0
 * otherwise; `null` when
 * the plane is not adopted. The mesh is not touched.
 */
function drawRank(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, frame: PlaneFrame, entangled: boolean): number | null {
    const ctx = adoptSketchPlane(mesh, [v1.position, v2.position], frame, entangled, true);
    if (!ctx) return null;
    const a = projectToPlane(frame, v1.position);
    const b = projectToPlane(frame, v2.position);
    const before = ctx.beforeStructure.cells.map((c) => c.cell);
    ctx.arr.insertSegment(a, b);
    const after = ctx.arr.structure();
    const created = new Set(Arrangement2D.cellDiff(before, after.cells.map((c) => c.cell)).created);
    // A loop closed across edges that each have a face on both sides (a
    // solid's cross-section, the square through an octahedron's middle)
    // can take no face: it ranks below one that can. A provisional lid is
    // no side: the faces drawn below it replace it.
    const taken = (h: HalfEdge): boolean => h.face !== null && !h.face.lid;
    const holdsFace = (cycle: number): boolean => after.cycles[cycle].every((d) => {
        const he = ctx.fragToHe.get(d.frag);
        return !he || !taken(he) || !taken(he.twin!);
    });
    // So can a loop through the middle of a solid (`cellCutsThroughSolid`).
    const throughSolid = (rec: (typeof after.cells)[number]): boolean => {
        const corners: Vertex[] = [];
        for (const d of after.cycles[rec.outerCycle]) {
            const v = ctx.vidToVertex.get(d.from);
            if (v) corners.push(v);
        }
        return cellCutsThroughSolid(mesh, frame, rec.cell, corners, ctx.planeTol);
    };
    const closed = after.cells.filter((rec) => created.has(rec.cell));
    if (closed.length > 0) return closed.some((rec) => holdsFace(rec.outerCycle) && !throughSolid(rec)) ? 3 : 2;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    for (const fid of ctx.planeFaceIds) {
        const face = mesh.faces.get(fid);
        if (face && faceContainsInFrame(mesh, face, frame, mid)) return 1;
    }
    return 0;
}

/**
 * Are `v1` and `v2` both on one face that does not lie in `frame`'s plane,
 * and is every such face flat ('flat') or is one curved ('curved')?
 * Only a face whose containment box holds `v1` can say yes: those come
 * from the face-box index (`FaceBoxIndex.ts`), which never leaves one out,
 * instead of a walk of every face's loop.
 */
function bothOnFaceOffPlane(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, frame: PlaneFrame, tol: number): 'flat' | 'curved' | null {
    const on = (enclosingFaceCandidates(mesh, v1.position) ?? [...mesh.faces.values()]).filter((f) =>
        f.outerLoop !== null
        && faceMayContainPoint(v1.position, f)
        && faceMayContainPoint(v2.position, f)
        && !mesh.getFaceVertices(f).every((w) => Math.abs(planeDistance(frame, w.position)) <= tol)
        && mesh.pointInFaceTrimmed(v1.position, f)
        && mesh.pointInFaceTrimmed(v2.position, f));
    if (on.length === 0) return null;
    return on.every((f) => flatFaceNormal(mesh, f) !== null) ? 'flat' : 'curved';
}

/**
 * The erase route (`ArrangementErase.ts`, plan 080 A4), read from here by
 * `EraseController` as before the split, so loading it still loads the
 * planar loop fill this module registers.
 * @internal
 */
export { tryArrangementErase } from './ArrangementErase';
