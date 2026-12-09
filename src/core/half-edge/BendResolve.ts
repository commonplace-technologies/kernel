/**
 * ADR-100 (a bent face re-solves its neighbors) Phases 1–3 — the
 * re-solve of a Move, a Rotate or a Scale.
 *
 * The gesture takes a set of vertices **M** to targets: a Move by one
 * vector **d**, a Rotate or a Scale by one affine map. A face with some
 * but not all of its vertices in **M** is *straddling*; when its moved
 * corners no longer share a plane it *bends*. The ruling
 * (2026-09-30) is that a bend re-solves the neighborhood geometrically.
 * It is never triangulated.
 *
 * The unknowns are face planes; vertices are where planes meet (the
 * vertex solve is `PlaneResolve.solvePlaneVertex`, shared with ADR-101).
 *
 *  - Every vertex in **M** is **pinned**: it lands exactly on its target.
 *    So a face with every vertex in **M** (**carried**) keeps its shape
 *    and goes where the gesture takes it, and its neighbors lean (the decision of 2026-10-17, the "B reading"; until then a
 *    carried face moved its plane and re-trimmed to neighbors that held
 *    theirs, Option A).
 *  - A straddling face a pinned vertex takes out of its plane is
 *    **free** (ring one): its new plane passes through its pinned targets
 *    and otherwise changes as little as possible — it minimizes how far
 *    the face's other corners are carried off the old plane (squared,
 *    measured along the old normal). Each fit is a closed-form linear
 *    least-squares solve: no iteration.
 *  - Every other face is **held**.
 *  - Every other vertex of a free face is **derived**: the point where
 *    its incident planes meet.
 *
 * Phase 2 (decision of 2026-10-17):
 *
 *  - **A corner of more than three faces** whose planes no longer meet
 *    at one point holds where it is, and every free face through it must
 *    pass through it (it joins that face's pins), so the planes stay
 *    concurrent.
 *  - **One more ring (Q5).** Where a free face and a held one in the same
 *    plane would have to part at a corner of ring one, the held ones there
 *    are released: they follow the corners they share with ring one
 *    (each goes where the planes that are not released put it) and are
 *    fitted as ring one is. A conflict in ring two is refused.
 *  - **Holes and wires** of a free face ride its plane: they are carried
 *    by the least rotation from the old plane to the new one. An island
 *    in the hole goes with them; walls of the hole cannot, and refuse.
 *
 * Phase 3 (Q4, "split and weld"):
 *
 *  - **Split.** A corner of four faces that cannot stay one point (a
 *    free face cannot pass through it as well as its targets) splits
 *    into two corners of three planes each, joined by a new edge (MEV,
 *    `PlaneResolve.planCornerSplit`); `splits` names them.
 *  - **Weld.** An edge the result shrinks to nothing has its two ends
 *    made one corner (KEV), where both its faces keep three corners;
 *    `welds` names them. An edge whose ends pass each other is still
 *    refused.
 *
 * The topology is the caller's to make, on the mesh at the gesture's
 * start, before any vertex moves (`BendEdits.applyBendEdits`).
 *
 * When nothing bends, the answer is `translate` and the caller keeps its
 * plain vertex transform, byte for byte (the fast path). A carried face
 * moves the same way on both paths, so crossing from one to the other
 * mid-drag does not step.
 *
 * What is refused, typed, instead of guessed: a corner whose planes will
 * not meet and cannot split (`needs-new-edge`), a collapsing edge that
 * cannot weld or turns round, an inverting face, a curved or
 * curved-edged face beside the move (`curved-neighbor`, ADR-100 D5),
 * a hole whose sides would bend (`holed-face`). ADR-124 (Phase 4) answers
 * one curved case first: given the map, a face tilted on a cylinder
 * holds the cylinder (`CylinderHold`) unless `curved` is `follow`.
 *
 * Pure kernel: reads the mesh, writes nothing into it (the moved corners
 * are read where the gesture puts them, never written there and back),
 * and changes no topology. Geometric self-intersection with a non-adjacent
 * face is not checked (ADR-100 D4), as elsewhere in the kernel.
 */
import { Matrix4, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { facesAroundVertex, planarStraightNormal, planCornerSplit, solvePlaneVertex, type PlaneRate } from './PlaneResolve';
import { TOLERANCES } from '../math/KernelTolerances';
import { isFaceOuterLoopPlanar } from './PointLocation';
import { hasHolesOrWires, ridingComponent, STRANDED_HOLE, strandedInnerLoops } from './BendInnerLoops';
import { collectVertexFans } from './RadialRingCore';
import { faceRegionWires } from './FaceRegion';
import { sortInMeshOrder } from './LocalReach';
import { planRuledChain, type RuledChainPlan } from './RuledChain';
import { planFold, type FoldChord } from './FoldBend';
import { planCylinderHold, type HeldCurve } from './CylinderHold';
import { fitPlaneThroughPinned, type BendPlane } from './BendPlaneFit';
import { partAt, planCornerTree, planOfOption, type CornerPlan } from './BendCornerTree';
import { bilinearTurnsOver, classifyOperand, closingWelds, faceExtent, leastRotation, loopNormal, signedArea2, weldOf } from './BendGeometry';
import { curveInterior, flatCurvedHolds, flatCurvedNormal, leavesPlane, recutRims, recutsOnCylinders, rulingPlanes, wallMovesOnlyRimEnds, type CylinderRecut } from './BendCurvedHold';

/**
 * Why a bending Move cannot be re-solved. The first six are ADR-100 D4's
 * vocabulary.
 * @internal
 */
export type BendResolveRejectionReason =
    /** A face would turn over, or lose its area. */
    | 'face-inverts'
    /** An edge would shrink to nothing, or its ends would pass each other. */
    | 'edge-collapses'
    /** More than three planes meet at a corner and would not stay at one point. */
    | 'needs-new-edge'
    /** Planes at a corner are too nearly parallel, or a face's new plane is not determined. */
    | 'ill-conditioned'
    /** The planes the move asks for contradict each other within one ring. */
    | 'over-constrained'
    /** A face beside the move is curved, or has a curved edge, and cannot hold a plane. */
    | 'curved-neighbor'
    /** A face that would change plane has a hole whose sides, or a curved line, cannot follow it. */
    | 'holed-face'
    /** Fold: a bent face has holes, wires or no diagonal that keeps its pieces flat. */
    | 'cannot-fold';

/**
 * A typed refusal of a bending Move. Returned, never thrown.
 * @internal
 */
export class BendResolveRejection extends Error {
    readonly reason: BendResolveRejectionReason;
    readonly faceIds: readonly string[];
    readonly vertexIds: readonly string[];

    constructor(
        reason: BendResolveRejectionReason,
        message: string,
        faceIds: readonly string[] = [],
        vertexIds: readonly string[] = [],
    ) {
        super(message);
        this.name = 'BendResolveRejection';
        this.reason = reason;
        this.faceIds = faceIds;
        this.vertexIds = vertexIds;
    }
}

/**
 * What the moved vertex set is, read from the topology.
 * @internal
 */
export type MoveOperandClass = 'vertex' | 'edge' | 'face' | 'mixed';

/**
 * How many closed-form evaluations one solve made. The perf gate reads
 * these counts, never wall-clock time.
 * @internal
 */
export interface BendResolveCounts {
    /** Straddling faces tested for a bend. */
    bendTests: number;
    /** Free planes fitted. */
    planeFits: number;
    /** Derived vertices intersected. */
    vertexSolves: number;
}

/**
 * The outcome of {@link resolveMoveBend}.
 * @internal
 */
export type MoveBendResult =
    | {
        /** Nothing bends: the plain translate is the solve. */
        kind: 'translate';
        operand: MoveOperandClass;
        /**
         * ADR-124 Q1: a cylinder beside the move could be held instead
         * (`curved: 'hold'`); this is the other reading, the cylinder
         * moving with the face. Absent when no cylinder could be held.
         */
        holds?: true;
        /** Flat faces left to twist (`letItBend`), empty when nothing bends. */
        twistedFaceIds: readonly string[];
        /**
         * The faces of more than four corners among them, with the rulings
         * that make each a `ruled-chain` face ({@link applyRuledChains},
         * ADR-100 amendment). Absent when there are none.
         */
        chains?: readonly RuledChainPlan[];
        /** `ruled-chain` faces the transform puts back in a plane: `planar` again. */
        flattened?: readonly string[];
        /**
         * The creases of the bent quads whose twist would turn over
         * ({@link bilinearTurnsOver}): they fold instead ({@link applyFold}).
         * Absent when there are none.
         */
        chords?: readonly FoldChord[];
        /** Q4: edges the plain transform closes up, welded ({@link closingWelds}). Absent when there are none. */
        welds?: readonly BendWeld[];
        counts: BendResolveCounts;
    }
    | {
        /** A face would bend, and the neighborhood re-solved. */
        kind: 'resolved';
        operand: MoveOperandClass;
        /** Where every displaced vertex goes (fresh vectors, by vertex id). */
        positions: Map<string, Vector3>;
        /** The faces a plain translate would have bent. */
        bentFaceIds: readonly string[];
        /** The faces whose plane the solve changed (carried faces excluded). */
        freeFaceIds: readonly string[];
        /** The faces with every vertex moved: they keep their shape and go where the gesture takes them. */
        carriedFaceIds: readonly string[];
        /**
         * Phase 3 (decision 2026-10-17, Q4): corners that split, each
         * into two joined by a new edge ({@link applyBendEdits}). Absent
         * when there are none.
         */
        splits?: readonly BendSplit[];
        /** Phase 3 (Q4): edges that weld, their two ends one corner. Absent when there are none. */
        welds?: readonly BendWeld[];
        /** Phase 2 (Q5): the faces of the second ring the solve released. Absent when there are none. */
        grownFaceIds?: readonly string[];
        /**
         * ADR-124 Q1 (decision 2026-10-29): a face tilted on a cylinder
         * holds it, and its rim becomes these curves, written after the
         * vertices move ({@link applyHeldCurves}). Present only for a hold.
         */
        heldCurves?: readonly HeldCurve[];
        /** ADR-124 Q1: the cylinder walls a hold keeps where they are. */
        heldWallIds?: readonly string[];
        /** ADR-124 Q1: a hold could answer this gesture (the result is one, or another reading). */
        holds?: true;
        counts: BendResolveCounts;
    }
    | {
        /**
         * Fold (ADR-100 amendment, 2026-10-19): the bent faces are creased
         * so each piece stays flat; every vertex goes to its target.
         */
        kind: 'folded';
        operand: MoveOperandClass;
        /** The creases to make on the mesh at the gesture's start ({@link applyFold}). */
        chords: readonly FoldChord[];
        /** The faces a plain transform would have bent, now creased. */
        bentFaceIds: readonly string[];
        /** How many crease choices there are: the most any bent face has (`foldVariant`). */
        variants: number;
        /** ADR-124 Q1: a cylinder beside the move could be held instead. */
        holds?: true;
        counts: BendResolveCounts;
    }
    | {
        /** A face would bend, and the re-solve cannot answer it. */
        kind: 'refused';
        operand: MoveOperandClass;
        rejection: BendResolveRejection;
        bentFaceIds: readonly string[];
        /** ADR-124 Q1: a cylinder beside the move could be held instead (a reading that may answer). */
        holds?: true;
        counts: BendResolveCounts;
    };

/**
 * Phase 3 (decision 2026-10-17, Q4) — a corner of four faces that
 * cannot stay one point splits into two, joined by a new edge (MEV). By
 * ids on the mesh at the gesture's start, so it can be made there
 * ({@link applyBendEdits}) before the vertices move.
 * @internal
 */
export interface BendSplit {
    /** The corner. It keeps its id, and goes to its own entry in `positions`. */
    vertexId: string;
    /** Its outgoing half-edges that go to the new corner. */
    goEdgeIds: readonly string[];
    /** Or those between these pairs of faces (a tree's later clips go with edges an earlier one made). */
    goBetween?: readonly (readonly [string, string])[];
    /** The two faces that gain the new edge (they were opposite at the corner). */
    faceIds: readonly [string, string];
    /** Where the new corner goes. */
    position: Vector3;
}

/**
 * Phase 3 (Q4) — an edge that would shrink to nothing welds: its two ends
 * become one corner (KEV). `dropId` is removed; `keepId` takes its edges
 * and goes to its entry in `positions` (or stays, when it has none).
 * @internal
 */
export interface BendWeld {
    keepId: string;
    dropId: string;
}

/**
 * Options for {@link resolveMoveBend}.
 * @internal
 */
export interface MoveBendOptions {
    /**
     * How a bend is answered (ADR-100 amendment, 2026-10-19): `twist`
     * leaves the bent faces to the plain transform as ruled surfaces
     * (ADR-003's bilinear twist for a quad, a `ruled-chain` face for one
     * with more corners), `flat` re-solves the neighbors, `fold` creases the bent
     * faces. Overrides `letItBend` when given.
     */
    mode?: BendMode;
    /**
     * ADR-124 Q1 (decision 2026-10-29): how a cylinder beside a tilted
     * face answers. `hold` (the default) keeps it where it is and the rim
     * becomes an ellipse; `follow` moves it with the face (the plain
     * transform: the rim stays a circle and the wall becomes ruled). Needs
     * `matrix`.
     */
    curved?: 'hold' | 'follow';
    /** The gesture's affine map (a Rotate's or a Scale's), which a hold reads the tilt from. */
    matrix?: Matrix4;
    /**
     * Under `fold`, which of the equally good first creases each bent face
     * takes (ADR-100 amendment A6; `Tab` steps it). 0, the default, is the
     * dog-ear. Taken modulo each face's count of alternatives.
     */
    foldVariant?: number;
    /**
     * ADR-100 D6, the twist (the default of Move since the ruling
     * of 2026-10-02, and of Rotate and Scale since the decision of
     * 2026-10-17; `Tab` turns it off for a gesture). When every face that
     * would bend is a flat `ruled` quad, the quads are left to the plain
     * transform (ADR-003's bilinear twist). A face with more than four
     * straight-edged corners twists as a `ruled-chain` face
     * (decision 2026-10-19: the default deforms to a ruled surface); one with a
     * hole, a wire or a curved edge has no twist kind, and if one would
     * bend, the neighborhood re-solves as it does without this option.
     */
    letItBend?: boolean;
}

/**
 * The three answers to a bend (ADR-100 amendment, 2026-10-19).
 * @internal
 */
export type BendMode = 'twist' | 'flat' | 'fold';

/** A plane `n · x = c` with a unit normal. */
type Plane = BendPlane;

/** An edge has collapsed at this fraction of its starting length; a face at the square of it. */
const COLLAPSED_EDGE = TOLERANCES.planeResolveCollapse;
const COLLAPSED_AREA = COLLAPSED_EDGE * COLLAPSED_EDGE;
/** A plane rate under this (per unit of the move's length) is no motion at all. */
const SAME_RATE = TOLERANCES.planeResolveAgreement;
/** `sin²` between two faces under which their shared edge has no stable direction. */
const MIN_SIN_SQ = TOLERANCES.planeResolveMinSinSq;

/** Every vertex on a face's boundary: outer loop (embedded wires included) and holes. */
function faceVertices(mesh: HalfEdgeMesh, face: Face): Set<Vertex> {
    const out = new Set<Vertex>();
    for (const he of mesh.getFaceHalfEdges(face, 'all')) out.add(he.vertex);
    return out;
}

export { fitPlaneThroughPinned } from './BendPlaneFit';

export { bilinearTurnsOver } from './BendGeometry';

/**
 * Decide what a Move of `movedVertexIds` by `delta` does to the planar
 * faces around it, on the mesh **as it is before the edit**: the Move
 * case of {@link resolveBend}.
 *
 * @internal
 */
export function resolveMoveBend(
    mesh: HalfEdgeMesh,
    movedVertexIds: Iterable<string>,
    delta: Vector3,
    options: MoveBendOptions = {},
): MoveBendResult {
    const targets = new Map<string, Vector3>();
    for (const id of movedVertexIds) {
        const v = mesh.vertices.get(id);
        if (v) targets.set(id, v.position.clone().add(delta));
    }
    return resolveBend(mesh, targets, options);
}

/**
 * Decide what taking each vertex in `targets` to its target does to the
 * planar faces around it, on the mesh **as it is before the edit**. The
 * targets are the image of the vertices under one gesture: a Move's
 * translation, or a Rotate's or a Scale's affine map. Only straddling
 * faces are tested for a bend; a face with every vertex in `targets` is
 * taken to stay flat, as it does under an affine map.
 *
 * Returns `translate` when no planar face bends (the caller's plain
 * transform stands), `resolved` with the position of every vertex the
 * re-solve displaces (the targets included), or `refused` with a typed
 * reason. The mesh is left exactly as it was.
 *
 * @internal
 */
export function resolveBend(
    mesh: HalfEdgeMesh,
    targets: ReadonlyMap<string, Vector3>,
    options: MoveBendOptions = {},
): MoveBendResult {
    const counts: BendResolveCounts = { bendTests: 0, planeFits: 0, vertexSolves: 0 };
    const moved = new Map<Vertex, Vector3>();
    for (const [id, p] of targets) {
        const v = mesh.vertices.get(id);
        if (v) moved.set(v, p);
    }
    // The gesture's length: its largest displacement. Plane rates below
    // are per unit of it.
    let length = 0;
    for (const [v, p] of moved) length = Math.max(length, v.position.distanceTo(p));
    const walkBound = mesh.halfEdges.size + 1;

    // ── Partition the faces around the move ────────────────────────────
    const aroundCache = new Map<Vertex, Set<Face>>();
    const around = (v: Vertex): Set<Face> => {
        let faces = aroundCache.get(v);
        if (!faces) {
            faces = facesAroundVertex(v, walkBound);
            aroundCache.set(v, faces);
        }
        return faces;
    };
    const boundaryCache = new Map<Face, Set<Vertex>>();
    const boundary = (face: Face): Set<Vertex> => {
        let vs = boundaryCache.get(face);
        if (!vs) {
            vs = faceVertices(mesh, face);
            boundaryCache.set(face, vs);
        }
        return vs;
    };

    const touching = new Set<Face>();
    for (const v of moved.keys()) for (const face of around(v)) touching.add(face);
    const carried: Face[] = [];
    const straddling: Face[] = [];
    for (const face of touching) {
        let all = true;
        for (const v of boundary(face)) if (!moved.has(v)) { all = false; break; }
        (all ? carried : straddling).push(face);
    }
    const onCarried = new Set<Vertex>();
    for (const face of carried) for (const v of boundary(face)) onCarried.add(v);
    const loose = new Set<Vertex>();
    for (const v of moved.keys()) if (!onCarried.has(v)) loose.add(v);
    const operand = classifyOperand(new Set(moved.keys()), carried, loose, walkBound);

    // ADR-124 Q1 (decision 2026-10-29): a face tilted on a cylinder
    // holds the cylinder (the default; a tilt about a line through its
    // corners moves none of them, so this comes before the test for a
    // move at all). The plain transform, which moves the cylinder with
    // the face, is the other reading.
    const hold = options.matrix ? planCylinderHold(mesh, targets, options.matrix) : null;
    if (hold && options.curved !== 'follow') {
        return {
            kind: 'resolved', operand, positions: hold.positions,
            bentFaceIds: [], freeFaceIds: [hold.faceId], carriedFaceIds: [],
            heldCurves: hold.curves, heldWallIds: hold.wallIds, holds: true, counts,
        };
    }
    const holds = hold ? { holds: true as const } : {};

    // Q4 for the plain transform: an edge it closes up welds, or the move is refused.
    const closeUp = (r: MoveBendResult & { kind: 'translate' }): MoveBendResult => {
        const c = closingWelds(mesh, moved);
        if ('blocked' in c) return { kind: 'refused', operand, bentFaceIds: [], counts, rejection: new BendResolveRejection('edge-collapses', 'An edge would shrink to nothing.', c.face ? [c.face.id] : [], c.blocked.map((v) => v.id)), ...holds };
        return c.welds.length > 0 ? { ...r, welds: c.welds } : r;
    };
    if (!(length > 0) || straddling.length === 0) return closeUp({ kind: 'translate', operand, twistedFaceIds: [], counts, ...holds });

    // Face planes before the edit (null: not planar with straight edges).
    const oldNormal = new Map<Face, Vector3 | null>();
    const normalOf = (face: Face): Vector3 | null => {
        let n = oldNormal.get(face);
        if (n === undefined) {
            n = planarStraightNormal(mesh, face);
            oldNormal.set(face, n);
        }
        return n;
    };
    for (const face of touching) normalOf(face);
    // A flat face with a curved edge holds its plane rigid (D5, BendCurvedHold).
    const flatCurved = new Map<Face, Vector3 | null>();
    const heldNormalOf = (face: Face): Vector3 | null => {
        const n = normalOf(face);
        if (n) return n;
        if (!flatCurved.has(face)) flatCurved.set(face, flatCurvedNormal(mesh, face));
        return flatCurved.get(face)!;
    };

    // ── Which straddling planar faces would the plain transform bend? ──
    // Asked of the kernel's own planarity predicate, on the moved
    // corners, so "bends" here and "planar" everywhere else cannot drift.
    const mode: BendMode = options.mode ?? (options.letItBend ? 'twist' : 'flat');
    const bent: Face[] = [];
    // A twisted n-sided face the gesture puts back in a plane is planar again.
    const flattened: string[] = [];
    // Read at the moved corners, never written there and back: a classifier
    // that writes leaves a journaled change behind.
    const movedAt = (v: Vertex): Vector3 | undefined => moved.get(v);
    for (const face of straddling) {
        if (face.surface.kind === 'ruled-chain' && isFaceOuterLoopPlanar(mesh, face, TOLERANCES.facePlanarity, movedAt)) flattened.push(face.id);
        // Kept flat, a flat face with a curved edge bends when a corner
        // leaves its plane (it takes the twist otherwise, as it always did).
        const n = mode === 'flat' ? heldNormalOf(face) : normalOf(face);
        if (!n) continue;
        counts.bendTests++;
        if (normalOf(face) ? !planarStraightNormal(mesh, face, movedAt) : leavesPlane(mesh, face, n, movedAt)) bent.push(face);
    }
    const stranded = strandedInnerLoops(mesh, straddling.filter((f) => !normalOf(f) && hasHolesOrWires(mesh, f)), moved);
    if (stranded.length > 0) return { kind: 'refused', operand, bentFaceIds: stranded, counts, rejection: new BendResolveRejection('holed-face', STRANDED_HOLE, stranded), ...holds };

    const flat = flattened.length > 0 ? { flattened } : {};
    if (bent.length === 0) return closeUp({ kind: 'translate', operand, twistedFaceIds: [], counts, ...flat, ...holds });
    // D6: flat quads twist when every bent face is one. A bent face with
    // no twist kind (more than four corners, holes, wires) sends the
    // whole neighborhood to the re-solve below.
    if (mode === 'fold') {
        const targetsById = new Map<string, Vector3>();
        for (const [v, p] of moved) targetsById.set(v.id, p);
        const plan = planFold(mesh, bent, targetsById, options.foldVariant ?? 0);
        if ('unfoldable' in plan) {
            return {
                kind: 'refused',
                operand,
                bentFaceIds: bent.map((f) => f.id),
                counts,
                rejection: new BendResolveRejection(
                    'cannot-fold',
                    'A face with a hole or a drawn line on it cannot be folded yet.',
                    [plan.unfoldable.id],
                ),
                ...holds,
            };
        }
        return { kind: 'folded', operand, chords: plan.chords, bentFaceIds: bent.map((f) => f.id), variants: plan.variants, counts, ...holds };
    }
    if (mode === 'twist') {
        // A quad twists as ADR-003's bilinear patch; a straight-edged face
        // with more corners as the least-twisted ruled surface through
        // them (`RuledChain.ts`).
        const targetsById = new Map<string, Vector3>();
        for (const [v, p] of moved) targetsById.set(v.id, p);
        const chains: RuledChainPlan[] = [];
        // A quad whose twist would turn over folds instead
        // (decision 2026-10-24: fold only when it would turn over).
        const chords: FoldChord[] = [];
        const twisted: string[] = [];
        const twistable = bent.every((face) => {
            const loop = mesh.getFaceVertices(face, 'outer');
            if (face.surface.kind === 'ruled' && !hasHolesOrWires(mesh, face) && loop.length === 4) {
                if (bilinearTurnsOver(loop.map((v) => targetsById.get(v.id) ?? v.position))) {
                    const fold = planFold(mesh, [face], targetsById);
                    if (!('unfoldable' in fold)) {
                        chords.push(...fold.chords);
                        return true;
                    }
                }
                twisted.push(face.id);
                return true;
            }
            const plan = planRuledChain(mesh, face, targetsById);
            if (plan) {
                chains.push(plan);
                twisted.push(face.id);
            }
            return plan !== null;
        });
        if (twistable) {
            return closeUp({
                kind: 'translate', operand, twistedFaceIds: twisted, counts,
                ...(chains.length > 0 ? { chains } : {}), ...(chords.length > 0 ? { chords } : {}), ...flat, ...holds,
            });
        }
    }

    const bentFaceIds = bent.map((f) => f.id);
    const refuse = (
        reason: BendResolveRejectionReason,
        message: string,
        faces: Iterable<Face> = [],
        vertices: Iterable<Vertex> = [],
    ): MoveBendResult => ({
        kind: 'refused',
        operand,
        bentFaceIds,
        counts,
        rejection: new BendResolveRejection(
            reason, message, [...faces].map((f) => f.id), [...vertices].map((v) => v.id),
        ),
        ...holds,
    });

    // ── D5: a curved face beside a moved vertex cannot hold a plane ────
    // Unless it is carried whole, or is flat and holds rigid: the move
    // keeps its corners in its plane and moves no end of its curves.
    const scale = Math.max(length, faceExtent(mesh, touching));
    const pinTolerance = SAME_RATE * scale;
    const carriedSet = new Set(carried);
    // Or its curves all border cylinders, which hold while it changes plane.
    const onCylinders = new Set<Face>();
    const walls: Face[] = [];
    for (const face of touching) {
        if (normalOf(face) || carriedSet.has(face)) continue;
        const n = heldNormalOf(face);
        if (!n) walls.push(face);
        else if (!flatCurvedHolds(mesh, face, n, movedAt, pinTolerance) && recutsOnCylinders(mesh, face, carriedSet)) onCylinders.add(face);
        else if (!flatCurvedHolds(mesh, face, n, movedAt, pinTolerance)) {
            return refuse(
                'curved-neighbor',
                'A curved face beside this move cannot follow it, so the flat faces cannot be kept flat.',
                [face],
            );
        }
    }
    // A moved corner on a cylinder is an end of a rim the re-cut moves.
    for (const face of walls) {
        if (!wallMovesOnlyRimEnds(mesh, face, (he) => !!he.twin?.face && onCylinders.has(he.twin.face), movedAt, pinTolerance)) {
            return refuse(
                'curved-neighbor',
                'A curved face beside this move cannot follow it, so the flat faces cannot be kept flat.',
                [face],
            );
        }
    }

    // ── New planes: carried (where the gesture takes them) ─────────────
    const newPlane = new Map<Face, Plane>();
    for (const face of carried) {
        const loop = mesh.getFaceVertices(face, 'outer').map((v) => moved.get(v)!);
        const n = loopNormal(loop);
        newPlane.set(face, { n, c: n.dot(loop[0]) });
    }
    // Ring one: the straddling faces a pinned vertex takes out of plane.
    // Pinned corners that all move within a face's plane leave it where
    // it is (it holds).
    const ringOne: Face[] = [];
    for (const face of straddling) {
        const n = onCylinders.has(face) ? heldNormalOf(face) : normalOf(face);
        if (!n) continue;
        let leaves = false;
        for (const v of boundary(face)) {
            const p = moved.get(v);
            if (p && Math.abs(n.dot(p) - n.dot(v.position)) > TOLERANCES.facePlanarity) { leaves = true; break; }
        }
        if (leaves) ringOne.push(face);
    }

    // ── The region solve (Phase 1, with Phase 2's corners and ring) ────
    // Phase 1 fits each free face on its own and derives every other
    // corner where its planes meet. Where that fails, Phase 2 and 3 act
    // on the corner and the solve runs again:
    //  - more than three planes that no longer meet at one point: the
    //    corner stays where it is (`anchors`), and every free face
    //    through it must pass through it, so they stay concurrent;
    //  - a free face that cannot pass through its anchors as well as
    //    its targets: those corners split instead (Phase 3, `splitAt`;
    //    decision 2026-10-17, Q4);
    //  - coplanar faces asked to part at a corner of ring one: the held
    //    ones are released (ring two, `released`), and they follow that
    //    corner (`follow`), which goes where the planes that are not
    //    released put it. One more ring at most (Q5), then a refusal.
    const anchors = new Map<Vertex, Vector3>();
    const splitAt = new Set<Vertex>();
    const released = new Set<Face>();
    const follow = new Set<Vertex>();
    const followAt = new Map<Vertex, Vector3>();
    const solvedAt = new Map<Vertex, Vector3>();
    const ringOneCorners = new Set<Vertex>();
    for (const face of ringOne) for (const v of mesh.getFaceVertices(face, 'outer')) if (!moved.has(v)) ringOneCorners.add(v);
    const freeFaces = (): Face[] => [...ringOne, ...released];

    /** Fit one free face through its targets, anchors and followed corners. */
    const fit = (face: Face): 'ok' | 'inconsistent' | MoveBendResult => {
        const n = heldNormalOf(face)!;
        const outer = mesh.getFaceVertices(face, 'outer');
        const pins: Vector3[] = [];
        const pinned = new Set<Vertex>();
        for (const v of boundary(face)) {
            const p = moved.get(v);
            if (p) { pins.push(p.clone()); pinned.add(v); }
        }
        for (const v of outer) {
            const p = anchors.get(v) ?? followAt.get(v);
            if (p && !pinned.has(v)) { pins.push(p.clone()); pinned.add(v); }
        }
        const others: Vector3[] = [];
        for (const v of outer) if (!pinned.has(v)) others.push(v.position);
        // A face on cylinders moves least over its whole outline, curves included.
        if (!normalOf(face)) for (const he of mesh.getFaceHalfEdges(face, 'outer')) others.push(...curveInterior(mesh, he));
        counts.planeFits++;
        const fitted = pins.length === 0
            ? { ok: false as const, reason: 'ill-conditioned' as const }
            : fitPlaneThroughPinned(pins, others, { n, c: n.dot(outer[0].position) });
        if (!fitted.ok) {
            return refuse('ill-conditioned', 'A face\'s new plane is not determined by the corners that stay.', [face], pinned);
        }
        for (const p of pins) {
            if (Math.abs(fitted.plane.n.dot(p) - fitted.plane.c) > pinTolerance) return 'inconsistent';
        }
        newPlane.set(face, fitted.plane);
        return 'ok';
    };

    /** The planes through `v` as rates per unit of the move (held ones at rate 0). */
    const planesAt = (v: Vertex, skip?: ReadonlySet<Face>): PlaneRate[] | MoveBendResult => {
        const planes: PlaneRate[] = [];
        for (const face of around(v)) {
            if (skip?.has(face)) continue;
            const plane = newPlane.get(face);
            if (!plane) {
                const n = heldNormalOf(face);
                // A cylinder holds: a corner on it slides along its ruling.
                const ruling = !n && !carriedSet.has(face) ? rulingPlanes(mesh, face, v) : null;
                if (ruling) { planes.push(...ruling); continue; }
                if (!n) {
                    return refuse(
                        'curved-neighbor',
                        'A curved face beside this move cannot hold its plane, so the flat faces cannot be kept flat.',
                        [face],
                        [v],
                    );
                }
                planes.push({ normal: n, rate: 0 });
                continue;
            }
            let rate = (plane.c - plane.n.dot(v.position)) / length;
            if (Math.abs(rate) <= SAME_RATE) rate = 0;
            planes.push({ normal: plane.n, rate });
        }
        return planes;
    };
    const distinctPlanes = (planes: readonly PlaneRate[]): number => {
        const normals: Vector3[] = [];
        for (const p of planes) if (!normals.some((n) => 1 - Math.abs(n.dot(p.normal)) <= SAME_RATE)) normals.push(p.normal);
        return normals.length;
    };

    // Every round adds an anchor, a split or a released face, and none is
    // taken back except an anchor turned into a split, so the rounds are
    // bounded by twice the corners plus the faces of the region.
    const roundCap = 2 * mesh.vertices.size + mesh.faces.size + 2;
    for (let round = 0; ; round++) {
        if (round > roundCap) return refuse('over-constrained', 'The planes the move asks for contradict each other.', bent);
        for (const face of freeFaces()) newPlane.delete(face);
        followAt.clear();
        solvedAt.clear();
        let again = false;

        // Ring one, then the corners ring two follows, then ring two.
        const fitAll = (faces: readonly Face[]): MoveBendResult | null => {
            for (const face of faces) {
                const out = fit(face);
                if (out === 'ok') continue;
                if (out !== 'inconsistent') return out;
                const held = mesh.getFaceVertices(face, 'outer').filter((v) => anchors.has(v));
                if (held.length === 0) {
                    return refuse('over-constrained', 'A face would have to pass through more corners than one plane can.', [face]);
                }
                for (const v of held) { anchors.delete(v); splitAt.add(v); }
                again = true;
                return null;
            }
            return null;
        };
        const ringOneOut = fitAll(ringOne);
        if (ringOneOut) return ringOneOut;
        if (again) continue;
        for (const v of sortInMeshOrder(mesh.vertices, follow)) {
            const planes = planesAt(v, released);
            if (!Array.isArray(planes)) return planes;
            counts.vertexSolves++;
            const solved = solvePlaneVertex(planes);
            if (!solved.ok) return refuse('over-constrained', 'Two faces in one plane at a corner would have to part.', around(v), [v]);
            followAt.set(v, v.position.clone().addScaledVector(solved.rate, length));
        }
        const ringTwoOut = fitAll(sortInMeshOrder(mesh.faces, released));
        if (ringTwoOut) return ringTwoOut;
        if (again) continue;

        // The corners: pinned at their targets, the rest where planes meet.
        const derived = new Set<Vertex>();
        for (const face of freeFaces()) for (const v of mesh.getFaceVertices(face, 'outer')) if (!moved.has(v)) derived.add(v);
        for (const v of sortInMeshOrder(mesh.vertices, derived)) {
            if (anchors.has(v) || followAt.has(v) || splitAt.has(v)) continue;
            const planes = planesAt(v);
            if (!Array.isArray(planes)) return planes;
            if (planes.every((p) => p.rate === 0)) continue;
            counts.vertexSolves++;
            const solved = solvePlaneVertex(planes);
            if (solved.ok) {
                if (solved.rate.lengthSq() > 0) solvedAt.set(v, v.position.clone().addScaledVector(solved.rate, length));
                continue;
            }
            if (solved.reason === 'needs-new-edge' && distinctPlanes(planes) > 3) {
                // Phase 2: the corner holds, and its free faces meet there.
                anchors.set(v, v.position.clone());
                again = true;
                break;
            }
            if (solved.reason === 'coplanar-neighbor' && ringOneCorners.has(v) && !follow.has(v)) {
                // Phase 2, Q5: release the held faces at this corner that
                // lie in the plane of a face that moves, once. Each follows
                // every corner it shares with ring one.
                const moving = [...around(v)].map((face) => newPlane.get(face)).filter((p): p is Plane => !!p);
                let any = false;
                for (const face of around(v)) {
                    const n = normalOf(face);
                    if (newPlane.has(face) || !n) continue;
                    if (!moving.some((p) => 1 - Math.abs(p.n.dot(n)) <= SAME_RATE)) continue;
                    released.add(face);
                    any = true;
                    for (const u of mesh.getFaceVertices(face, 'outer')) if (ringOneCorners.has(u)) follow.add(u);
                }
                if (any) {
                    again = true;
                    break;
                }
            }
            const faces = around(v);
            if (solved.reason === 'needs-new-edge') {
                return refuse(
                    'needs-new-edge',
                    'More than three faces meet at a corner and would not stay at one point. The corner needs a new edge.',
                    faces,
                    [v],
                );
            }
            if (solved.reason === 'coplanar-neighbor') {
                return refuse('over-constrained', 'Two faces in one plane at a corner would have to part.', faces, [v]);
            }
            return refuse('ill-conditioned', 'Two faces at a corner are too nearly parallel to meet.', faces, [v]);
        }
        if (!again) break;
    }

    // ── Phase 3: the corners that split, each into two of three planes ──
    const positions = new Map<string, Vector3>();
    const next = new Map<Vertex, Vector3>();
    const place = (v: Vertex, p: Vector3) => { next.set(v, p); positions.set(v.id, p); };
    for (const [v, target] of moved) place(v, target.clone());
    for (const [v, p] of followAt) place(v, p);
    for (const [v, p] of solvedAt) place(v, p);
    const splitPlans = new Map<Vertex, CornerPlan>();
    for (const v of sortInMeshOrder(mesh.vertices, splitAt)) {
        const rateOfFace = (face: Face): number => {
            const plane = newPlane.get(face);
            return plane ? (plane.c - plane.n.dot(v.position)) / length : 0;
        };
        counts.vertexSolves++;
        const planeOf = (face: Face) => newPlane.get(face)?.n ?? heldNormalOf(face);
        const option = planCornerSplit(v, rateOfFace, planeOf)?.positive;
        // Four faces split one way or the other; more make a tree (BendCornerTree).
        const plan = option ? planOfOption(v, option, length) : planCornerTree(v, rateOfFace, planeOf, length);
        if (!plan) {
            return refuse(
                'needs-new-edge',
                'More than three faces meet at a corner and would not stay at one point, and the corner cannot be split there.',
                around(v),
                [v],
            );
        }
        splitPlans.set(v, plan);
        if (plan.parts[0].at.distanceTo(v.position) > 0) place(v, plan.parts[0].at);
    }

    // ── Phase 2: holes and wires ride their face's plane ───────────────
    // Each is carried by the least rotation taking the face's old plane
    // to its new one, about the line where they meet (ADR-100 D5).
    const riding = new Set<Face>();
    for (const face of freeFaces()) {
        const carriedHere = new Set<Vertex>();
        for (let i = 0; i < face.innerLoops.length; i++) for (const v of mesh.getFaceVertices(face, i)) carriedHere.add(v);
        for (const w of faceRegionWires(mesh, face)) {
            if (w.curve && w.curve.type !== 'line') {
                return refuse('holed-face', 'A curved line drawn on a face that changes plane cannot follow it yet.', [face]);
            }
            carriedHere.add(w.vertex);
        }
        const outer = new Set(mesh.getFaceVertices(face, 'outer'));
        for (const v of [...carriedHere]) if (outer.has(v) || moved.has(v)) carriedHere.delete(v);
        if (carriedHere.size === 0) continue;
        const n0 = heldNormalOf(face)!;
        const old: Plane = { n: n0, c: n0.dot([...outer][0].position) };
        const turn = leastRotation(old, newPlane.get(face)!, carriedHere);
        if (!turn) return refuse('ill-conditioned', 'A face with a hole would turn edge-on.', [face]);
        // What stands in the holes rides with them: an island, a boss or a
        // pocket held by nothing else. A hole through the solid would bend.
        const rides = ridingComponent(face, carriedHere, around, boundary,
            (u) => outer.has(u) || moved.has(u) || next.has(u), (f) => newPlane.has(f) || riding.has(f));
        if ('blockedBy' in rides) {
            return refuse('holed-face', 'A face with a hole in it would change plane, and the hole\'s sides cannot follow it.', [face, rides.blockedBy], [rides.at]);
        }
        for (const v of rides.vertices) place(v, v.position.clone().applyMatrix4(turn));
        for (const other of rides.faces) {
            riding.add(other);
            const m = normalOf(other);
            if (!m) return refuse('curved-neighbor', 'A curved face inside a hole cannot follow its face.', [other]);
            const p = [...boundary(other)][0];
            const n = m.clone().transformDirection(turn);
            newPlane.set(other, { n, c: n.dot(p.position.clone().applyMatrix4(turn)) });
        }
    }

    // ── D4: the result must not collapse an edge or turn a face over ───
    // Phase 3: an edge that would shrink to nothing welds instead, where
    // its two ends can become one corner (Q4).
    const at = (v: Vertex): Vector3 => next.get(v) ?? v.position;
    /** Where `v` is as the start of `out`: at a split corner, the part `out` stays with. */
    const startOf = (v: Vertex, out: HalfEdge): Vector3 => {
        const split = splitPlans.get(v);
        return split ? partAt(split, out) : at(v);
    };
    const checked = new Set<Face>();
    for (const v of [...next.keys(), ...splitPlans.keys()]) for (const face of around(v)) checked.add(face);
    const seen = new Set<HalfEdge>();
    const welds: BendWeld[] = [];
    const welded = new Set<Vertex>();
    const eOld = new Vector3();
    const eNew = new Vector3();
    const cross = new Vector3();
    const splitting = new Set(splitPlans.keys());
    // A free face on cylinders: its curves re-cut where its new plane meets them.
    const recuts = new Map<Face, CylinderRecut>();
    for (const face of freeFaces()) {
        if (normalOf(face)) continue;
        const n = heldNormalOf(face)!;
        const recut = recutRims(mesh, face, { n, c: n.dot(mesh.getFaceVertices(face, 'outer')[0].position) }, newPlane.get(face)!, at, pinTolerance);
        if (!recut) return refuse('curved-neighbor', 'A face beside a cylinder cannot tilt so its edge stays on the cylinder.', [face]);
        recuts.set(face, recut);
    }
    const recutIds = new Set([...recuts.values()].flatMap((r) => r.curves.map((c) => c.halfEdgeId)));
    const heldWalls = new Set([...recuts.values()].flatMap((r) => [...r.walls]));
    for (const face of sortInMeshOrder(mesh.faces, checked)) {
        const curved = !normalOf(face);
        // A curved face carried whole is the gesture's own image of it; a
        // held cylinder keeps its surface while its rims are re-cut.
        if (curved && carriedSet.has(face)) continue;
        if (heldWalls.has(face) && wallMovesOnlyRimEnds(mesh, face, (he) => recutIds.has(he.id), (v) => next.get(v), pinTolerance)) continue;
        const nOld = heldNormalOf(face);
        if (!nOld || (curved && !recuts.has(face) && !flatCurvedHolds(mesh, face, nOld, (v) => next.get(v), pinTolerance, splitting))) {
            return refuse(
                'curved-neighbor',
                'A curved face beside this move cannot follow it, so the flat faces cannot be kept flat.',
                [face],
            );
        }
        const nNew = newPlane.get(face)?.n ?? nOld;
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (!he.twin || seen.has(he)) continue;
            seen.add(he);
            seen.add(he.twin);
            const a = he.twin.vertex;
            const b = he.vertex;
            if (!next.has(a) && !next.has(b) && !splitPlans.has(a) && !splitPlans.has(b)) continue;
            eOld.subVectors(b.position, a.position);
            eNew.subVectors(startOf(b, he.twin), startOf(a, he));
            if (eNew.lengthSq() <= eOld.lengthSq() * COLLAPSED_EDGE * COLLAPSED_EDGE) {
                const weld = weldOf(mesh, he, moved, welded, splitPlans);
                if (!weld) return refuse('edge-collapses', 'An edge would shrink to nothing.', [face], [a, b]);
                welds.push(weld);
                welded.add(a);
                welded.add(b);
                continue;
            }
            // The edge runs along the line where its two faces meet. If it
            // points the other way along that line, its ends have passed
            // each other.
            const other = he.twin.face;
            if (!other || other === face) continue;
            const mOld = heldNormalOf(other);
            if (!mOld) continue;
            const mNew = newPlane.get(other)?.n ?? mOld;
            cross.crossVectors(nOld, mOld);
            if (cross.lengthSq() < MIN_SIN_SQ) continue;
            const before = eOld.dot(cross);
            cross.crossVectors(nNew, mNew);
            if (cross.lengthSq() < MIN_SIN_SQ) continue;
            if (before * eNew.dot(cross) <= 0) {
                return refuse('edge-collapses', 'An edge would shrink to nothing and turn round.', [face, other], [a, b]);
            }
        }
        const loop = mesh.getFaceHalfEdges(face, 'outer');
        const corners: Vector3[] = [];
        for (let i = 0; i < loop.length; i++) {
            const he = loop[i];
            const v = he.twin?.vertex ?? he.prev?.vertex;
            if (!v) continue;
            // The face's previous side, turned to leave v: a step along this face's loop.
            const back = loop[(i + loop.length - 1) % loop.length].twin;
            const arriving = back ? startOf(v, back) : at(v);
            const leaving = startOf(v, he);
            const chain = splitPlans.get(v)?.paths.get(face);
            if (chain) corners.push(...chain);
            else corners.push(arriving, ...(leaving !== arriving ? [leaving] : []));
            // A curve of a face held rigid has not moved.
            if (curved) corners.push(...(recuts.get(face)?.interior.get(he) ?? curveInterior(mesh, he)));
        }
        const outlineOld = curved
            ? loop.flatMap((he) => [(he.twin?.vertex ?? he.prev!.vertex).position, ...curveInterior(mesh, he)])
            : mesh.getFaceVertices(face, 'outer').map((v) => v.position);
        const areaOld = signedArea2(outlineOld, nOld);
        const areaNew = signedArea2(corners, nNew);
        if (!(areaNew > Math.abs(areaOld) * COLLAPSED_AREA)) {
            return refuse('face-inverts', 'A face would turn over or lose its area.', [face]);
        }
    }

    // A split's new edge must have a length.
    for (const [v, split] of splitPlans) {
        let shortest = Infinity;
        for (const fan of collectVertexFans(v, walkBound, 'BendResolve.split')) {
            for (const h of fan) shortest = Math.min(shortest, h.vertex.position.distanceTo(v.position));
        }
        if (split.links.some(([x, y]) => !(split.parts[x].at.distanceTo(split.parts[y].at) > shortest * COLLAPSED_EDGE))) {
            return refuse('needs-new-edge', 'A corner would need a new edge too short to draw.', around(v), [v]);
        }
    }

    // A weld's two ends become the one that stays: there, or at its target.
    for (const weld of welds) { positions.delete(weld.dropId); next.delete(mesh.vertices.get(weld.dropId)!); }
    const splits: BendSplit[] = [...splitPlans.values()].flatMap((plan) => plan.splits);


    return {
        kind: 'resolved', operand, positions, bentFaceIds,
        freeFaceIds: [...freeFaces(), ...riding].map((f) => f.id),
        carriedFaceIds: carried.map((f) => f.id),
        counts,
        ...(splits.length > 0 ? { splits } : {}),
        ...(welds.length > 0 ? { welds } : {}),
        ...(released.size > 0 ? { grownFaceIds: [...released].map((f) => f.id) } : {}),
        ...(recuts.size > 0 ? { heldCurves: [...recuts.values()].flatMap((r) => r.curves), heldWallIds: [...heldWalls].map((f) => f.id) } : {}),
        ...holds,
    };
}
