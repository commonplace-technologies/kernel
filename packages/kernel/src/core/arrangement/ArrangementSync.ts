/**
 * The ADR-080 D4 sync core: what an adoption and a sync plan are, and the
 * reconcile that makes the mesh's faces on a plane the arrangement's cells.
 *
 * `runSync` applies a mutation to an adopted plane's arrangement, diffs
 * the cells and hands the diff to `reconcile`; `sketchValidate` and
 * `curvedStructureOk` are the checks a route runs before it commits. The
 * 2D distance helpers here are shared by every route.
 *
 * Split out of `ArrangementFaceSync.ts` (plan 080 A4); the sync contract
 * is described there.
 * @internal
 */
import { turnLooseRingsToFace } from '../half-edge/LooseRingTurn';
import { tallyEngine } from './EngineTally';
import { CHECK_LOCAL_READS } from '../half-edge/LocalReach';
import {
    collectVertexRing,
    detachWire,
    isDetachedWire,
    releaseFromRing,
    removeDeletedFromCycle,
    VertexRingCorruption,
    writeFanOrder,
    writeRingFromThreading,
    writeVertexRingFromThreading,
    spliceRings,
} from '../half-edge/VertexRing';
import { rebuildFaceRegion } from '../half-edge/FaceRegion';
import { leaveOtherFans } from './LooseLineFans';
import { rootIslandLoops } from './RootIslandLoops';
import { newEntityId } from '../half-edge/EntityId';
import { Box3, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { pointInLoop2D, type Point2D } from '../half-edge/PointInLoop2D';
import { Arrangement2D, type ArrangementStructure, type CellDiff, type DartRec } from './Arrangement2D';
import { joinedFace, keptFaces, noteArrangementLineage, splitSourceFace } from './SplitSourceFace';
import { boxCoincidenceTolerance } from '../math/ScaleRelativeTolerance';
import { orient2d, signedAreaSign, type Pt } from './predicates';
import { arcRunsCounterClockwise, liftCurve, SKETCH_FRAME } from './CurveFrame';
import { bezierKindWithEnds } from '../math/BezierKindSplit';
import { isBezierKind, type EdgeCurve } from '../half-edge/EdgeCurve';
import { selfLoopArcForward } from '../half-edge/EdgeTessellation';
import { MergeController } from '../controller/MergeController';
import { collectVertexFans, edgeStoresRadialRing, requireRadialEdgeOps, setEdgeCurve } from '../half-edge/RadialRingCore';
import { unlinkDeadUses } from '../half-edge/DeadUseRings';
import { faceLoops2D, faceHasCurvedEdge, planePointToWorld, type PlaneFrame } from './PlanarClusters';
import { refuse } from './ArrangementRejection';
import { cycleStart, dartKey, reverseDartKey } from './DartCycle';
import { cellsLeftOpen } from './FacelessCells';
import { takenInLoops, threadTakenIn, type AbsorbedFace } from './OpeningsTakenIn';
import { applyConstraintSplit } from './ConstraintSplitApply';
import { newFace } from '../half-edge/KernelJournal';
import { invalidateFaceSimpleCache } from '../half-edge/MeshFaceSimple';
import { relinkVertexRotation } from '../half-edge/VertexFanSort';
import { linkNext, setHalfEdgeFace, setInnerLoops, setOuterLoop, setOutgoing } from '../half-edge/LinkSplice';
import { hypot2 } from '../math/hypot';

// ---------------------------------------------------------------------------
// Adoption — rebuild the arrangement from the mesh (stateless)
// ---------------------------------------------------------------------------

/** @internal */
export interface Adoption {
    /**
     * `'sketch'` — Phase 1, the z=0 free-drawing plane (whole plane
     * ingested, all cycles threaded, unbounded contours included).
     * `'cluster'` — Phase 2, a coplanar face cluster on a solid: only
     * validated bounded-cell cycles are threaded, constraint fragments'
     * foreign halves are never touched, and every cell is either
     * matched 1:1 to a mesh face or admitted as a tracked VOID cell
     * (second slice — annulus over a through-hole).
     */
    mode: 'sketch' | 'cluster';
    /**
     * The draw's last try (plan 080 A1, was a module global): a new cell a
     * face of the plane could not have is left void by
     * {@link planEntangledSyncOn}. `besideLids`: beside a provisional lid
     * too, once turning a sheet over has not taken the draw.
     */
    voidForeignCells?: boolean | 'besideLids';
    /** Which unmapped mesh vertex a new arrangement vertex may take (default any; the imprint: faceless only, plan 080 P5). */
    adoptVertex?: (v: Vertex) => boolean;
    /** The ends of the curve a split adds: a new arrangement vertex there is that one, if `adoptVertex` allows it, whatever other sheet has a corner at the same point. */
    splitEnds?: readonly Vertex[];
    /** A divided face stays with its largest piece, as the imprint keeps it (plan 080 P5); default: the cell diff's survivor. */
    keepLargestPiece?: boolean;
    /** With `keepLargestPiece`: the after-cell that keeps its face whatever its size (plan 080 P8). */
    keepPiece?: (after: ArrangementStructure) => string | undefined;
    /**
     * The plane's frame: a cluster's, or a sketch plane other than z = 0
     * (ADR-080 Phase 3, {@link tryWirePlaneDraw}). `null` ⇒ the z=0
     * identity mapping (kept as raw `(x, y)` so Phase 1 numerics are
     * bit-for-bit unchanged).
     */
    frame: PlaneFrame | null;
    /** Cluster mode: fragments that are cluster-boundary constraints (fixed). */
    constraintFragIds: Set<number>;
    /**
     * Cluster mode (ADR-080 Phase 2, third slice — boundary T-splits +
     * heal-erases): each constraint fragment's arrangement endpoint vids,
     * captured at adoption. A T-split makes a parent constraint's id
     * vanish (`insertSegment` splits it), so rule 1 of
     * `validateClusterSync` can no longer read "constraint id survives ⇒
     * boundary untouched" directly — it reconstructs the fragment lineage
     * (parent → collinear children) from these endpoints instead, and the
     * paired 3D `splitEdge` is scheduled in the plan's constraint-surgery
     * section.
     */
    constraintEndpoints: Map<number, [number, number]>;
    /** Cluster mode: every arrangement vid that is a constraint endpoint. */
    constraintVids: Set<number>;
    /**
     * Cluster mode: constraint vids that were ALREADY degree-2 pass-throughs
     * at adoption (exactly two incident fragments, both constraints), such
     * as a T-split point a drawing tool put on a boundary edge before it
     * draws (`resolveDrawVertex` splits the edge first). The heal section
     * mirrors an erase that STRANDS a point; a point the change did not
     * strand is not the sync's to heal. Healing one killed the vertex a
     * caller still held (the Rectangle tool's next segment then drew from
     * a deleted vertex).
     */
    prePassThroughVids: Set<number>;
    /** Cluster mode: twins of constraint edges — the sync must never touch these. */
    foreignHalfIds: Set<string>;
    arr: Arrangement2D;
    planeTol: number;
    /** fragment id → the mesh half-edge running fragment `a → b`. */
    fragToHe: Map<number, HalfEdge>;
    /** BOTH halves' ids → fragment id. */
    heToFrag: Map<string, number>;
    /** arrangement vertex id → mesh vertex. */
    vidToVertex: Map<number, Vertex>;
    /** mesh vertex id → arrangement vertex id (weld-conflict guard). */
    vertexToVid: Map<string, number>;
    /** Mesh faces whose loops live entirely on the plane (managed). */
    planeFaceIds: Set<string>;
    /** before-cell content id → matched mesh face (identity carrier). */
    cellFace: Map<string, Face | null>;
    /** Cells inside a face that another cell has (`cellFace`): parts of it that loose lines close, not divided yet. */
    undivided?: ReadonlyMap<string, Face>;
    /**
     * Cluster mode (ADR-080 Phase 2, second slice): before-cell content
     * ids classified as VOID cells — bounded arrangement cells with no
     * mesh face, e.g. the disk of an annulus over a through-hole
     * tunnel. Void-ness propagates through the cell-diff (see
     * `computeAfterVoids`): a cell created inside a former void is
     * itself void, so no face is ever fabricated over a hole. Always
     * empty in sketch mode.
     */
    voidCellIds: Set<string>;
    /** Sketch mode: cells no face has (an erased face's loop). They stay open unless the change divides or joins them ({@link cellsLeftOpen}). */
    facelessCells?: ReadonlySet<string>;
    beforeStructure: ArrangementStructure;
    /**
     * ADR-080 Phase 3 ("every plane", step 2): the plane's vertices that
     * also carry edges off the plane (a corner of a ground face where a
     * wall is drawn). The sync leaves those edges where they are and writes
     * the vertex's ring from both sides ({@link planMixedRing}).
     * Sketch mode only; absent elsewhere.
     */
    anchors?: ReadonlySet<Vertex>;
}

/**
 * The validated execution plan for one cluster sync (ADR-080 Phase 2,
 * second slice). Produced by `validateClusterSync` BEFORE the mesh is
 * touched; consumed by `reconcile`.
 * @internal
 */
export interface SyncPlan {
    /** After-cell content ids that are void (no face; diff-propagated). */
    voidAfter: ReadonlySet<string>;
    /**
     * Cluster mode: exact indices into `after.cycles` to thread —
     * face-cell cycles plus void-interior wire cycles, never a cycle
     * carrying a foreign (non-cluster) dart. `null` = sketch mode
     * (thread every cycle, the Phase 1 behavior, byte-identical).
     */
    threadCycles: readonly number[] | null;
    /**
     * Cluster mode (ADR-080 Phase 2, third slice): the constraint-surgery
     * SPLIT section — one entry per boundary constraint the mutation
     * T-split. Each is executed by `reconcile` as a paired 3D
     * `mesh.splitEdge` on the constraint edge (splitting BOTH the
     * cluster-side half and its foreign side-wall twin in lockstep), so
     * the solid's side faces stay consistent with the derived cluster
     * faces. The wireframe diff never mints/deletes these boundary halves
     * itself (slice-3 guardrail (c)).
     */
    constraintSplits: readonly ConstraintSplit[];
    /**
     * Cluster mode (ADR-080 Phase 2, third slice): the constraint-surgery
     * HEAL section — mesh vertices (by arrangement vid) that an erase
     * stranded as degree-2 collinear boundary pass-throughs (a T-split
     * mirrored in time). `reconcile` heals each with the legacy,
     * twin-verified `MergeController.mergeCollinearEdges` (the exact KVE
     * the eraser uses), merging the two boundary children back —
     * cluster side AND foreign side-wall side — into one edge.
     */
    healVids: readonly number[];
    /**
     * ADR-080 Phase 3 (step 2): the ring each touched anchor vertex is
     * given, in ring order (`rotationNext`): the plane's darts, by
     * arrangement dart, and the edges off the plane, as they are.
     */
    anchorRings?: readonly AnchorRing[];
    /**
     * ADR-080 Phase 3 (step 2): darts the sync never threads or gives a
     * face (`frag:forward`): the half a face off the plane has, and both
     * halves of an edge it shares that bounds no face of the plane.
     */
    skipDarts?: ReadonlySet<string>;
    /** ADR-080 Phase 3 (step 2): arrangement vids the plane shares with geometry off it; their threading is the ring's. */
    mixedVids?: ReadonlySet<number>;
    /** Faces that take in the openings beside them (`absorbOpenings`). */
    absorbed?: readonly AbsorbedFace[];
}

/** One anchor vertex's ring (see {@link SyncPlan.anchorRings}). 
 * @internal
 */
export interface AnchorRing {
    /** Absent for a vertex the plan makes (a constraint's split point). */
    vertex?: Vertex;
    order: ReadonlyArray<DartRec | HalfEdge>;
    /**
     * The vertex sort orders the ring once the plane's wires are detached
     * (a solid's corner, {@link closedFanRing}): it places them as a draw
     * on the legacy route does.
     */
    resort?: boolean;
}

/**
 * One sanctioned boundary T-split (ADR-080 Phase 2, third slice).
 * `parentFrag` is the constraint fragment the mutation split; `childNear`
 * / `childFar` are its two collinear children in the mutated arrangement
 * (sub-spans of the parent, sharing the parent's supporting line);
 * `splitVid` is the new interior arrangement vertex between them (the foot
 * of the drawn chord). The paired 3D op is `mesh.splitEdge` at
 * `splitVid`'s world position on `fragToHe.get(parentFrag)`.
 * @internal
 */
export interface ConstraintSplit {
    parentFrag: number;
    /** Child fragment incident to the parent's `a` endpoint. */
    childNear: number;
    /** Child fragment incident to the parent's `b` endpoint. */
    childFar: number;
    /** The new interior arrangement vid (chord foot / split point). */
    splitVid: number;
}

/** @internal */
export const EMPTY_ID_SET: ReadonlySet<string> = new Set();

/** The sketch-mode plan: no voids, thread all cycles (Phase 1 semantics). 
 * @internal
 */
export const SKETCH_PLAN: SyncPlan = {
    voidAfter: EMPTY_ID_SET,
    threadCycles: null,
    constraintSplits: [],
    healVids: [],
};

/**
 * Scale-relative on-plane tolerance: `WELD_REL ×` the model+gesture 3D
 * diagonal. Delegates to the shared deriver (ADR-083 D2) so the constant
 * and the formula live in one place; the point set (mesh vertices + gesture
 * points) is the operand whose AABB diagonal is the length scale.
 * @internal
 */
export function planeTolerance(mesh: HalfEdgeMesh, extraPts: readonly Vector3[]): number {
    // `scaleFor` over the vertices and the points: the vertices' box is
    // kept by the mesh from its journal (a walk of a large model's
    // vertices cost tens of ms a draw).
    const b = mesh.vertexBounds();
    if (CHECK_LOCAL_READS && mesh.vertices.size > 0) {
        const walked = new Box3().setFromPoints([...mesh.vertices.values()].map((v) => v.position));
        if (!walked.min.equals(b.min) || !walked.max.equals(b.max)) throw new Error('planeTolerance: the kept vertex box is not the vertices\' box');
    }
    const min = { x: b.min.x, y: b.min.y, z: b.min.z };
    const max = { x: b.max.x, y: b.max.y, z: b.max.z };
    for (const p of extraPts) {
        min.x = Math.min(min.x, p.x); min.y = Math.min(min.y, p.y); min.z = Math.min(min.z, p.z);
        max.x = Math.max(max.x, p.x); max.y = Math.max(max.y, p.y); max.z = Math.max(max.z, p.z);
    }
    return boxCoincidenceTolerance(min, max);
}

/** @internal */
export function dartKeyOf(frag: number, forward: boolean): string {
    return `${frag}:${forward ? 1 : 0}`;
}

/**
 * Can the mesh carry this arrangement structure (ADR-108 K6)? A closed
 * fragment (a full circle) must be alone at its vertex, so that each of its
 * two darts is a cycle of its own (the disc, and the hole or outside): the
 * kernel resolves which way a self-loop half walks from the faces either
 * side of it, which is right exactly then.
 * @internal
 */
export function curvedStructureOk(arr: Arrangement2D, st: ArrangementStructure): boolean {
    if (arr.curvedFragmentCount === 0) return true;
    if (arr.failure !== null) return false;
    const closed = new Set<number>();
    for (const f of arr.allFragments()) if (f.curve && f.a === f.b) closed.add(f.id);
    if (closed.size === 0) return true;
    for (const cyc of st.cycles) {
        if (cyc.length === 1) continue;
        for (const d of cyc) if (closed.has(d.frag)) return false;
    }
    return true;
}

/** The sketch-mode validate step: the curved check, and the cells that stay open (`drawn`: the segment or curve inserted). 
 * @internal
 */
export function sketchValidate(ctx: Adoption, drawn: () => number = () => -1): (after: ArrangementStructure, diff: CellDiff) => SyncPlan | null {
    const { arr, facelessCells } = ctx;
    return (after, diff) => {
        if (!curvedStructureOk(arr, after)) return null;
        return facelessCells ? { ...SKETCH_PLAN, voidAfter: cellsLeftOpen(ctx.beforeStructure, after, diff, facelessCells, new Set(arr.fragmentsOwnedBy(drawn()).map((f) => f.id))) } : SKETCH_PLAN;
    };
}

/**
 * Reconstruct the lineage of a vanished constraint fragment `cf`
 * (slice-3 guardrail (a)). Returns the sanctioned single T-split
 * (parent → two collinear children sharing a new interior vid) or `null`
 * when the change is anything else — a transversal crossing that escapes
 * the cluster, a multi-way split, or a child degenerate to below weld
 * tolerance (the short-edge ambiguity bail, extended to children:
 * a split point within weld tolerance of an existing endpoint is a guess,
 * not a T-split, so it defers to legacy).
 * @internal
 */
export function deriveConstraintSplit(
    ctx: Adoption,
    cf: number,
    liveFrags: readonly { id: number; a: number; b: number }[],
): ConstraintSplit | null {
    const ends = ctx.constraintEndpoints.get(cf);
    if (!ends) return refuse('E3d');
    // ADR-108 K6: a curved boundary is not T-split on this route (its
    // children are not collinear); the draw goes to the legacy path.
    const parentHe = ctx.fragToHe.get(cf);
    if (parentHe && parentHe.curve.type !== 'line') return null;
    const [va, vb] = ends;
    const pa = ctx.arr.vertexPosition(va);
    const pb = ctx.arr.vertexPosition(vb);
    if (!pa || !pb) return refuse('E3d'); // an endpoint vanished — not a clean split

    // Children: live fragments whose BOTH endpoints lie on the parent's
    // supporting line and within the closed span. Exactly on it in an
    // axis-aligned frame; within the weld tolerance in any other, where
    // the crossing the arrangement computed is rounded off the line.
    const onTol = Math.max(ctx.arr.weldTolerance(), ctx.planeTol);
    const onLine = (q: Pt): boolean => orient2d(pa, pb, q) === 0 || ptSegDistSq2D(q, pa, pb) <= onTol * onTol;
    const cands = liveFrags.filter((f) => {
        const fa = ctx.arr.vertexPosition(f.a);
        const fb = ctx.arr.vertexPosition(f.b);
        if (!fa || !fb) return refuse('E3d');
        if (!onLine(fa) || !onLine(fb)) return false;
        return withinClosedSpan(pa, pb, fa) && withinClosedSpan(pa, pb, fb);
    });
    if (cands.length !== 2) return null; // only a single mid-span T-split is in scope

    const [f1, f2] = cands;
    const s1 = new Set([f1.a, f1.b]);
    const s2 = new Set([f2.a, f2.b]);
    let m = -1;
    for (const x of s1) if (s2.has(x)) m = x;
    if (m < 0 || m === va || m === vb) return refuse('E3d'); // must share one NEW interior vid
    const nearHasA = s1.has(va);
    const childNear = nearHasA ? f1 : f2;
    const childFar = nearHasA ? f2 : f1;
    if (!new Set([childNear.a, childNear.b]).has(va)) return refuse('E3d');
    if (!new Set([childFar.a, childFar.b]).has(vb)) return refuse('E3d');

    // short-edge ambiguity bail, extended to children.
    const pm = ctx.arr.vertexPosition(m);
    if (!pm) return refuse('E3d');
    const tol = Math.max(ctx.arr.weldTolerance(), ctx.planeTol);
    if (dist2D(pa, pm) <= tol || dist2D(pm, pb) <= tol) return null;

    return { parentFrag: cf, childNear: childNear.id, childFar: childFar.id, splitVid: m };
}

/** Exact collinear-span containment (assumes `v` collinear with `a`,`b`). */
function withinClosedSpan(a: Pt, b: Pt, v: Pt): boolean {
    if (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) {
        const lo = Math.min(a.x, b.x);
        const hi = Math.max(a.x, b.x);
        return v.x >= lo && v.x <= hi;
    }
    const lo = Math.min(a.y, b.y);
    const hi = Math.max(a.y, b.y);
    return v.y >= lo && v.y <= hi;
}

function dist2D(a: Pt, b: Pt): number {
    return hypot2(a.x - b.x, a.y - b.y);
}

/** @internal */
export function ptNear2(p: Pt, q: Pt, tol: number): boolean {
    return hypot2(p.x - q.x, p.y - q.y) <= tol;
}

/** @internal */
export function ptSegDistSq2D(p: Pt, a: Pt, b: Pt): number {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const len2 = abx * abx + aby * aby;
    let t = len2 === 0 ? 0 : ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2;
    t = Math.max(0, Math.min(1, t));
    const qx = a.x + t * abx;
    const qy = a.y + t * aby;
    return (p.x - qx) * (p.x - qx) + (p.y - qy) * (p.y - qy);
}

/** Squared distance between two 2D segments (0 on proper crossing). 
 * @internal
 */
export function segSegDistSq2D(p1: Pt, p2: Pt, q1: Pt, q2: Pt): number {
    const d1 = cross2(q1, q2, p1);
    const d2 = cross2(q1, q2, p2);
    const d3 = cross2(p1, p2, q1);
    const d4 = cross2(p1, p2, q2);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
        return 0;
    }
    return Math.min(
        ptSegDistSq2D(p1, q1, q2),
        ptSegDistSq2D(p2, q1, q2),
        ptSegDistSq2D(q1, p1, p2),
        ptSegDistSq2D(q2, p1, p2),
    );
}

function cross2(a: Pt, b: Pt, c: Pt): number {
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

// ---------------------------------------------------------------------------
// The sync core — mutate the arrangement, reconcile the mesh
// ---------------------------------------------------------------------------

/**
 * Run one arrangement mutation and reconcile the mesh to the derived
 * cell set. The whole sync is ONE logical kernel op: the
 * per-op edge-construction validator is suspended for the transient
 * interior states and invoked once on the completed sync, so opted-in
 * suites (the ADR-080 fuzz harness) validate every sync's postcondition
 * with exact attribution.
 *
 * ADR-080 Phase 2: an optional `validate` step runs on the mutated
 * arrangement BEFORE the mesh is touched. Returning `null` from it
 * aborts the sync with `null` — the mesh is untouched (the arrangement
 * is stateless/throwaway, so aborting is free) and the caller falls
 * back to the legacy path. A successful validation yields the
 * {@link SyncPlan} (void-cell classification + threadable cycles) the
 * reconcile executes verbatim, so validation and execution can never
 * disagree about which cells carry faces.
 * @internal
 */
export function runSync(
    mesh: HalfEdgeMesh,
    ctx: Adoption,
    label: string,
    mutate: (arr: Arrangement2D) => void,
    validate?: (after: ArrangementStructure, diff: CellDiff) => SyncPlan | null,
): { diff: CellDiff; plan: SyncPlan } | null {
    const beforeCells = ctx.beforeStructure.cells.map((c) => c.cell);
    const savedHook = HalfEdgeMesh.debugEdgeConstructionValidator;
    HalfEdgeMesh.debugEdgeConstructionValidator = null;
    let diff: CellDiff;
    let plan: SyncPlan = SKETCH_PLAN;
    try {
        mutate(ctx.arr);
        const after = ctx.arr.structure();
        diff = Arrangement2D.cellDiff(beforeCells, after.cells.map((c) => c.cell));
        if (validate) {
            const validated = validate(after, diff);
            if (!validated) return null; // mesh untouched
            plan = validated;
        }
        reconcile(mesh, ctx, after, diff, plan);
        tallyEngine('arrangement');
    } finally {
        HalfEdgeMesh.debugEdgeConstructionValidator = savedHook;
    }
    savedHook?.(mesh, label);
    return { diff, plan };
}

function reconcile(
    mesh: HalfEdgeMesh,
    ctx: Adoption,
    after: ArrangementStructure,
    diff: CellDiff,
    plan: SyncPlan,
): void {
    const { arr, fragToHe, vidToVertex, vertexToVid } = ctx;
    const liveFrags = arr.allFragments();
    const liveFragIds = new Set(liveFrags.map((f) => f.id));
    const liveVids = new Set<number>();
    for (const f of liveFrags) {
        liveVids.add(f.a);
        liveVids.add(f.b);
    }

    // 0. Constraint-surgery SPLIT section (ADR-080 Phase 2, third slice;
    //    slice-3 guardrails (a) + (c)). Runs FIRST, on the still-valid
    //    adopted mesh: each sanctioned boundary T-split is a paired 3D
    //    `mesh.splitEdge` on the constraint edge — splitting BOTH the
    //    cluster-side half and its foreign side-wall twin in lockstep, so
    //    the solid's side face grows a vertex exactly where the boundary
    //    did. The children are re-mapped into `fragToHe` / `foreignHalfIds`
    //    so the wireframe diff (step 2) sees them as ordinary constraints
    //    and never mints or deletes a boundary half itself (guardrail (c)).
    for (const split of plan.constraintSplits) {
        applyConstraintSplit(mesh, ctx, split);
    }

    // 1. Vertices — materialize new arrangement vertices (crossings,
    //    weld targets). Adopt an existing unmapped mesh vertex at the
    //    same spot (the tool pre-creates draw endpoints) or mint one.
    const weldTol = Math.max(arr.weldTolerance(), ctx.planeTol);
    for (const vid of liveVids) {
        if (vidToVertex.has(vid)) continue;
        const p = arr.vertexPosition(vid);
        if (!p) continue;
        const pos = ctx.frame ? planePointToWorld(ctx.frame, p) : new Vector3(p.x, p.y, 0);
        const end = ctx.splitEnds?.find((x) => !vertexToVid.has(x.id) && x.position.distanceTo(pos) <= weldTol && (ctx.adoptVertex?.(x) ?? true));
        const existing = mesh.findVertexAt(pos, weldTol);
        const v = end ?? (existing && !vertexToVid.has(existing.id) && (ctx.adoptVertex?.(existing) ?? true) ? existing : mesh.addVertex(pos));
        vidToVertex.set(vid, v);
        vertexToVid.set(v.id, vid);
    }

    // 2. Wireframe diff — delete dead pairs first (so a split fragment's
    //    parent never coexists with its children), then mint new pairs.
    //    `createHalfEdgePair` is deliberately used instead of
    //    `makeFaceEdge`: threading comes from the arrangement below, so
    //    running the kernel's event-order-sensitive vertex-fan splice on
    //    a transient mid-reconcile state would be wasted risk.
    // ADR-109 phase 4 — the ring entries the threading below does not
    // write. Every dead half-edge leaves the ring of its origin first, all
    // of them at once (`removeDeletedFromCycle`): the survivors keep their
    // cyclic order, so a wire the plane does not own (an off-plane line
    // from a plane vertex, detached) stays between the same neighbors even
    // when both ring members beside it die. Released one by one
    // (`releaseFromRing`), a wire whose ring predecessor was also dying was
    // handed to that dead predecessor and dropped from the ring (tool fuzzer
    // pin `circle-vertex-ring`). A ring that does not close keeps the
    // one-by-one release.
    const deadHalves = new Set<HalfEdge>();
    for (const [fid, he] of fragToHe) {
        if (liveFragIds.has(fid)) continue;
        deadHalves.add(he);
        deadHalves.add(he.twin!);
    }
    const ringBound = mesh.loopWalkBound();
    const isDead = (h: HalfEdge) => deadHalves.has(h);
    const ringDone = new Set<HalfEdge>();
    // Loose lines off the plane whose whole fan is replaced: they join the
    // plane's new edges at that corner (step 3).
    const leftAlone = new Map<Vertex, HalfEdge[]>();
    for (const h of deadHalves) {
        if (ringDone.has(h)) continue;
        const v = h.twin!.vertex;
        let members: HalfEdge[];
        try {
            members = collectVertexRing(v, ringBound, 'arrangementFaceSync/reconcile', h);
        } catch (e) {
            if (!(e instanceof VertexRingCorruption)) throw e;
            releaseFromRing(h);
            ringDone.add(h);
            continue;
        }
        for (const m of members) ringDone.add(m);
        removeDeletedFromCycle(members, isDead);
        const rest = members.filter((m) => !isDead(m));
        if (rest.length > 0 && rest.length < members.length && rest.every((m) => isDetachedWire(m) && !ctx.heToFrag.has(m.id))) leftAlone.set(v, rest);
        if (v.halfEdge && isDead(v.halfEdge)) setOutgoing(v, members.find((m) => !isDead(m)) ?? v.halfEdge);
    }
    unlinkDeadUses(deadHalves, ringBound, 'arrangementSync/reconcile');
    for (const [fid, he] of [...fragToHe]) {
        if (liveFragIds.has(fid)) continue;
        const twin = he.twin!;
        setHalfEdgeFace([he, twin], null);
        mesh.spatialIndex.remove(he.id);
        mesh.spatialIndex.remove(twin.id);
        mesh.halfEdges.delete(he.id);
        mesh.halfEdges.delete(twin.id);
        fragToHe.delete(fid);
    }
    for (const f of liveFrags) {
        if (fragToHe.has(f.id)) continue;
        const va = vidToVertex.get(f.a);
        const vb = vidToVertex.get(f.b);
        if (!va || !vb) continue; // unreachable given step 1
        const { h1 } = f.curve
            ? mesh.createHalfEdgePair(va, vb, endingAtVertices(liftCurve(f.curve, ctx.frame ?? SKETCH_FRAME), va, vb))
            : mesh.createHalfEdgePair(va, vb);
        fragToHe.set(f.id, h1);
    }

    // 3. Threading — mirror the arrangement's dart cycles verbatim.
    //    Sketch mode (`plan.threadCycles === null`): every plane dart
    //    is in exactly one cycle, so `next`/`prev` are total on the
    //    plane (unbounded contours included). Cluster mode: EXACTLY
    //    the plan's validated cycles — face-cell cycles plus
    //    void-interior wire cycles; never a hole-rim contour (foreign
    //    constraint darts, whose threading belongs to the solid's side
    //    faces) — the Phase 2 validate step proved the partition exact
    //    before we got here.
    const cyclesToThread =
        plan.threadCycles !== null
            ? plan.threadCycles.map((i) => after.cycles[i])
            : after.cycles;
    const ringTouched: HalfEdge[] = [];
    // ADR-080 Phase 3, step 2: the halves a face off the plane threads, and
    // every vertex the plane shares with geometry off it (the ring, below).
    const skip = plan.skipDarts;
    const mixedVids = plan.mixedVids;
    leaveOtherFans(mesh, cyclesToThread.map((cyc) => cyc.map((d) => dartHalfEdge(fragToHe, d))), ctx.heToFrag,
        (h) => mixedVids?.has(vertexToVid.get(h.twin!.vertex.id)!) === true);
    for (const cyc of cyclesToThread) {
        for (let i = 0; i < cyc.length; i++) {
            const d = cyc[i];
            const dn = cyc[(i + 1) % cyc.length];
            if (skip && (skip.has(dartKeyOf(d.frag, d.forward)) || skip.has(dartKeyOf(dn.frag, dn.forward)) || mixedVids?.has(dn.from))) continue;
            const he = dartHalfEdge(fragToHe, d);
            const nxt = dartHalfEdge(fragToHe, dn);
            linkNext(he, nxt);
            ringTouched.push(he);
        }
    }
    threadTakenIn(plan.absorbed, (d) => dartHalfEdge(fragToHe, d), mixedVids, linkNext, ringTouched);
    // ADR-109 phase 1. Entangled (step 2): only the entry each threading
    // wrote, so a vertex the plane shares keeps its ring where the change
    // did not reach it.
    if (skip) writeVertexRingFromThreading(ringTouched.map((h) => h.twin!));
    else writeRingFromThreading(ringTouched);
    // ADR-080 Phase 3, step 2 — an anchor vertex's ring holds edges off
    // the plane too: written whole, from the plan.
    for (const { order } of plan.anchorRings ?? []) {
        const hs = order.map((x) => ('frag' in x ? dartHalfEdge(fragToHe, x) : x));
        // A plane half is threaded here (step 4b detaches the plane's own
        // wires); one off the plane that is a detached wire stays one.
        const detached = new Set(order.filter((x): x is HalfEdge => !('frag' in x) && isDetachedWire(x)));
        writeFanOrder(hs.slice().reverse(), detached);
    }
    const planeHalves = new Set([...fragToHe.values()].flatMap((h) => [h, h.twin!]));
    for (const f of liveFrags) {
        const he = fragToHe.get(f.id)!;
        for (const [v, out] of [[vidToVertex.get(f.a)!, he], [vidToVertex.get(f.b)!, he.twin!]] as const) {
            // (Where the corner's first edge is another sheet's, on another
            // use of an edge there, it stays: a loose line drawn from the
            // corner next goes in that edge's fan.)
            const first = v.halfEdge;
            if (first && mesh.halfEdges.get(first.id) === first && first.twin!.vertex === v && !planeHalves.has(first)
                && !isDetachedWire(first) && collectVertexFans(v, ringBound, 'arrangementFaceSync/reconcile').flat().includes(out)) continue;
            setOutgoing(v, out);
        }
    }

    // 4. Faces — clear the plane's face state, then assign from the
    //    after-cells. Surviving cells reuse their matched Face OBJECT
    //    (identity/attribute survival); created cells mint a new Face;
    //    every plane face not carried forward dies. Cluster mode:
    //    constraint edges' foreign halves keep their side-face
    //    pointers untouched.
    for (const he of fragToHe.values()) {
        setHalfEdgeFace([he, he.twin!].filter((h) => !ctx.foreignHalfIds.has(h.id)), null);
    }

    const survivedFace = keptFaces(ctx.beforeStructure, ctx.cellFace, after, diff, ctx.keepLargestPiece ? plan.voidAfter : null, ctx.keepPiece?.(after));

    const sources = ctx.undivided ? new Map([...ctx.cellFace, ...ctx.undivided]) : ctx.cellFace;
    const assignments: Array<{ rec: (typeof after.cells)[number]; face: Face; isNew: boolean }> = [];
    const keptFaceIds = new Set<string>();
    for (const rec of after.cells) {
        // Void cells carry NO face (ADR-080 Phase 2, second slice):
        // their interior wire structure was threaded above with
        // `face = null` (cleared in step 4's reset), and their hole-rim
        // boundary belongs to the annulus face's inner loop / the
        // tunnel walls. Skipping here is what keeps a through-hole
        // uncapped.
        if (plan.voidAfter.has(rec.cell.id)) continue;
        const existing = survivedFace.get(rec.cell.id) ?? joinedFace(ctx.beforeStructure, ctx.cellFace, rec.cell, diff);
        const source = existing === null ? splitSourceFace(ctx.beforeStructure, sources, rec.cell) : null;
        const face: Face = existing ?? newFace({
            id: newEntityId(),
            outerLoop: null,
            innerLoops: [],
            surface: { kind: 'planar' },
            // ADR-128 D2: a split face's parts keep its tags (and its color, ruled 2026-12-17, and where it came from).
            ...(source?.tags ? { tags: source.tags } : {}),
            // Hide and Show: every part of a hidden face stays hidden.
            ...(source?.hidden ? { hidden: true as const } : {}),
            ...(source?.color ? { color: source.color } : {}), ...(source?.source ? { source: source.source } : {}),
        });
        keptFaceIds.add(face.id);
        assignments.push({ rec, face, isNew: existing === null });
    }

    noteArrangementLineage(ctx.beforeStructure, sources, assignments, [...ctx.planeFaceIds].filter((fid) => !keptFaceIds.has(fid) && mesh.faces.has(fid)));
    for (const fid of ctx.planeFaceIds) {
        if (keptFaceIds.has(fid) || !mesh.faces.has(fid)) continue;
        mesh.spatialIndex.remove(fid);
        mesh.faces.delete(fid);
    }

    // Faces whose cycles carried a slit excursion (ADR-109 phase 4: its
    // darts become wires; a bridge's island becomes an inner loop once the
    // wires are detached, step 4b).
    const facesWithSlits = new Set<Face>();
    const toIndex: Face[] = [];
    for (const { rec, face, isNew } of assignments) {
        setInnerLoops(face, []);

        /**
         * Assign `face` along one cycle. Slit darts (reverse dart in the
         * same cycle) are wires: no face on either half (ADR-109 phase 4).
         * The cycle is rotated to start at a non-slit dart. Returns the
         * first non-slit half-edge (loop anchor) and the non-slit path in
         * walk order. An outer cycle with slits starts on the outline
         * (`cycleStart`).
         */
        const assignCycle = (cyc: DartRec[], outer = false, parted = false): { anchor: HalfEdge | null; simple: HalfEdge[] } => {
            const keys = new Set(cyc.map(dartKey));
            const startIdx = cycleStart(cyc, keys, outer ? ctx.arr : null, parted);
            const rotated = startIdx <= 0 ? cyc : [...cyc.slice(startIdx), ...cyc.slice(0, startIdx)];
            let anchor: HalfEdge | null = null;
            const simple: HalfEdge[] = [];
            for (const d of rotated) {
                const he = dartHalfEdge(fragToHe, d);
                if (keys.has(reverseDartKey(d))) {
                    setHalfEdgeFace([he], null);
                    facesWithSlits.add(face);
                } else {
                    setHalfEdgeFace([he], face);
                    if (!anchor) anchor = he;
                    simple.push(he);
                }
            }
            return { anchor, simple };
        };

        const own = (cyc: DartRec[]) => (skip ? cyc.filter((d) => !skip.has(dartKeyOf(d.frag, d.forward))) : cyc);
        const takesIn = plan.absorbed?.find((a) => a.cell === rec.cell.id);
        if (takesIn) {
            const { outline, holes } = takenInLoops(
                takesIn,
                (vid) => ctx.arr.vertexPosition(vid),
                (frag) => ctx.arr.fragmentCurve(frag),
            );
            setOuterLoop(face, assignCycle(outline, true).anchor);
            for (const cyc of holes) {
                const hole = assignCycle(cyc);
                if (hole.anchor) face.innerLoops.push(hole.anchor);
            }
            face.surface = { kind: 'planar' };
            invalidateFaceSimpleCache(mesh, face);
            if (isNew) mesh.faces.set(face.id, face);
            toIndex.push(face);
            continue;
        }
        const outerCycle = own(after.cycles[rec.outerCycle]);
        // (The foot of a sheet standing on the plane can join the outline to
        // an island as a wire does: without its halves they are two loops.)
        const parted = outerCycle.length < after.cycles[rec.outerCycle].length;
        if (parted) facesWithSlits.add(face);
        const outer = assignCycle(outerCycle, true, parted);
        setOuterLoop(face, outer.anchor);

        for (let k = 0; k < rec.holeCycles.length; k++) {
            // Zero-area contours are detached wire TREES floating in the
            // cell — kept as plain wires (`face = null`, threaded from
            // the dart cycle, skipped here). Only genuine CW hole
            // contours register as `innerLoops`.
            //
            // A floating wire tree and a boundary-attached excursion are
            // the same thing since ADR-109 phase 4: wires, detached, in
            // no face loop — the kernel's own draw leaves them so too.
            if (signedAreaSign(rec.cell.holes[k]) === 0) continue;
            const hole = assignCycle(own(after.cycles[rec.holeCycles[k]]));
            if (hole.anchor) face.innerLoops.push(hole.anchor);
        }

        // Surface — the detectFace polarity (ADR-003): rulable 4-loops
        // get a quad-ruled descriptor, everything else planar.
        face.surface =
            outer.simple.length === 4 && mesh.canBeRuledQuad(outer.simple)
                ? makeQuadRuledSurface(outer.simple)
                : { kind: 'planar' };
        // ADR-108 K6: a quad whose threaded loop also runs out along a
        // curved slit (an arc wire hanging in it) cannot be ruled — every
        // non-rail edge of a ruled face's loop is a ruling, and rulings
        // are straight (validator rule 7b).
        if (face.surface.kind === 'ruled' && ctx.arr.curvedFragmentCount > 0) {
            const { railA, railB } = face.surface;
            const curvedNonRail = after.cycles[rec.outerCycle].some((d) => {
                const h = dartHalfEdge(fragToHe, d);
                return h !== railA && h !== railB && h.curve.type !== 'line';
            });
            if (curvedNonRail) face.surface = { kind: 'planar' };
        }

        invalidateFaceSimpleCache(mesh, face);
        if (isNew) mesh.faces.set(face.id, face);
        toIndex.push(face);
    }

    // 4b. ADR-109 phase 4 — a plane wire left with no face on either
    //     side is a free wire: detached (in both vertex rings, in no
    //     `.next` chain), as the kernel's own draw leaves it. Step 3
    //     threaded it from the arrangement's dart cycles.
    for (const he of fragToHe.values()) {
        if (he.face === null && he.twin && he.twin.face === null) {
            detachWire(he, mesh.loopWalkBound(), 'reconcile');
        }
    }
    // A face whose cycle ran out along a slit: once the wires are out of
    // the threading, a bridge's island is a cycle of its own. Collect the
    // face's loops again (`rebuildFaceRegion`: the outline is the loop
    // that runs counter-clockwise, the islands are inner loops).
    for (const face of facesWithSlits) {
        if (!mesh.faces.has(face.id)) continue;
        rootIslandLoops(face, fragToHe.values(), mesh.loopWalkBound());
        // (A loose line of the plane the arrangement left out stands in its corner's ring where it did.)
        turnLooseRingsToFace(mesh, face);
        rebuildFaceRegion(mesh, face);
    }

    // The faces are indexed once their loops are whole: a face whose
    // cycle ran out along a slit is not until the slit is detached and
    // its region rebuilt above (the loop walk throws on a broken loop).
    for (const face of toIndex) if (mesh.faces.get(face.id) === face) mesh.reindexFace(face);

    for (const [v, wires] of leftAlone) {
        const [first, out] = [wires.find((w) => mesh.halfEdges.get(w.id) === w && w.rotationNext), v.halfEdge];
        if (!first || !out?.rotationNext) continue;
        if (!collectVertexFans(v, ringBound, 'arrangementFaceSync/reconcile').flat().includes(first)) spliceRings(first, out);
    }

    // An edge other uses share takes the new face into its ring.
    for (const he of fragToHe.values()) if (edgeStoresRadialRing(he)) requireRadialEdgeOps('reconcile').resortAndPair(mesh, he);

    // A solid's corner the plane's wires leave: the vertex sort places
    // them in the fan, now that they are detached.
    for (const r of plan.anchorRings ?? []) if (r.resort && r.vertex) relinkVertexRotation(mesh, r.vertex);

    // 4c. ADR-108 K6 — full circles (and ellipses). The kernel reads which way a
    //     self-loop half walks from the faces either side of it
    //     (`selfLoopArcForward`); the arrangement's forward dart is the
    //     circle's inside, walked counter-clockwise in the frame. When the
    //     inside half would walk the mesh's curve clockwise (a free circle
    //     drawn about the other normal), the edge gets the arrangement's
    //     counter-clockwise curve. A boundary (constraint) circle belongs to
    //     the solid as well and is never rewritten: its sense is the
    //     solid's, read the same way before and after.
    const frame = ctx.frame ?? SKETCH_FRAME;
    for (const f of liveFrags) {
        if (!f.curve || f.a !== f.b || ctx.constraintFragIds.has(f.id)) continue;
        const inside = fragToHe.get(f.id);
        if (!inside || (inside.curve.type !== 'arc' && inside.curve.type !== 'ellipse')) continue;
        if (selfLoopArcForward(inside) === arcRunsCounterClockwise(inside.curve, frame)) continue;
        const lifted = liftCurve(f.curve, frame);
        if (lifted.type !== inside.curve.type) continue;
        setEdgeCurve(inside, lifted);
    }

    // 5. Vertices stranded by the mutation (arrangement GC'd them).
    //    Defensive (Phase 2): never GC a vertex a surviving half-edge
    //    still references — repoint `vertex.halfEdge` at a live
    //    outgoing half instead. A no-op for gate-clean input in both
    //    modes; insurance against foreign geometry at a plane vertex.
    for (const [vid, v] of [...vidToVertex]) {
        if (liveVids.has(vid)) continue;
        vidToVertex.delete(vid);
        vertexToVid.delete(v.id);
        if (!mesh.vertices.has(v.id)) continue;
        let survivor: HalfEdge | null = null;
        for (const h of mesh.halfEdges.values()) {
            if (h.twin && h.twin.vertex === v) {
                survivor = h;
                break;
            }
        }
        if (survivor) {
            setOutgoing(v, survivor);
            continue;
        }
        setOutgoing(v, null);
        mesh.spatialIndex.remove(v.id);
        mesh.vertices.delete(v.id);
    }

    // 6. Constraint-surgery HEAL section (ADR-080 Phase 2, third slice —
    //    the T-split mirrored in time; slice-3 guardrails (c) + (d)). The
    //    reconcile above already produced a VALID mesh whose faces derive
    //    from the healed cells; each stranded boundary T-split point is a
    //    degree-2 collinear pass-through here. `mergeCollinearEdges` is
    //    the EXACT legacy KVE the eraser runs (twin-verified,
    //    ADR-002 rail-guarded): it fuses the two boundary children back —
    //    cluster side AND foreign side-wall side — into one edge, or
    //    declines (rail-bearing side face) leaving a benign collinear
    //    vertex, identical to legacy. Running it last, on a valid mesh,
    //    keeps it out of the wireframe diff (guardrail (c)).
    if (plan.healVids.length > 0) {
        const healVertexIds = new Set<string>();
        for (const vid of plan.healVids) {
            const v = vidToVertex.get(vid);
            if (v && mesh.vertices.has(v.id)) healVertexIds.add(v.id);
        }
        if (healVertexIds.size > 0) {
            new MergeController(mesh).mergeCollinearEdges(healVertexIds);
        }
    }
}


// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** @internal */
export function dartHalfEdge(fragToHe: Map<number, HalfEdge>, d: DartRec): HalfEdge {
    const pair = fragToHe.get(d.frag);
    if (!pair || !pair.twin) {
        throw new Error(`ArrangementFaceSync: no mesh half-edge for fragment ${d.frag}`);
    }
    return d.forward ? pair : pair.twin;
}

/** @internal */
export function pointSegDistSq2D(px: number, py: number, a: Vector3, b: Vector3): number {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const len2 = abx * abx + aby * aby;
    let t = len2 === 0 ? 0 : ((px - a.x) * abx + (py - a.y) * aby) / len2;
    t = Math.max(0, Math.min(1, t));
    const qx = a.x + t * abx;
    const qy = a.y + t * aby;
    return (px - qx) * (px - qx) + (py - qy) * (py - qy);
}

/** Even-odd 2D containment of `p` in `face`'s trimmed region (simple outer − holes). 
 * @internal
 */
export function faceContainsXY(mesh: HalfEdgeMesh, face: Face, p: Pt): boolean {
    if (faceHasCurvedEdge(mesh, face)) {
        // ADR-108 K6: the face's boundary read on its curves.
        const loops = faceLoops2D(mesh, face, SKETCH_FRAME);
        if (loops.length === 0 || loops[0].length < 3) return false;
        if (!pointInLoop2D(p.x, p.y, loops[0])) return false;
        for (let i = 1; i < loops.length; i++) {
            if (loops[i].length >= 3 && pointInLoop2D(p.x, p.y, loops[i])) return false;
        }
        return true;
    }
    const outer = mesh.getFaceVertices(face, 'outer');
    if (outer.length < 3) return false;
    const poly: Point2D[] = outer.map((v) => [v.position.x, v.position.y]);
    if (!pointInLoop2D(p.x, p.y, poly)) return false;
    for (let i = 0; i < face.innerLoops.length; i++) {
        const hole = mesh.getFaceVertices(face, i).map(
            (v): Point2D => [v.position.x, v.position.y],
        );
        if (hole.length >= 3 && pointInLoop2D(p.x, p.y, hole)) return false;
    }
    return true;
}

/**
 * A Bézier lifted from the plane, its end control points at the vertices
 * its edge joins. The plane takes in a vertex up to its tolerance off it
 * and leaves the vertex where it was, while the curve is lifted onto the
 * plane; a piece of a curve has a narrower end band than the whole had
 * (validator rule 31), so its ends go to the vertices exactly (fuzz hunt
 * bucket 1f17676818).
 */
function endingAtVertices(curve: EdgeCurve, va: Vertex, vb: Vertex): EdgeCurve {
    if (!isBezierKind(curve)) return curve;
    const first = curve.controls[0];
    const forward = first.distanceToSquared(va.position) <= first.distanceToSquared(vb.position);
    return forward ? bezierKindWithEnds(curve, va.position, vb.position) : bezierKindWithEnds(curve, vb.position, va.position);
}
