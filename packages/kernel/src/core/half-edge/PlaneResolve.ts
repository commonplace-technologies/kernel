/**
 * ADR-101 Phase 1 / ADR-100 Option A — the plane-move solve.
 *
 * A planar polyhedron is a system of planes; a vertex is where its
 * incident planes meet. This module moves planes and re-derives the
 * vertices. Each face is given a **rate**: how far its plane moves along
 * its own normal per unit of one gesture parameter `t`. A face with no
 * rate is **held** (rate 0). Every vertex on a moved face is then solved
 * so that it stays on all of its incident planes:
 *
 *     nᵢ · w = rᵢ   for every plane i through the vertex,
 *
 * where `w` is the vertex's displacement per unit `t`. The position is
 * `origin + t·w` — linear in `t` while the topology holds — so a plan is
 * built once per gesture and each pointer move is one multiply-add per
 * vertex.
 *
 *  - **A face set offset by one distance** (ADR-101): rate 1 on each
 *    selected face, `t` = the distance.
 *  - **Faces carried by one vector** (ADR-100 Option A): rate `n·dir` on
 *    each carried face, `t` = the length moved.
 *
 * The solve is exact or it is refused. One plane: `w = r·n`. Two: the
 * least-norm solution in their span. Three: the 3 × 3 intersection. More
 * than three: the best-conditioned three are solved and the rest must
 * agree (they do when the planes stay concurrent — for a uniform rate,
 * the conical condition); otherwise the vertex would have to split, and
 * the move is refused `needs-new-edge`. Nothing is averaged and nothing
 * is triangulated.
 *
 * The plan also carries the **feasible range** of `t`: the nearest
 * parameter on each side of zero at which an edge would collapse or a
 * face would lose its area. Both are roots of quadratics in `t`, so the
 * range is closed-form.
 *
 * Scope: flat faces whose edges are straight or arcs (holes and embedded
 * wires ride their face's plane), and right circular cylinders and cones
 * (`PlaneResolveFrames.ts`: such a face asks two things of a vertex, and
 * its arcs change radius). A corner where one cylinder or cone meets
 * flats that hold it to a line other than its ruling (a D-shaft's flat)
 * moves on a curve, not a line (`PlaneResolvePaths.ts`); its edges and
 * faces are limited by where that curve ends, and arcs ending on it
 * re-read their angles at each `t`. Any other curved face, a `host-patch` or a
 * face carrying trims has no such form: selected, it refuses
 * `unsupported-face`; beside a moved vertex, `curved-neighbor`.
 * Geometric self-intersection with a non-adjacent face is not checked
 * (as elsewhere in the kernel; see ADR-100 D4).
 *
 * Pure kernel: no tool wiring. Topology is never changed.
 */
import { poleFaceSurface } from './RevolvePoleFaces';
import { writeRingFromThreading } from './VertexRing';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { makeQuadRuledSurface, type FaceSurface } from './FaceSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { isArc } from './EdgeCurve';
import { isFaceOuterLoopPlanar } from './PointLocation';
import { cornersAt, type CornerPositions } from './CornerPositions';
import {
    arcMoveRates,
    arcSegmentsAt,
    faceFrame,
    framePlanesAt,
    isFreePlaneCurve,
    setArcAt,
    tubeSurfaceAt,
    type FaceFrame,
    type PlaneMoveArc,
} from './PlaneResolveFrames';
import { collectVertexFans, facesAroundEdge, isRingCorruption, edgeStoresRadialRing, halfEdgesOfEdge } from './RadialRingCore';
import { faceRegionWires } from './FaceRegion';
import { cornerPathAt, planCornerPath, type CornerPath } from './PlaneResolvePaths';
import { arcEndsAt, quadraticRoots, withArcLimits, withCurvedEdgeLimits, withPathLimits, withRingLimits, type PlaneMoveLimit } from './PlaneResolveLimits';
import { withEllipseLimits, ellipseSegmentsAt, planEllipses, setEllipsesAt, type PlaneMoveEllipse } from './PlaneResolveEllipse';

/**
 * Why a plane move cannot be planned or applied. The first five are
 * ADR-100 D4's vocabulary.
 * @internal
 */
export type PlaneResolveRejectionReason =
    /** A face would turn inside out (its loop's signed area reaches zero). */
    | 'face-inverts'
    /** An edge would shrink to nothing. */
    | 'edge-collapses'
    /** More than three planes meet at a vertex and would not stay concurrent. */
    | 'needs-new-edge'
    /** Two planes at a vertex are too nearly parallel to intersect stably. */
    | 'ill-conditioned'
    /** A held face beside a moved vertex cannot keep its shape (it is not flat, nor a right cylinder or cone, or the move would bend it). */
    | 'curved-neighbor'
    /** A face asked to move is neither flat nor a right cylinder or cone. */
    | 'unsupported-face'
    /** A wall would end on, or enclose, a full circle in an arrangement that cannot be built. */
    | 'full-circle'
    /** Coplanar faces at a vertex are asked to move differently (a step needs a new face). */
    | 'coplanar-neighbor'
    /** Two faces that face each other would have their far sides meet (a wall thicker than half the gap). */
    | 'walls-meet'
    /** The selection's boundary passes through a corner more than once (a wall would pinch there). */
    | 'pinched-boundary'
    /** A loose edge, or a face of something else, is attached to a corner of the selection. */
    | 'attached-geometry'
    /** A face beside the selection cannot be left on the wall (`open-neighbor`), or cut to fit it (`neighbor-overlap`). */
    | 'open-neighbor' | 'neighbor-overlap'
    /** Nothing to move: no rates, a rate that is not finite, or all rates zero. */
    | 'nothing-to-move'
    /** A rate names a face that is not in the mesh. */
    | 'unknown-face'
    /** The moved mesh failed `validateMesh` (rolled back). */
    | 'invalid-result';

/**
 * A typed refusal. Thrown before any vertex moves, or after a rollback.
 * @internal
 */
export class PlaneResolveRejection extends Error {
    readonly reason: PlaneResolveRejectionReason;
    readonly faceIds: readonly string[];
    readonly vertexIds: readonly string[];

    constructor(
        reason: PlaneResolveRejectionReason,
        message: string,
        faceIds: readonly string[] = [],
        vertexIds: readonly string[] = [],
    ) {
        super(`PlaneResolve: ${message}`);
        this.name = 'PlaneResolveRejection';
        this.reason = reason;
        this.faceIds = faceIds;
        this.vertexIds = vertexIds;
    }
}

/** @internal */
export function isPlaneResolveRejection(err: unknown): err is PlaneResolveRejection {
    return err instanceof PlaneResolveRejection;
}

/**
 * One plane through a vertex: its unit normal and how fast it moves along it.
 * @internal
 */
export interface PlaneRate {
    normal: Vector3;
    rate: number;
}

/**
 * A moved vertex: where it started and its displacement per unit `t`.
 * @internal
 */
export interface PlaneMoveVertex {
    vertex: Vertex;
    origin: Vector3;
    /** Its velocity: constant, or at `t = 0` for a vertex on a `path`. */
    rate: Vector3;
    /** A corner that moves on a curve (`PlaneResolvePaths.ts`), not on its rate's line. */
    path?: CornerPath;
}

/**
 * Where a planned vertex is at `t` (written into `out`).
 * @internal
 */
export function planeMoveVertexAt(m: PlaneMoveVertex, t: number, out = new Vector3()): Vector3 {
    return (m.path && cornerPathAt(m.path, t, out)) || out.copy(m.origin).addScaledVector(m.rate, t);
}

export type { PlaneMoveLimit } from './PlaneResolveLimits';

/**
 * One way to split a corner where four faces meet into two corners joined
 * by a new edge. The vertex keeps the `stay` edges; a new vertex takes the
 * `go` edges; the two `faces` gain the new edge between them.
 * @internal
 */
export interface PlaneMoveSplitOption {
    /** Outgoing half-edges that stay on the vertex, and the vertex's rate. */
    stay: { edges: readonly HalfEdge[]; rate: Vector3 };
    /** Outgoing half-edges that go to the new vertex, and its rate. */
    go: { edges: readonly HalfEdge[]; rate: Vector3 };
    /** The two faces that gain the new edge (they were opposite at the corner). */
    faces: readonly [Face, Face];
}

/**
 * A corner that cannot stay one point under the move (four faces, not
 * concurrent afterwards). Which pair of opposite faces gains the new edge
 * depends on the direction of the move, so there is an option per sign of
 * `t`; `null` where that direction has no valid split.
 * @internal
 */
export interface PlaneMoveSplit {
    vertex: Vertex;
    origin: Vector3;
    positive: PlaneMoveSplitOption | null;
    negative: PlaneMoveSplitOption | null;
}

/**
 * A planned plane move. Valid for the mesh as it was when planned.
 * @internal
 */
export interface PlaneMovePlan {
    /** Every vertex the move displaces without changing the topology. */
    readonly vertices: readonly PlaneMoveVertex[];
    /** Every arc edge the move carries: it translates, or changes radius about its axis. */
    readonly arcs: readonly PlaneMoveArc[];
    /**
     * Corners the move splits (ADR-101 Phase 6, decision 2026-10-01).
     * A plan with splits changes the topology when it is committed
     * ({@link commitPlaneMove}); {@link applyPlaneMove} refuses it.
     */
    readonly splits: readonly PlaneMoveSplit[];
    /** The nearest event at `t < 0`, or `null` when there is none. */
    readonly min: PlaneMoveLimit | null;
    /** The nearest event at `t > 0`, or `null` when there is none. */
    readonly max: PlaneMoveLimit | null;
    /** Faces with at least one moved vertex (moved and held alike). */
    readonly touchedFaces: readonly Face[];
    /**
     * ADR-028 R4 slice 6 — faces whose surface is carried by value and
     * moves with the move: a moved sphere or torus piece (its net, offset),
     * a cone's tip with a moved corner (re-read off its new boundary).
     */
    readonly surfaces?: readonly PlaneMoveSurface[];
    /** Ellipse edges the move scales about their centers and slides along their walls (a slant-cut cylinder's rim). */
    readonly ellipses?: readonly PlaneMoveEllipse[];
}

/**
 * A face whose surface a plane move re-derives at each `t`.
 * @internal
 */
export interface PlaneMoveSurface {
    readonly face: Face;
    /** Its surface at `t`, read after the vertices and arcs are placed. */
    readonly at: (t: number) => FaceSurface;
}

/**
 * Options for {@link planPlaneMove}.
 * @internal
 */
export interface PlaneMoveOptions {
    /**
     * Extra planes through a vertex, by vertex id, solved with its face
     * planes. For planes that are not faces of the mesh yet — the rim
     * planes of a wall (ADR-101 Phase 2).
     */
    extraPlanes?: ReadonlyMap<string, readonly PlaneRate[]>;
}

// ─── tolerances (all dimensionless: unit normals, rates per unit t) ──────────

/** Two normals closer than this (`1 − |cos|`) are the same plane. */
const SAME_PLANE = TOLERANCES.planeResolveAgreement;
/** Two rates closer than this are the same rate. */
const SAME_RATE = TOLERANCES.planeResolveAgreement;
/** `sin²` of the angle between two planes below which their line is unstable. */
const MIN_SIN_SQ = TOLERANCES.planeResolveMinSinSq;
/** `|det|` of three unit normals below which their point is unstable. */
const MIN_DET = TOLERANCES.planeResolveMinDet;
/** `|det|` below which three normals share a line direction (rank 2). */
const RANK2_DET = TOLERANCES.planeResolveRankDet;
/** A plane the solved rate misses by more than this is not satisfied. */
const RESIDUAL = TOLERANCES.planeResolveAgreement;
/** An edge has collapsed when it is this fraction of its starting length. */
const COLLAPSED_EDGE = TOLERANCES.planeResolveCollapse;
/** A face has lost its area when it is this fraction of its starting area (the edge fraction, squared). */
const COLLAPSED_AREA = COLLAPSED_EDGE * COLLAPSED_EDGE;
/**
 * An event further than this many times the size of the thing it happens
 * to is rounding noise in the rates, not an event (two vertices whose
 * rates differ in the last bit "meet" at 1e13).
 */
const NOISE_EVENT = 1e9;

type VertexSolve =
    | { ok: true; rate: Vector3 }
    | { ok: false; reason: 'coplanar-neighbor' | 'needs-new-edge' | 'ill-conditioned' };

/**
 * Solve `nᵢ · w = rᵢ` for the planes through one vertex: exactly, or not
 * at all. Coplanar planes are merged first (they must agree on the rate;
 * a plane facing the other way agrees when its rate is the negative).
 * Fewer than three independent planes give the least-norm solution, so a
 * vertex never moves along a direction no plane asks for.
 * @internal exported for tests and for ADR-100's solve.
 */
export function solvePlaneVertex(planes: readonly PlaneRate[]): VertexSolve {
    const distinct: PlaneRate[] = [];
    for (const p of planes) {
        let merged = false;
        for (const q of distinct) {
            const c = q.normal.dot(p.normal);
            if (1 - Math.abs(c) > SAME_PLANE) continue;
            const rate = c > 0 ? p.rate : -p.rate;
            if (Math.abs(rate - q.rate) > SAME_RATE) return { ok: false, reason: 'coplanar-neighbor' };
            merged = true;
            break;
        }
        if (!merged) distinct.push({ normal: p.normal, rate: p.rate });
    }
    if (distinct.length === 0) return { ok: true, rate: new Vector3() };
    if (distinct.length === 1) {
        return { ok: true, rate: distinct[0].normal.clone().multiplyScalar(distinct[0].rate) };
    }

    // The best-conditioned triple, if the normals span space.
    let best: [PlaneRate, PlaneRate, PlaneRate] | null = null;
    let bestDet = 0;
    const cross = new Vector3();
    for (let i = 0; i < distinct.length; i++) {
        for (let j = i + 1; j < distinct.length; j++) {
            cross.crossVectors(distinct[i].normal, distinct[j].normal);
            for (let k = j + 1; k < distinct.length; k++) {
                const det = cross.dot(distinct[k].normal);
                if (Math.abs(det) > Math.abs(bestDet)) {
                    bestDet = det;
                    best = [distinct[i], distinct[j], distinct[k]];
                }
            }
        }
    }

    let rate: Vector3;
    if (best && Math.abs(bestDet) >= MIN_DET) {
        // w = (r₁ n₂×n₃ + r₂ n₃×n₁ + r₃ n₁×n₂) / det.
        const [a, b, c] = best;
        rate = new Vector3()
            .addScaledVector(new Vector3().crossVectors(b.normal, c.normal), a.rate)
            .addScaledVector(new Vector3().crossVectors(c.normal, a.normal), b.rate)
            .addScaledVector(new Vector3().crossVectors(a.normal, b.normal), c.rate)
            .divideScalar(bestDet);
    } else if (best && Math.abs(bestDet) > RANK2_DET) {
        return { ok: false, reason: 'ill-conditioned' };
    } else {
        // Every normal lies in one plane: the planes share a line
        // direction. Solve the most different pair; the rest must agree.
        let a = distinct[0];
        let b = distinct[1];
        let bestSin = -1;
        for (let i = 0; i < distinct.length; i++) {
            for (let j = i + 1; j < distinct.length; j++) {
                const c = distinct[i].normal.dot(distinct[j].normal);
                const sinSq = 1 - c * c;
                if (sinSq > bestSin) { bestSin = sinSq; a = distinct[i]; b = distinct[j]; }
            }
        }
        if (bestSin < MIN_SIN_SQ) return { ok: false, reason: 'ill-conditioned' };
        const c = a.normal.dot(b.normal);
        const alpha = (a.rate - c * b.rate) / bestSin;
        const beta = (b.rate - c * a.rate) / bestSin;
        rate = a.normal.clone().multiplyScalar(alpha).addScaledVector(b.normal, beta);
    }

    for (const p of distinct) {
        if (Math.abs(p.normal.dot(rate) - p.rate) > RESIDUAL * Math.max(1, Math.abs(p.rate))) {
            return { ok: false, reason: 'needs-new-edge' };
        }
    }
    return { ok: true, rate };
}

/**
 * Every face around `v` (a bounded rotation walk; every face on each
 * edge): every fan at `v` (ADR-110 phase 2, D4). None when a ring does
 * not close within `bound` steps.
 * @internal
 */
export function facesAroundVertex(v: Vertex, bound: number): Set<Face> {
    const faces = new Set<Face>();
    if (!v.halfEdge) return faces;
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, bound, 'PlaneResolve.facesAroundVertex');
    } catch (e) {
        if (isRingCorruption(e)) return faces;
        throw e;
    }
    for (const fan of fans) for (const h of fan) for (const f of facesAroundEdge(h)) faces.add(f);
    return faces;
}

/**
 * The unit normal of a planar straight-edged face, or `null` when it is not one.
 * With `at`, of the face as a trial move would leave it (nothing is written).
 * @internal
 */
export function planarStraightNormal(mesh: HalfEdgeMesh, face: Face, at?: CornerPositions): Vector3 | null {
    if (face.surface.kind !== 'planar' && face.surface.kind !== 'ruled') return null;
    for (const he of mesh.getFaceHalfEdges(face, 'all')) {
        if (he.curve && he.curve.type !== 'line') return null;
    }
    const outer = cornersAt(mesh.getFaceVertices(face, 'outer'), at);
    if (outer.length < 3) return null;
    if (!isFaceOuterLoopPlanar(mesh, face, TOLERANCES.facePlanarity, at)) return null;
    const n = mesh.computePathNormal(outer);
    if (!(n.lengthSq() > 0)) return null;
    return n.normalize();
}

/** One corner of a face loop under a move: where it starts and how it moves. */
interface MovingCorner {
    origin: Vector3;
    rate: Vector3;
    id: string;
    /** On a curved path: its edges and faces are limited by the path's end (`withPathLimits`). */
    curved?: boolean;
}

/**
 * The corner(s) of a loop at `v`, between the half-edge arriving and the
 * one leaving: one, or two when the move splits the vertex inside this face.
 */
type CornerResolver = (v: Vertex, incoming: HalfEdge, outgoing: HalfEdge) => MovingCorner[];

/**
 * The nearest events on each side of `t = 0` for `faces` whose loop
 * corners move as `cornersAt` says: an edge shrinking to nothing, a face
 * losing its area. Roots of quadratics, so closed-form.
 */
function movingLoopLimits(
    mesh: HalfEdgeMesh,
    faces: Iterable<Face>,
    cornersAt: CornerResolver,
    normalOf: (face: Face) => Vector3 | null,
): { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null } {
    let min: PlaneMoveLimit | null = null;
    let max: PlaneMoveLimit | null = null;
    const consider = (
        t: number,
        size: number,
        reason: PlaneMoveLimit['reason'],
        faceIds: readonly string[],
        vertexIds: readonly string[],
    ): void => {
        if (!Number.isFinite(t) || t === 0 || Math.abs(t) > NOISE_EVENT * size) return;
        if (t > 0) {
            if (!max || t < max.t) max = { t, reason, faceIds, vertexIds };
        } else if (!min || t > min.t) {
            min = { t, reason, faceIds, vertexIds };
        }
    };
    const cornersOf = (loop: readonly HalfEdge[]): MovingCorner[] => {
        const out: MovingCorner[] = [];
        for (let k = 0; k < loop.length; k++) {
            out.push(...cornersAt(loop[k].vertex, loop[k], loop[(k + 1) % loop.length]));
        }
        return out;
    };
    const dO = new Vector3();
    const dW = new Vector3();
    for (const face of faces) {
        // Edges: |Δo + t·Δw|² = (ε·|Δo|)², over every loop of the face.
        const loops: HalfEdge[][] = [mesh.getFaceHalfEdges(face, 'outer')];
        face.innerLoops.forEach((_, i) => loops.push(mesh.getFaceHalfEdges(face, i)));
        for (const loop of loops) {
            const corners = cornersOf(loop);
            for (let k = 0; k < corners.length; k++) {
                const a = corners[k];
                const b = corners[(k + 1) % corners.length];
                if (a.curved || b.curved) continue;
                dW.subVectors(b.rate, a.rate);
                const ww = dW.lengthSq();
                if (ww === 0) continue;
                dO.subVectors(b.origin, a.origin);
                const oo = dO.lengthSq();
                if (oo === 0) continue; // the new edge of a split: it grows from nothing
                for (const t of quadraticRoots(ww, 2 * dO.dot(dW), oo * (1 - COLLAPSED_EDGE * COLLAPSED_EDGE))) {
                    consider(t, Math.sqrt(oo), 'edge-collapses', [face.id], [a.id, b.id]);
                }
            }
        }
        // Area along the face's own normal: A(t) = A₀ + A₁t + A₂t². A
        // face with an arc edge is not its corners' polygon (a half ring's
        // corners lie on one line), so it is left to its edges and radii.
        const n = normalOf(face);
        if (!n || loops[0].some((he) => isArc(he.curve))) continue;
        const corners = cornersOf(mesh.getFaceEdges(face, 'outer'));
        if (corners.length < 3 || corners.some((c) => c.curved)) continue;
        const base = corners[0].origin;
        let a0 = 0;
        let a1 = 0;
        let a2 = 0;
        const pi = new Vector3();
        const pj = new Vector3();
        const c = new Vector3();
        for (let i = 0; i < corners.length; i++) {
            const ci = corners[i];
            const cj = corners[(i + 1) % corners.length];
            pi.subVectors(ci.origin, base);
            pj.subVectors(cj.origin, base);
            a0 += c.crossVectors(pi, pj).dot(n);
            a1 += c.crossVectors(pi, cj.rate).dot(n) + c.crossVectors(ci.rate, pj).dot(n);
            a2 += c.crossVectors(ci.rate, cj.rate).dot(n);
        }
        if (a1 === 0 && a2 === 0) continue;
        for (const t of quadraticRoots(a2, a1, a0 * (1 - COLLAPSED_AREA))) {
            consider(t, Math.sqrt(Math.abs(a0)), 'face-inverts', [face.id], []);
        }
    }
    return { min, max };
}

/**
 * The feasible range of `t` for the given faces when each vertex moves at
 * `rateOf(vertex)` per unit `t` (no rate: it stays): the nearest
 * parameter on each side of zero at which one of the faces' edges
 * collapses or one of the faces loses its area. Closed-form.
 * @internal
 */
export function planeMoveLimits(
    mesh: HalfEdgeMesh,
    faces: Iterable<Face>,
    rateOf: (v: Vertex) => Vector3 | undefined,
    normalOf: (face: Face) => Vector3 | null = (face) => planarStraightNormal(mesh, face),
    curved: ReadonlySet<Vertex> = new Set(),
): { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null } {
    const zero = new Vector3();
    return movingLoopLimits(
        mesh,
        faces,
        (v) => [{ origin: v.position, rate: rateOf(v) ?? zero, id: v.id, curved: curved.has(v) }],
        normalOf,
    );
}

/**
 * Does `he` (either direction) belong to `edges`?
 * @internal
 */
export function edgeIn(he: HalfEdge, edges: readonly HalfEdge[]): boolean {
    if (edges.includes(he) || (he.twin !== null && edges.includes(he.twin))) return true;
    // ADR-110 phase 3 — the same edge through another of its uses.
    return edgeStoresRadialRing(he) && halfEdgesOfEdge(he).some((x) => edges.includes(x));
}

/**
 * Plan the split of a corner where exactly four faces meet, each in its
 * own plane, for both directions of the move.
 *
 * With the four faces g₀…g₃ in order round the vertex and the edge oᵢ
 * between gᵢ₋₁ and gᵢ, the corner can become two corners joined by an
 * edge in two ways: g₀ and g₂ gain the new edge (and g₁, g₃ stop
 * touching), or g₁ and g₃ do. Each new corner is where three of the four
 * planes meet, so its rate is exact. For a given direction of the move a
 * way is valid when, in both faces that gain the edge, the new edge runs
 * strictly between the directions of the edge arriving at the corner and
 * the edge leaving it — the corner keeps turning the way it turned.
 * Exactly one way must be valid, or that direction has no split.
 *
 * Returns `null` when the corner is not such a four-face corner.
 * @internal
 */
export function planCornerSplit(
    v: Vertex,
    rateOfFace: (face: Face) => number,
    normalOf: (face: Face) => Vector3 | null,
): { positive: PlaneMoveSplitOption | null; negative: PlaneMoveSplitOption | null } | null {
    // The four outgoing half-edges in rotation order; gᵢ = oᵢ.face lies
    // between oᵢ₋₁ and oᵢ (oᵢ.prev is oᵢ₋₁'s twin). ADR-110 phase 2: one
    // fan of four (a corner with more than one fan is not a four-face
    // corner). The walk is bounded at five steps, so a ring of more
    // members, or one that does not close, is not one either.
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, 5, 'planCornerSplit');
    } catch (e) {
        if (isRingCorruption(e)) return null;
        throw e;
    }
    if (fans.length !== 1 || fans[0].length !== 4) return null;
    const out = fans[0];
    const faces: Face[] = [];
    const normals: Vector3[] = [];
    for (const o of out) {
        if (!o.face || !o.twin || faces.includes(o.face) || o.prev?.vertex !== v) return null;
        const n = normalOf(o.face);
        if (!n) return null;
        faces.push(o.face);
        normals.push(n);
    }
    const plane = (i: number): PlaneRate => ({ normal: normals[i], rate: rateOfFace(faces[i]) });
    const meet = (a: number, b: number, c: number): Vector3 | null => {
        const solved = solvePlaneVertex([plane(a), plane(b), plane(c)]);
        return solved.ok ? solved.rate : null;
    };
    const candidates: PlaneMoveSplitOption[] = [];
    // g₀ and g₂ gain the edge: the vertex keeps o₀, o₁ (round g₁).
    {
        const stay = meet(0, 1, 2);
        const go = meet(2, 3, 0);
        if (stay && go) {
            candidates.push({
                stay: { edges: [out[0], out[1]], rate: stay },
                go: { edges: [out[2], out[3]], rate: go },
                faces: [faces[0], faces[2]],
            });
        }
    }
    // g₁ and g₃ gain the edge: the vertex keeps o₁, o₂ (round g₂).
    {
        const stay = meet(1, 2, 3);
        const go = meet(3, 0, 1);
        if (stay && go) {
            candidates.push({
                stay: { edges: [out[1], out[2]], rate: stay },
                go: { edges: [out[3], out[0]], rate: go },
                faces: [faces[1], faces[3]],
            });
        }
    }
    const rateOnEdge = (option: PlaneMoveSplitOption, he: HalfEdge): Vector3 =>
        (edgeIn(he, option.stay.edges) ? option.stay.rate : option.go.rate);
    const valid = (option: PlaneMoveSplitOption, sign: number): boolean => {
        for (const face of option.faces) {
            const i = faces.indexOf(face);
            const leaving = out[i];
            const arriving = leaving.prev!;
            const n = normals[i];
            const uIn = v.position.clone().sub(arriving.twin!.vertex.position).normalize();
            const uOut = leaving.vertex.position.clone().sub(v.position).normalize();
            const along = rateOnEdge(option, leaving).clone().sub(rateOnEdge(option, arriving)).multiplyScalar(sign);
            if (!(along.lengthSq() > 0)) return false;
            along.normalize();
            const turn = new Vector3().crossVectors(uIn, uOut).dot(n);
            const first = new Vector3().crossVectors(uIn, along).dot(n);
            const second = new Vector3().crossVectors(along, uOut).dot(n);
            // Strictly inside the corner's own turn, on both sides.
            if (!(Math.abs(turn) > MIN_SIN_SQ)) return false;
            if (!(first * turn > 0 && second * turn > 0)) return false;
            if (Math.abs(first) <= RESIDUAL || Math.abs(second) <= RESIDUAL) return false;
        }
        return true;
    };
    const choose = (sign: number): PlaneMoveSplitOption | null => {
        const ok = candidates.filter((c) => valid(c, sign));
        return ok.length === 1 ? ok[0] : null;
    };
    return { positive: choose(1), negative: choose(-1) };
}

/**
 * {@link planeMoveLimits} for a move that splits corners. A split's
 * corners differ with the direction of the move, so each side of zero is
 * measured with that side's corners; a split with no valid way on one
 * side closes that side at zero (`needs-new-edge`).
 * @internal
 */
export function planeMoveLimitsWithSplits(
    mesh: HalfEdgeMesh,
    faces: Iterable<Face>,
    rateOf: (v: Vertex) => Vector3 | undefined,
    splits: readonly PlaneMoveSplit[],
    normalOf: (face: Face) => Vector3 | null = (face) => planarStraightNormal(mesh, face),
    curved: ReadonlySet<Vertex> = new Set(),
): { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null } {
    if (splits.length === 0) return planeMoveLimits(mesh, faces, rateOf, normalOf, curved);
    const all = [...faces];
    const zero = new Vector3();
    const splitOf = new Map<Vertex, PlaneMoveSplit>(splits.map((sp) => [sp.vertex, sp]));
    const resolver = (side: 'positive' | 'negative'): CornerResolver => (v, incoming, outgoing) => {
        const split = splitOf.get(v);
        const option = split?.[side];
        if (!split || !option) return [{ origin: v.position, rate: rateOf(v) ?? zero, id: v.id, curved: curved.has(v) }];
        const part = (he: HalfEdge) => (edgeIn(he, option.stay.edges) ? option.stay : option.go);
        const a = part(incoming);
        const b = part(outgoing);
        return a === b
            ? [{ origin: split.origin, rate: a.rate, id: v.id }]
            : [{ origin: split.origin, rate: a.rate, id: v.id }, { origin: split.origin, rate: b.rate, id: v.id }];
    };
    let max = movingLoopLimits(mesh, all, resolver('positive'), normalOf).max;
    let min = movingLoopLimits(mesh, all, resolver('negative'), normalOf).min;
    for (const split of splits) {
        const closed: PlaneMoveLimit = { t: 0, reason: 'needs-new-edge', faceIds: [], vertexIds: [split.vertex.id] };
        if (!split.positive) max = closed;
        if (!split.negative) min = closed;
    }
    return { min, max };
}

/**
 * Plan a plane move: each face in `rates` moves along its own normal at
 * that rate per unit `t`; every other face holds its plane. Reads the
 * mesh and changes nothing.
 *
 * @throws {PlaneResolveRejection} when the move cannot be solved exactly.
 * @internal
 */
export function planPlaneMove(
    mesh: HalfEdgeMesh,
    rates: ReadonlyMap<string, number>,
    options: PlaneMoveOptions = {},
): PlaneMovePlan {
    const moved: Face[] = [];
    for (const [faceId, rate] of rates) {
        const face = mesh.faces.get(faceId);
        if (!face) {
            throw new PlaneResolveRejection('unknown-face', /* internal */ `face '${faceId}' is not in the mesh.`, [faceId]);
        }
        if (!Number.isFinite(rate)) {
            throw new PlaneResolveRejection('nothing-to-move', /* internal */ `the rate for face '${faceId}' is not finite.`, [faceId]);
        }
        if (rate !== 0) moved.push(face);
    }
    if (moved.length === 0) {
        throw new PlaneResolveRejection('nothing-to-move', /* internal */ 'no face is asked to move.');
    }

    // What each face asks of its vertices, resolved once per face.
    const frameOf = faceFrames(mesh);
    const normalOf = planeNormals(frameOf);
    for (const face of moved) {
        const frame = frameOf(face);
        if (!frame || frame.kind === 'prism') {
            throw new PlaneResolveRejection(
                'unsupported-face',
                /* internal */ frame ? 'an elliptic wall\'s offset is not an elliptic wall, so it cannot be moved exactly.'
                    : 'a face to move is neither flat nor a right cylinder, cone, sphere or torus.',
                [face.id],
            );
        }
    }

    // Every vertex on a moved face: its outer loop, its holes, and the
    // wires lying in it (slits, bridges: ADR-109 phase 4 keeps them in the
    // vertex rings and in no face loop, so a vertex only wires reach has
    // no face around it — it moves with the face it lies in).
    const affected = new Set<Vertex>();
    const wireOwner = new Map<Vertex, Face>();
    for (const face of moved) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) affected.add(he.vertex);
        for (const w of faceRegionWires(mesh, face)) {
            affected.add(w.vertex);
            if (!wireOwner.has(w.vertex)) wireOwner.set(w.vertex, face);
        }
    }

    const walkBound = mesh.halfEdges.size + 1;
    const touched = new Set<Face>();
    const vertices: PlaneMoveVertex[] = [];
    const splits: PlaneMoveSplit[] = [];
    const rateOf = new Map<Vertex, Vector3>();
    const pathOf = new Map<Vertex, CornerPath>();
    for (const v of affected) {
        const around = facesAroundVertex(v, walkBound);
        const owner = wireOwner.get(v);
        if (around.size === 0 && owner) around.add(owner);
        const planes: PlaneRate[] = [];
        const flat: PlaneRate[] = [];
        const curvedFaces: Face[] = [];
        let curved = false;
        for (const face of around) {
            touched.add(face);
            const frame = frameOf(face);
            const asked = frame ? framePlanesAt(frame, v.position, rates.get(face.id) ?? 0) : null;
            if (!asked) {
                throw new PlaneResolveRejection(
                    'curved-neighbor',
                    /* internal */ 'a face beside the move is neither flat nor a right cylinder, cone, sphere or torus, so it cannot hold its shape.',
                    [face.id],
                    [v.id],
                );
            }
            if (frame!.kind !== 'plane') { curved = true; curvedFaces.push(face); } else flat.push(...asked);
            planes.push(...asked);
        }
        const extra = options.extraPlanes?.get(v.id);
        if (extra) planes.push(...extra);
        const solved = solvePlaneVertex(planes);
        if (!solved.ok && curved && !extra && curvedFaces.length === 1) {
            // The flats hold the corner to a line and the wall to its
            // surface: it slides along the line (ADR-101 Phase 6 amendment).
            const line = solvePlaneVertex(flat);
            const face = curvedFaces[0];
            const path = line.ok ? planCornerPath(v.position, flat, line.rate, frameOf(face)!, rates.get(face.id) ?? 0) : null;
            if (path) {
                pathOf.set(v, path);
                rateOf.set(v, path.tangent);
                vertices.push({ vertex: v, origin: v.position.clone(), rate: path.tangent, path });
                continue;
            }
        }
        if (!solved.ok && curved) {
            // A cylinder or cone holds a vertex to its ruling; a move that
            // asks for anything else would bend it.
            throw new PlaneResolveRejection(
                'curved-neighbor',
                /* internal */ 'a curved face at a corner cannot follow this move and keep its shape.',
                [...around].map((f) => f.id),
                [v.id],
            );
        }
        if (!solved.ok && solved.reason === 'needs-new-edge' && !extra) {
            // Four faces that will not stay at one point: the corner splits
            // (decision 2026-10-01), where it has a valid split.
            const split = planCornerSplit(v, (face) => rates.get(face.id) ?? 0, normalOf);
            if (split && (split.positive || split.negative)) {
                splits.push({ vertex: v, origin: v.position.clone(), ...split });
                continue;
            }
        }
        if (!solved.ok) {
            const message = solved.reason === 'coplanar-neighbor'
                ? 'coplanar faces at a corner are asked to move differently; the step between them needs a new face.'
                : solved.reason === 'needs-new-edge'
                    ? 'more than three faces meet at a corner and would not stay at one point; the corner needs a new edge.'
                    : 'two faces at a corner are too nearly parallel to re-intersect.';
            throw new PlaneResolveRejection(solved.reason, message, [...around].map((f) => f.id), [v.id]);
        }
        rateOf.set(v, solved.rate);
        if (solved.rate.lengthSq() > 0) {
            vertices.push({ vertex: v, origin: v.position.clone(), rate: solved.rate });
        }
    }

    const ellipses = splits.length > 0 ? [] : planEllipses(mesh, touched, (v) => rateOf.get(v), frameOf);
    const arcs = planArcs(mesh, touched, (v) => rateOf.get(v), new Set(splits.map((sp) => sp.vertex)), pathOf, new Set(ellipses.flatMap((e) => halfEdgesOfEdge(e.halfEdge))));
    const limits = planeMoveLimitsWithSplits(mesh, touched, (v) => rateOf.get(v), splits, normalOf, new Set(pathOf.keys()));
    const { min, max } = withEllipseLimits(withRingLimits(mesh, withArcLimits(withPathLimits(splits.length > 0 ? limits : withCurvedEdgeLimits(mesh, limits, touched, (v) => rateOf.get(v), pathOf), pathOf), arcs), touched, arcs), ellipses);
    const surfaces = movedSurfaces(mesh, touched, frameOf, rates, (v) => rateOf.get(v));
    return { vertices, arcs, splits, min, max, touchedFaces: [...touched], ...(surfaces.length > 0 ? { surfaces } : {}), ...(ellipses.length > 0 ? { ellipses } : {}) };
}

/**
 * ADR-028 R4 slice 6 — the surfaces a move carries: each moved sphere or
 * torus piece's net at `t` ({@link tubeSurfaceAt}), and each cone's tip
 * with a moved corner, re-read off its boundary (`poleFaceSurface`). At
 * `t = 0` each is the surface it had.
 * @internal
 */
export function movedSurfaces(
    mesh: HalfEdgeMesh,
    faces: Iterable<Face>,
    frameOf: (face: Face) => FaceFrame | null,
    rates: ReadonlyMap<string, number>,
    rateOf: (v: Vertex) => Vector3 | undefined,
): PlaneMoveSurface[] {
    const out: PlaneMoveSurface[] = [];
    for (const face of faces) {
        const frame = frameOf(face);
        const original = face.surface;
        if (frame?.kind === 'tube') {
            const rate = rates.get(face.id) ?? 0;
            if (rate !== 0) out.push({ face, at: (t) => (t === 0 ? original : tubeSurfaceAt(frame, t * rate, false)) });
            continue;
        }
        if (original.kind !== 'trimmed-rail' || frame?.kind !== 'cone') continue;
        const moves = mesh.getFaceHalfEdges(face, 'outer').some((he) => (rateOf(he.vertex)?.lengthSq() ?? 0) > 0);
        if (moves) out.push({ face, at: (t) => (t === 0 ? original : poleFaceSurface(mesh, face) ?? original) });
    }
    return out;
}

/** Give each carried surface its value at `t`. */
function placeSurfaces(plan: PlaneMovePlan, t: number): void {
    for (const s of plan.surfaces ?? []) s.face.surface = s.at(t);
}

/**
 * A per-face cache of {@link faceFrame}.
 * @internal
 */
export function faceFrames(mesh: HalfEdgeMesh): (face: Face) => FaceFrame | null {
    const frames = new Map<Face, FaceFrame | null>();
    return (face) => {
        let frame = frames.get(face);
        if (frame === undefined) {
            frame = faceFrame(mesh, face);
            frames.set(face, frame);
        }
        return frame;
    };
}

/**
 * The plane normal of each flat face (`null` for a cylinder or cone).
 * @internal
 */
export function planeNormals(frameOf: (face: Face) => FaceFrame | null): (face: Face) => Vector3 | null {
    return (face) => {
        const frame = frameOf(face);
        return frame && frame.kind === 'plane' ? frame.normal : null;
    };
}

/**
 * Every arc edge of `faces` with a moving end, and how it moves.
 *
 * @throws {PlaneResolveRejection} `curved-neighbor` when an arc would
 * stop being an arc, or ends on a corner that splits.
 * @internal
 */
export function planArcs(
    mesh: HalfEdgeMesh,
    faces: Iterable<Face>,
    rateOf: (v: Vertex) => Vector3 | undefined,
    splitting: ReadonlySet<Vertex> = new Set(),
    pathOf: ReadonlyMap<Vertex, CornerPath> = new Map(),
    scaled: ReadonlySet<HalfEdge> = new Set(),
    refit: ReadonlySet<HalfEdge> = new Set(),
): PlaneMoveArc[] {
    const arcs: PlaneMoveArc[] = [];
    const seen = new Set<HalfEdge>();
    for (const face of faces) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (!seen.has(he) && he.twin && isFreePlaneCurve(he) && !scaled.has(he)) {
                // An ellipse or a Bézier on a held flat face stays as it
                // is: it holds only while neither end moves.
                const a = rateOf(he.twin.vertex);
                const b = rateOf(he.vertex);
                if (splitting.has(he.twin.vertex) || splitting.has(he.vertex) || (a && a.lengthSq() > 0) || (b && b.lengthSq() > 0)) {
                    throw new PlaneResolveRejection(
                        'curved-neighbor',
                        /* internal */ 'a curved edge on a flat face beside the move would have to change shape.',
                        [face.id],
                        [he.twin.vertex.id, he.vertex.id],
                    );
                }
            }
            if (seen.has(he) || !he.twin || !isArc(he.curve) || refit.has(he)) continue; // `refit`: arcs a caller re-fits
            // ADR-110 D6 — an arc is one curve over every use: planned once.
            for (const x of halfEdgesOfEdge(he)) seen.add(x);
            const from = he.twin.vertex;
            const to = he.vertex;
            const paths = [pathOf.get(from), pathOf.get(to)] as const;
            const moved = splitting.has(from) || splitting.has(to)
                ? null
                : arcMoveRates(he, he.curve, rateOf(from), rateOf(to), paths);
            if (moved === 'still') continue;
            if (!moved) {
                throw new PlaneResolveRejection(
                    'curved-neighbor',
                    /* internal */ 'an arc edge would stop being an arc under this move.',
                    [face.id],
                    [from.id, to.id],
                );
            }
            arcs.push({ halfEdge: he, curve: he.curve, ...moved, ...arcEndsAt(he.curve, from, to, paths, [rateOf(from), rateOf(to)]) });
        }
    }
    return arcs;
}

/**
 * Every edge the move changes, as it lies at parameter `t`: pairs of
 * points (fresh vectors), including the new edge of each split corner.
 * For previews; does not check the feasible range and changes nothing.
 * @internal
 */
export function planeMoveSegments(mesh: HalfEdgeMesh, plan: PlaneMovePlan, t: number): Vector3[] {
    const planned = new Map<Vertex, PlaneMoveVertex>(plan.vertices.map((m) => [m.vertex, m]));
    const splitOf = new Map<Vertex, PlaneMoveSplit>(plan.splits.map((sp) => [sp.vertex, sp]));
    const side = t >= 0 ? 'positive' : 'negative';
    const end = (v: Vertex, he: HalfEdge): { p: Vector3; moved: boolean } => {
        const option = splitOf.get(v)?.[side];
        const m = planned.get(v);
        if (!option) return m ? { p: planeMoveVertexAt(m, t), moved: true } : { p: v.position.clone(), moved: false };
        const w = edgeIn(he, option.stay.edges) ? option.stay.rate : option.go.rate;
        return { p: v.position.clone().addScaledVector(w, t), moved: true };
    };
    const pairs: Vector3[] = [];
    const seen = new Set<HalfEdge>();
    for (const arc of plan.arcs) {
        for (const x of halfEdgesOfEdge(arc.halfEdge)) seen.add(x); // each edge once (ADR-110)
        pairs.push(...arcSegmentsAt(arc, t));
    }
    for (const e of plan.ellipses ?? []) {
        for (const x of halfEdgesOfEdge(e.halfEdge)) seen.add(x);
        pairs.push(...ellipseSegmentsAt(e, t));
    }
    for (const face of plan.touchedFaces) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (seen.has(he) || !he.twin) continue;
            for (const x of halfEdgesOfEdge(he)) seen.add(x);
            const a = end(he.twin.vertex, he);
            const b = end(he.vertex, he);
            if (a.moved || b.moved) pairs.push(a.p, b.p);
        }
    }
    for (const split of plan.splits) {
        const option = split[side];
        if (!option) continue;
        pairs.push(
            split.origin.clone().addScaledVector(option.stay.rate, t),
            split.origin.clone().addScaledVector(option.go.rate, t),
        );
    }
    return pairs;
}

/**
 * Does a plan reach `t` (it is planned, and no limit stands before `t`)?
 * @internal
 */
export function planeMoveReaches(plan: PlaneMovePlan | null, t: number): boolean {
    return !!plan && !planeMoveLimitAt(plan, t);
}

/**
 * The limit `t` runs into, or `null` when `t` is inside the feasible range.
 * @internal
 */
export function planeMoveLimitAt(plan: Pick<PlaneMovePlan, 'min' | 'max'>, t: number): PlaneMoveLimit | null {
    if (plan.max && t >= plan.max.t) return plan.max;
    if (plan.min && t <= plan.min.t) return plan.min;
    return null;
}

function limitRejection(limit: PlaneMoveLimit): PlaneResolveRejection {
    const message = limit.reason === 'edge-collapses'
        ? `an edge would shrink to nothing at ${limit.t}.`
        : limit.reason === 'walls-meet'
            ? `two faces would meet at ${limit.t}.`
            : limit.reason === 'needs-new-edge'
                ? 'more than three faces meet at a corner and it has no valid split in this direction.'
                : `a face would turn inside out at ${limit.t}.`;
    return new PlaneResolveRejection(limit.reason, message, limit.faceIds, limit.vertexIds);
}

/**
 * Put every moved vertex at `origin + t·rate`, and every carried arc
 * with it. Absolute, so it can be
 * called again with another `t` (a live preview), and `t = 0` restores
 * the mesh exactly. Position-only: the spatial index is not refreshed
 * (see {@link reindexPlaneMove}), and a plan that splits a corner is
 * refused — that changes the topology; use {@link commitPlaneMove}.
 *
 * @throws {PlaneResolveRejection} `edge-collapses` / `face-inverts` when
 * `t` is outside the feasible range; `needs-new-edge` for a plan with
 * splits; nothing moves.
 * @internal
 */
export function applyPlaneMove(plan: PlaneMovePlan, t: number): void {
    if (plan.splits.length > 0 && t !== 0) {
        throw new PlaneResolveRejection(
            'needs-new-edge',
            /* internal */ 'this move splits a corner, which changes the topology; commit it instead of applying it.',
            [],
            plan.splits.map((sp) => sp.vertex.id),
        );
    }
    const limit = t === 0 ? null : planeMoveLimitAt(plan, t);
    if (limit) throw limitRejection(limit);
    for (const m of plan.vertices) {
        planeMoveVertexAt(m, t, m.vertex.position);
    }
    for (const arc of plan.arcs) setArcAt(arc, t);
    setEllipsesAt(plan.ellipses, t);
    placeSurfaces(plan, t);
}

/**
 * Split one corner: the vertex keeps the `stay` edges, a new vertex takes
 * the `go` edges, and a new edge joins them, threaded into the two faces
 * that gain it. V + 1, E + 1, F unchanged. Positions are left at the
 * corner (the new edge has no length until the caller moves the two).
 * Shared with ADR-100 Phase 3's split (`BendEdits.applyBendEdits`); the
 * option's rates are not read.
 * @internal
 */
export function splitCorner(mesh: HalfEdgeMesh, v: Vertex, option: PlaneMoveSplitOption): Vertex {
    const fresh = mesh.addVertex(v.position.clone());
    const { h1: toFresh, h2: toKept } = mesh.createHalfEdgePair(v, fresh); // v → fresh, fresh → v
    const goes = (he: HalfEdge) => edgeIn(he, option.go.edges);
    // The two faces that gain the edge: in each, the half-edge arriving at
    // the corner and the one leaving it now belong to different vertices.
    const corners: Array<{ arriving: HalfEdge; leaving: HalfEdge; face: Face }> = [];
    for (const o of [...option.stay.edges, ...option.go.edges]) {
        if (o.face && option.faces.includes(o.face)) corners.push({ arriving: o.prev!, leaving: o, face: o.face });
    }
    // Re-seat the edges that go: each one's incoming half-edge now ends at
    // the new vertex.
    for (const o of option.go.edges) o.twin!.vertex = fresh;
    for (const { arriving, leaving, face } of corners) {
        // arriving ends at one of the two, leaving starts at the other.
        const link = goes(arriving) ? toKept : toFresh;
        arriving.next = link;
        link.prev = arriving;
        link.next = leaving;
        leaving.prev = link;
        writeRingFromThreading([arriving, link]); // ADR-109 phase 1
        link.face = face;
        face.isSimpleCache = null;
        const loop = mesh.getFaceEdges(face, 'outer');
        face.surface = loop.length === 4 ? makeQuadRuledSurface(loop) : { kind: 'planar' };
    }
    v.halfEdge = option.stay.edges[0];
    fresh.halfEdge = option.go.edges[0];
    return fresh;
}

/**
 * Carry out a planned move at `t`, topology changes included: each corner
 * the plan splits is split the way this direction calls for, then every
 * vertex goes to its place. Not undone by a second call: the caller
 * snapshots the mesh when it needs to roll back.
 *
 * @throws {PlaneResolveRejection} when `t` is outside the feasible range;
 * nothing is changed.
 * @internal
 */
export function commitPlaneMove(mesh: HalfEdgeMesh, plan: PlaneMovePlan, t: number): { added: Vertex[] } {
    const limit = planeMoveLimitAt(plan, t);
    if (limit) throw limitRejection(limit);
    const added: Vertex[] = [];
    for (const split of plan.splits) {
        const option = t > 0 ? split.positive : split.negative;
        if (!option) throw limitRejection({ t: 0, reason: 'needs-new-edge', faceIds: [], vertexIds: [split.vertex.id] });
        const fresh = splitCorner(mesh, split.vertex, option);
        split.vertex.position.copy(split.origin).addScaledVector(option.stay.rate, t);
        fresh.position.copy(split.origin).addScaledVector(option.go.rate, t);
        added.push(fresh);
    }
    for (const m of plan.vertices) {
        planeMoveVertexAt(m, t, m.vertex.position);
    }
    for (const arc of plan.arcs) setArcAt(arc, t);
    setEllipsesAt(plan.ellipses, t);
    placeSurfaces(plan, t);
    return { added };
}

/**
 * Refresh the spatial index for everything a plan moved: the vertices
 * (with any `added` by a corner split), the edges of the touched faces,
 * and the faces.
 * @internal
 */
export function reindexPlaneMove(mesh: HalfEdgeMesh, plan: PlaneMovePlan, added: readonly Vertex[] = []): void {
    for (const m of plan.vertices) {
        mesh.spatialIndex.update({ id: m.vertex.id, position: m.vertex.position, type: 'vertex' });
    }
    for (const v of [...plan.splits.map((sp) => sp.vertex), ...added]) {
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    }
    for (const face of plan.touchedFaces) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            const start = he.twin ? he.twin.vertex.position : he.prev?.vertex.position;
            if (!start) continue;
            mesh.spatialIndex.update({ id: he.id, position: start, type: 'edge', start, end: he.vertex.position });
        }
        mesh.reindexFace(face);
    }
}

/**
 * ADR-101 D1 — offset a set of faces by one signed distance, in place:
 * each face's plane moves `distance` along its own normal, every other
 * face holds its plane, and the vertices are re-derived. Topology is
 * unchanged. Faces in several connected components each offset by the
 * same distance.
 *
 * Success mutates `mesh`; a refusal leaves it exactly as it was.
 *
 * @throws {PlaneResolveRejection}
 * @internal
 */
export function offsetFaceSet(mesh: HalfEdgeMesh, faces: readonly Face[], distance: number): PlaneMovePlan {
    if (!Number.isFinite(distance) || distance === 0) {
        throw new PlaneResolveRejection('nothing-to-move', /* internal */ `the offset distance ${distance} moves nothing.`);
    }
    const rates = new Map<string, number>();
    for (const face of faces) rates.set(face.id, 1);
    const plan = planPlaneMove(mesh, rates);
    let added: Vertex[] = [];
    if (plan.splits.length === 0) {
        applyPlaneMove(plan, distance);
        const errors = validateMesh(mesh);
        if (errors.length > 0) {
            applyPlaneMove(plan, 0);
            throw new PlaneResolveRejection(
                'invalid-result',
                /* internal */ `the offset mesh is not valid: ${errors[0]}`,
                faces.map((f) => f.id),
            );
        }
    } else {
        // A corner splits: the topology changes, so roll back by snapshot.
        const limit = planeMoveLimitAt(plan, distance);
        if (limit) throw limitRejection(limit);
        const before = mesh.toJSON();
        let errors: string[];
        try {
            added = commitPlaneMove(mesh, plan, distance).added;
            errors = validateMesh(mesh);
        } catch (err) {
            mesh.fromJSON(before);
            throw err;
        }
        if (errors.length > 0) {
            mesh.fromJSON(before);
            throw new PlaneResolveRejection(
                'invalid-result',
                /* internal */ `the offset mesh is not valid: ${errors[0]}`,
                faces.map((f) => f.id),
            );
        }
    }
    reindexPlaneMove(mesh, plan, added);
    return plan;
}
