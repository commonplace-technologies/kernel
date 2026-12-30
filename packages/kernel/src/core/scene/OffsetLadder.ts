/**
 * The Offset ladder (ADR-095), split out of `OffsetCore.ts`:
 * the point rung ({@link ladderVertexStep}), the edge rung
 * ({@link ladderEdgeStep}, with its circle and arc cases), a loose
 * selection moved by one vector ({@link groupOffsetStep}), and the edge
 * copies and strips they build from.
 */
// The facade builders this file calls on a mesh are registered by this module.
import '../half-edge/CurvedSurfaceBuilders';
import { Matrix4, Vector3 } from '../math/linear';
import { isProfileCurve, pointOnProfileCurve, type ProfileCurve } from '../half-edge/RevolvePatch';
import { carryCurve } from '../math/CarryCurve';
import { SnapshotCommand } from '../commands/MeshCommands';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { edgeChainOffsetArcs, edgeChainOffsetCrosses, edgeChainOffsetFeasible, edgeChainOffsetPositions, planEdgeChainOffset, type EdgeChainOffsetPlan } from '../half-edge/EdgeChainOffset';
import { sampleHalfEdgeUniform, tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { faceHoldingWire, flatFaceNormal, vertexTouchesFace } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { verticesAt } from '../half-edge/CoincidentVertices';
import { faceOnSweptCurve, sheetOnSweptLine, sweptQuadFilled, type Post } from '../half-edge/SweptQuad';
import { openEditCheck } from '../half-edge/ScopedValidation';
import { pairClosedShell } from '../half-edge/ClosedShellPairs';
import { offsetFaceNormal } from '../half-edge/OffsetPlan';
import { isPlaneResolveRejection } from '../half-edge/PlaneResolve';
import { collectVertexFans, edgeStoresRadialRing, facesAroundEdge } from '../half-edge/RadialRingCore';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { TOLERANCES } from '../math/KernelTolerances';
import { orientRailB } from '../verbs/skinVerb';
import { edgeEndpoints } from './OffsetOperands';
import { closeSweepBesideCorners } from './SweepBesideCorner';
import { offsetCircleOrNull } from '../half-edge/OffsetCircleCore';
import { drawFilledFromArrangement } from '../half-edge/FaceDetection';
import { ladderInPlaneTol, ladderMinDistance, refuse, run, sayPair, wrapped, type OffsetStepEnv } from './OffsetStepEnv';
import { offsetSaid } from '../half-edge/OffsetSaid';
import { say as raise, sentences } from '../messages/say';
import { sentencesAtLoad, renderSaidAtLoad } from '../messages/sayAtLoad';

/**
 * The vertex at `p`: an existing one within the weld tolerance, else a
 * split of the edge under `p`, else a new free vertex — the resolution
 * the line tool makes for a free-space click, so a ladder
 * endpoint landing on existing geometry joins it as a drawn line would.
 * @internal
 */
export function vertexAt(mesh: HalfEdgeMesh, p: Vector3): Vertex {
    const existing = mesh.findVertexAt(p);
    if (existing) return existing;
    // `findEdgeAtPoint` tests each edge against its true curve, so a point
    // on an arc's CHORD (the concentric copy of a D-shape's arc lands
    // exactly there) finds nothing and becomes a free vertex.
    // Within the weld tolerance, as the Line tool's `resolveLineEnd`: a
    // fixed 0.1 split an edge that merely passed near a copy of a small
    // profile. Split at the point of the edge nearest `p`, not at `p`, so
    // an arc split off its curve does not miss its new vertex (found by the tool fuzzer).
    const edge = mesh.findEdgeAtPoint(p, activeWeldTolerance());
    if (edge) return mesh.splitEdge(edge, mesh.nearestPointOnEdge(edge, p) ?? p);
    return mesh.addVertex(p);
}

/**
 * Can the ladder's commit copy `he`'s curve? It draws the offset copy of
 * a line as a line and of an arc, ellipse or cubic Bézier as the curve
 * moved; any other curve (a surface trim, a curve two surfaces share) it
 * would draw as a STRAIGHT edge between the moved endpoints, under a
 * preview that showed the curve.
 * @internal
 */
export function ladderCopiesCurve(he: HalfEdge): boolean {
    return he.curve.type === 'line' || isProfileCurve(he.curve);
}

/**
 * Draw `he`'s curve moved by `offset` as the edge `aCopy` – `bCopy` (the
 * moved ends of `he`, `twin.vertex` → `vertex`), from whichever end the
 * moved curve starts at; `skipFaceDetection` as for `makeArcEdge`.
 * @internal
 */
export function makeMovedCurveEdge(mesh: HalfEdgeMesh, he: HalfEdge, offset: Vector3, aCopy: Vertex, bCopy: Vertex, skipFaceDetection = false): HalfEdge {
    const moved = carryCurve(he.curve, new Matrix4().makeTranslation(offset.x, offset.y, offset.z)) as ProfileCurve;
    const t0 = pointOnProfileCurve(moved, 0);
    const [v1, v2] = t0.distanceTo(aCopy.position) <= t0.distanceTo(bCopy.position) ? [aCopy, bCopy] : [bCopy, aCopy];
    // (A corner the curve only passes near carries how far off it is; so does its copy.)
    const { a, b } = edgeEndpoints(he);
    for (const [from, to] of [[a, aCopy], [b, bCopy]]) if (from.tol !== undefined) to.tol = Math.max(from.tol, to.tol ?? 0);
    return skipFaceDetection
        ? mesh.makeArcEdge(v1, v2, moved, true, true)
        : drawFilledFromArrangement(mesh, () => [mesh.makeArcEdge(v1, v2, moved)], true)[0];
}

/**
 * The refusal for an edge operand {@link ladderCopiesCurve} rejects: the toast, and the reason inside a command.
 * @internal
 */
export const LADDER_CURVE_KIND_MESSAGE = sentencesAtLoad(raise('ladder.curve-kind'));
/**
 * The same refusal, as the reason inside a command.
 * @internal
 */
export const LADDER_CURVE_KIND_REASON = renderSaidAtLoad(raise('ladder.curve-kind')).message;

/**
 * The half-edge of `he`'s edge with NO face — the rail a fin is raised
 * from — or `null` when both sides carry a face (an edge of a closed
 * shell has no free side; since ADR-110 phase 4 the fin takes a new use
 * of it, see commit ladder fin).
 * @internal
 */
export function boundarySide(he: HalfEdge): HalfEdge | null {
    if (he.face === null) return he;
    if (he.twin && he.twin.face === null) return he.twin;
    return null;
}

/**
 * The polyline of `he`'s offset copy under the offset vector `offset` —
 * a rigid translate of the edge's tessellation (an offset is an exact
 * translation, ADR-095 amendment 2026-09-26 (b)). Used by the preview and
 * by the commit, so they agree.
 * @internal
 */
export function ladderCopyPolyline(he: HalfEdge, offset: Vector3): Vector3[] {
    return tessellateHalfEdge(he).map((p) => p.clone().add(offset));
}

/**
 * The face an edge swept (selection contract S1: an edge offset leaves
 * the face it made selected): the ONE face of `mesh` that has both `edge`
 * and a span of its offset copy on its boundary. `null` when there is no
 * such face or more than one, in which case nothing is named.
 * @internal
 */
export function faceBetweenEdgeAndCopy(mesh: HalfEdgeMesh, edge: HalfEdge, copy: readonly HalfEdge[]): string | null {
    const beside = (he: HalfEdge | undefined): Face[] => {
        if (!he) return [];
        // Every face on the edge (ADR-110 phase 2).
        return facesAroundEdge(he).filter((f) => mesh.faces.get(f.id) === f);
    };
    const mine = new Set(beside(mesh.halfEdges.get(edge.id)));
    const shared = new Set<Face>();
    for (const span of copy) {
        for (const face of beside(mesh.halfEdges.get(span.id))) if (mine.has(face)) shared.add(face);
    }
    return shared.size === 1 ? [...shared][0].id : null;
}

// ─── The group offset (ADR-095 amendment 2026-09-26 (c)) ──────────────────

/**
 * The mutation of a group offset; throws to refuse. Every loose edge
 * sweeps its face by `offset` (in its host face's plane the strip, else
 * the fin), every loose vertex draws an edge to its moved copy. Returns
 * the ids of what the members made: each edge's swept face (when it can
 * be told apart), each vertex's drawn edge.
 * @internal
 */
export function applyGroupOffset(
    mesh: HalfEdgeMesh,
    edges: readonly HalfEdge[],
    vertices: readonly Vertex[],
    offset: Vector3,
): string[] {
    const made: string[] = [];
    const fins: Foot[] = [];
    // 1. Loose edges sweep their faces.
    for (const e of edges) {
        const he = mesh.halfEdges.get(e.id);
        if (!he) throw new Error('a selected edge no longer exists.');
        if (he.vertex === he.twin?.vertex) {
            throw new Error('a closed circle has no endpoints to offset from — select its face.');
        }
        if (!ladderCopiesCurve(he)) throw new Error(LADDER_CURVE_KIND_REASON);
        const host = he.face ?? he.twin?.face ?? null;
        let inPlane = false;
        if (host) {
            const n = offsetFaceNormal(mesh, host);
            inPlane = n.lengthSq() > 0
                && Math.abs(offset.dot(n.normalize())) / offset.length() < ladderInPlaneTol();
        }
        if (!inPlane) fins.push(footOf(mesh, he));
        const swept = inPlane ? ladderStrip(mesh, he, offset) : ladderFin(mesh, he, offset);
        if (swept) made.push(swept);
    }
    if (!fins.every((foot) => isSwept(mesh, foot, offset))) throw new Error(NOT_SKINNED);
    // 2. Loose vertices draw their edges.
    for (const v0 of vertices) {
        const v = mesh.vertices.get(v0.id);
        if (!v) throw new Error('a selected vertex no longer exists.');
        const end = vertexAt(mesh, v.position.clone().add(offset));
        if (end === v) throw new Error('the offset point is the vertex itself.');
        for (const drawn of sketchDrawSegment(mesh, v, end)) made.push(drawn.id);
    }
    return made;
}

/**
 * Commit a group offset — several loose edges, or several loose vertices,
 * each moved by `offset` — as ONE `SnapshotCommand` named `Offset
 * selection`, or refuse visibly and run nothing. `made` is what each
 * member made ({@link applyGroupOffset}).
 * @internal
 */
export function groupOffsetStep(
    mesh: HalfEdgeMesh,
    input: { edges: readonly HalfEdge[]; vertices: readonly Vertex[]; offset: Vector3 },
    env: OffsetStepEnv,
): { committed: boolean; made: string[] } {
    const { offset } = input;
    if (offset.length() < ladderMinDistance()) {
        refuse(env, 'zero-distance', sentences(raise('ladder.zero', { what: 'offset' })));
        return { committed: false, made: [] };
    }
    const failure: { error: unknown } = { error: null };
    let made: string[] = [];
    const command = new SnapshotCommand(mesh, wrapped(env, () => {
        // Scoped to what the step wrote (`openEditCheck`), not the whole mesh.
        const check = openEditCheck(mesh);
        try {
            made = applyGroupOffset(mesh, input.edges, input.vertices, offset);
            const errors = check.validate();
            if (errors.length > 0) throw new Error(`the result is not a valid mesh: ${errors[0]}`);
        } catch (err) {
            check.close();
            failure.error = err;
            throw err;
        }
    }), sentences(raise('step.offset-selection')));
    const committed = run(env, command, failure);
    if (!committed && failure.error !== null) {
        const err = failure.error;
        refuse(env, 'cannot-build', err instanceof Error ? err.message : String(err));
    }
    return { committed, made: committed ? made : [] };
}

// ─── The ladder's rungs (ADR-095 amendment 2026-09-23) ────────────────────

/**
 * Commit the point rung: one edge from `vertex` to the vertex moved by
 * `offset`, through the Line op (crossings split, faces detect as a drawn
 * line's would) — ONE `SnapshotCommand` named `Offset point to edge` — or
 * refuse visibly. `made` is the drawn edge.
 * @internal
 */
export function ladderVertexStep(
    mesh: HalfEdgeMesh,
    input: { vertex: Vertex; offset: Vector3 },
    env: OffsetStepEnv,
): { committed: boolean; made: string[] } {
    const { vertex, offset } = input;
    if (offset.length() < ladderMinDistance()) {
        refuse(env, 'zero-distance', sentences(raise('ladder.zero', { what: 'offset' })));
        return { committed: false, made: [] };
    }
    const failure: { error: unknown } = { error: null };
    let made: string[] = [];
    const command = new SnapshotCommand(mesh, wrapped(env, () => {
        // Scoped to what the step wrote (`openEditCheck`), not the whole mesh.
        const check = openEditCheck(mesh);
        try {
            const end = vertexAt(mesh, vertex.position.clone().add(offset));
            if (end === vertex) throw new Error('the offset point is the vertex itself.');
            made = sketchDrawSegment(mesh, vertex, end).map((drawn) => drawn.id);
            const errors = check.validate();
            if (errors.length > 0) throw new Error(`the result is not a valid mesh: ${errors[0]}`);
        } catch (err) {
            check.close();
            failure.error = err;
            throw err;
        }
    }), sentences(raise('step.offset-point-to-edge')));
    const committed = run(env, command, failure);
    if (!committed && failure.error !== null) {
        const err = failure.error;
        refuse(env, 'cannot-build', err instanceof Error ? err.message : String(err));
    }
    return { committed, made: committed ? made : [] };
}

/**
 * What an edge rung reads off its operand when it starts: the host face's
 * unit normal (`null` for a free edge), and an arc's concentric plan
 * (`null` for a line, or an arc the planner refuses).
 * @internal
 */
export interface LadderEdgePlan {
    hostNormal: Vector3 | null;
    arcPlan: EdgeChainOffsetPlan | null;
    /** A closed circle (a self-loop arc): its center, radius and unit normal; else `null`. */
    circle?: LadderCircle | null;
}

/**
 * A closed circle operand of the edge rung (2026-10-24): one self-loop
 * arc edge. In its plane it offsets to the concentric circle and the ring
 * between; off it, to the open cylinder between it and its translated copy.
 * @internal
 */
export interface LadderCircle {
    center: Vector3;
    radius: number;
    normal: Vector3;
}

/**
 * Start loading the closed circle's rung (`OffsetCircle`, off first
 * paint), for a gesture that will commit one.
 * @internal
 */
export function warmLadderCircle(): void {
    offsetCircleOrNull();
}

/**
 * The closed circle `he` runs round, or `null` for any other edge.
 * @internal
 */
export function ladderCircleOf(he: HalfEdge): LadderCircle | null {
    if (he.curve.type !== 'arc' || he.vertex !== he.twin?.vertex) return null;
    // A self-loop arc is always the full circle (validator rule 15(e)).
    const arc = he.curve as ArcCurve;
    return { center: arc.center.clone(), radius: arc.radius, normal: arc.normal.clone().normalize() };
}

/**
 * Plan the edge rung of `he` in `hostFace` (or free).
 * @internal
 */
export function planLadderEdge(mesh: HalfEdgeMesh, he: HalfEdge, hostFace: Face | null): LadderEdgePlan {
    let hostNormal: Vector3 | null = null;
    if (hostFace) {
        const n = offsetFaceNormal(mesh, hostFace);
        hostNormal = n.lengthSq() > 0 ? n.normalize() : null;
    }
    const circle = ladderCircleOf(he);
    if (circle) return { hostNormal, arcPlan: null, circle };
    let arcPlan: EdgeChainOffsetPlan | null = null;
    if (he.curve.type === 'arc') {
        const arc = he.curve as ArcCurve;
        const { a, b } = edgeEndpoints(he);
        try {
            arcPlan = planEdgeChainOffset([a.position, b.position], arc.normal, [arc]);
        } catch (err) {
            if (!isPlaneResolveRejection(err)) throw err;
        }
    }
    return { hostNormal, arcPlan, circle: null };
}

/**
 * Does `offset` lie in the host face's plane (the strip, not the fin)?
 * @internal
 */
export function ladderOffsetInPlane(plan: LadderEdgePlan, offset: Vector3): boolean {
    if (!plan.hostNormal) return false;
    const len = offset.length();
    if (len < ladderMinDistance()) return false;
    return Math.abs(offset.dot(plan.hostNormal)) / len < ladderInPlaneTol();
}

/**
 * Does `offset` offset the ARC operand in its own plane — the concentric
 * copy (2026-10-04)? Off its plane an arc is translated (the fin).
 * @internal
 */
export function ladderArcConcentric(plan: LadderEdgePlan, offset: Vector3): boolean {
    if (!plan.arcPlan) return false;
    const len = offset.length();
    if (len < ladderMinDistance()) return false;
    return Math.abs(offset.dot(plan.arcPlan.normal)) / len < ladderInPlaneTol();
}

/**
 * Does `offset` offset the closed CIRCLE operand in its own plane — the
 * concentric circle (2026-10-24)? Off its plane it is translated (the tube).
 * @internal
 */
export function ladderCircleConcentric(plan: LadderEdgePlan, offset: Vector3): boolean {
    if (!plan.circle) return false;
    const len = offset.length();
    if (len < ladderMinDistance()) return false;
    return Math.abs(offset.dot(plan.circle.normal)) / len < ladderInPlaneTol();
}

/**
 * How far `p` lies from the circle's center, measured in its plane.
 * @internal
 */
export function ladderCircleRadiusAt(circle: LadderCircle, p: Vector3): number {
    const d = p.clone().sub(circle.center);
    return d.addScaledVector(circle.normal, -d.dot(circle.normal)).length();
}

/**
 * The signed change of radius an in-plane offset asks of the circle: from
 * `from` to `from + offset` (positive outward). With no FROM, the
 * offset's part along the radius through the circle's vertex.
 * @internal
 */
export function ladderCircleDistance(circle: LadderCircle, from: Vector3 | null, offset: Vector3, seam: Vector3): number {
    if (from) return ladderCircleRadiusAt(circle, from.clone().add(offset)) - ladderCircleRadiusAt(circle, from);
    const radial = seam.clone().sub(circle.center);
    radial.addScaledVector(circle.normal, -radial.dot(circle.normal));
    return radial.lengthSq() > 0 ? offset.dot(radial.normalize()) : 0;
}

/**
 * How far `offset` sweeps an edge translated by it: a straight edge only
 * what is across it; any other curve the full move.
 * @internal
 */
export function ladderTranslateSweep(he: HalfEdge, offset: Vector3): number {
    if (he.curve.type !== 'line') return offset.length();
    const { a, b } = edgeEndpoints(he);
    const along = new Vector3().subVectors(b.position, a.position);
    if (along.lengthSq() === 0) return offset.length();
    along.normalize();
    return offset.clone().addScaledVector(along, -offset.dot(along)).length();
}

/**
 * Commit the edge rung of `he` under `offset` — ONE `SnapshotCommand`
 * named `Offset edge to face` — or refuse visibly and run nothing. The
 * fork: an arc offset in its own plane is the concentric arc at
 * `concentric` (signed, positive to the left of the arc; default: the
 * offset's part across the arc's midpoint), the annular sector between;
 * an offset in the host plane is the strip through the Line op;
 * otherwise, and always for a free edge, the fin. `made` is the face it
 * swept, when it can be told apart.
 * @internal
 */
export function ladderEdgeStep(
    mesh: HalfEdgeMesh,
    input: { he: HalfEdge; offset: Vector3; plan: LadderEdgePlan; concentric?: number },
    env: OffsetStepEnv,
): { committed: boolean; made: string | null } {
    const { he, offset, plan } = input;
    if (plan.circle) return ladderCircleStep(mesh, { he, offset, circle: plan.circle, concentric: input.concentric }, env);
    // An arc offset in its own plane is the concentric arc (2026-10-04).
    const arcPlan = ladderArcConcentric(plan, offset) ? plan.arcPlan : null;
    const concentric = arcPlan ? (input.concentric ?? offset.dot(arcPlan.sides[0])) : 0;
    const sweep = arcPlan ? Math.abs(concentric) : ladderTranslateSweep(he, offset);
    if (sweep < ladderMinDistance()) {
        refuse(env, 'zero-distance', sentences(raise('ladder.zero', { what: 'depth' })));
        return { committed: false, made: null };
    }
    if (arcPlan && !edgeChainOffsetFeasible(arcPlan, concentric)) {
        const format = env.formatDistance;
        const limit = concentric > 0 ? arcPlan.max! : arcPlan.min!;
        sayPair(env, 'cannot-build', offsetSaid('chain.too-far', { what: 'arc', limit: Math.abs(limit) }, format));
        return { committed: false, made: null };
    }
    const inPlane = ladderOffsetInPlane(plan, offset);
    // The manager swallows a throwing action (it rolls the snapshot back
    // and routes the error to its `onError`), so the reason is captured
    // here, inside the action, to name it in the refusal.
    const failure: { error: unknown } = { error: null };
    let made: string | null = null;
    const command = new SnapshotCommand(mesh, wrapped(env, () => {
        // Scoped to what the step wrote (`openEditCheck`), not the whole mesh.
        const check = openEditCheck(mesh);
        try {
            if (arcPlan) made = ladderArcStrip(mesh, he, arcPlan, concentric);
            else made = inPlane ? ladderStrip(mesh, he, offset) : ladderFin(mesh, he, offset);
            const errors = check.validate();
            if (errors.length > 0) {
                throw new Error(`the result is not a valid mesh: ${errors[0]}`);
            }
        } catch (err) {
            check.close();
            failure.error = err;
            throw err;
        }
    }), sentences(raise('step.offset-edge-to-face')));
    const committed = run(env, command, failure);
    if (!committed && failure.error !== null) {
        const err = failure.error;
        refuse(env, 'cannot-build', err instanceof Error ? err.message : String(err));
    }
    // Not committed with no captured error: the W13 postcondition gate
    // refused and has already reported it.
    return { committed, made: committed ? made : null };
}

/**
 * The edge rung of a closed circle (2026-10-24), ONE `SnapshotCommand`
 * named `Offset edge to face`: in the circle's plane the concentric circle
 * at `concentric` (signed change of radius, positive outward; default:
 * the offset's part along the radius through the circle's vertex) and the
 * ring between (`OffsetCircle.ladderCircleRing`); off it the open
 * cylinder to the translated copy (`OffsetCircle.ladderCircleTube`), both
 * loaded lazily off first paint (`OffsetCircleCore`). `made` is the ring
 * or the cylinder's wall.
 * @internal
 */
function ladderCircleStep(
    mesh: HalfEdgeMesh,
    input: { he: HalfEdge; offset: Vector3; circle: LadderCircle; concentric?: number },
    env: OffsetStepEnv,
): { committed: boolean; made: string | null } {
    const { he, offset, circle } = input;
    const inPlane = ladderCircleConcentric({ hostNormal: null, arcPlan: null, circle }, offset);
    const distance = inPlane ? (input.concentric ?? ladderCircleDistance(circle, null, offset, he.vertex.position)) : 0;
    const sweep = inPlane ? Math.abs(distance) : offset.length();
    if (sweep < ladderMinDistance()) {
        refuse(env, 'zero-distance', sentences(raise('ladder.zero', { what: 'depth' })));
        return { committed: false, made: null };
    }
    if (inPlane && circle.radius + distance <= circle.radius * TOLERANCES.planeResolveCollapse) {
        const format = env.formatDistance;
        sayPair(env, 'cannot-build', offsetSaid('chain.too-far', { what: 'circle', limit: circle.radius }, format));
        return { committed: false, made: null };
    }
    const builders = offsetCircleOrNull();
    if (!builders) {
        refuse(env, 'loading', sentences(raise('ladder.loading')));
        return { committed: false, made: null };
    }
    const failure: { error: unknown } = { error: null };
    let made: string | null = null;
    const command = new SnapshotCommand(mesh, wrapped(env, () => {
        // Scoped to what the step wrote (`openEditCheck`), not the whole mesh.
        const check = openEditCheck(mesh);
        try {
            made = inPlane
                ? builders.ladderCircleRing(mesh, he, circle, distance, ladderInPlaneTol())
                : builders.ladderCircleTube(mesh, he, circle, offset);
            const errors = check.validate();
            if (errors.length > 0) {
                throw new Error(`the result is not a valid mesh: ${errors[0]}`);
            }
        } catch (err) {
            check.close();
            failure.error = err;
            throw err;
        }
    }), sentences(raise('step.offset-edge-to-face')));
    const committed = run(env, command, failure);
    if (!committed && failure.error !== null) {
        const err = failure.error;
        refuse(env, 'cannot-build', err instanceof Error ? err.message : String(err));
    }
    return { committed, made: committed ? made : null };
}

/**
 * An edge swept IN its host face's plane: the translated copy plus the
 * two connecting segments, each drawn through the Line op so the host
 * face splits (or a new face closes) exactly as if drawn. An arc's copy
 * is the arc moved (center translated), its chords landing on its
 * endpoints first so it closes a loop the kernel can detect.
 * @internal
 */
export function ladderStrip(mesh: HalfEdgeMesh, he: HalfEdge, offset: Vector3): string | null {
    if (!ladderCopiesCurve(he)) throw new Error(LADDER_CURVE_KIND_REASON);
    const { a, b } = edgeEndpoints(he);
    const copy = ladderCopyPolyline(he, offset);
    const aCopy = vertexAt(mesh, copy[0]);
    const bCopy = vertexAt(mesh, copy[copy.length - 1]);
    if (aCopy === a || bCopy === b || aCopy === bCopy) {
        throw new Error('the offset copy lands on the edge itself.');
    }
    sketchDrawSegment(mesh, a, aCopy);
    sketchDrawSegment(mesh, b, bCopy);
    const copyEdges = he.curve.type === 'line'
        ? sketchDrawSegment(mesh, aCopy, bCopy)
        : [makeMovedCurveEdge(mesh, he, offset, aCopy, bCopy)];
    return faceBetweenEdgeAndCopy(mesh, he, copyEdges);
}

/**
 * An ARC offset in its own plane (2026-10-04): the concentric arc at
 * `distance` (radius `r ∓ distance`, same center) and the two radial
 * connectors from the arc's ends, drawn as the offset curve draws a
 * chain — connectors through the Line op, the copy as the Arc tools
 * draw an arc — so a host face splits, and a free arc closes the
 * annular sector between the two arcs.
 * @internal
 */
export function ladderArcStrip(mesh: HalfEdgeMesh, he: HalfEdge, plan: EdgeChainOffsetPlan, distance: number): string | null {
    if (edgeChainOffsetCrosses(plan, distance)) {
        throw new Error('at that distance the arc\'s copy would cross the arc.');
    }
    const { a, b } = edgeEndpoints(he);
    const [pa, pb] = edgeChainOffsetPositions(plan, distance);
    const arc = edgeChainOffsetArcs(plan, distance)[0]!;
    const aCopy = vertexAt(mesh, pa);
    const bCopy = vertexAt(mesh, pb);
    if (aCopy === a || bCopy === b || aCopy === bCopy) {
        throw new Error('the offset copy lands on the edge itself.');
    }
    sketchDrawSegment(mesh, a, aCopy);
    sketchDrawSegment(mesh, b, bCopy);
    const copyEdges = drawFilledFromArrangement(mesh, () => mesh.makeArcEdgeWithCrossings(aCopy, bCopy, arc), true);
    return faceBetweenEdgeAndCopy(mesh, he, copyEdges);
}

/**
 * A face on `rail`'s edge that is the fin it would sweep under `delta`
 * already: its outline is the edge, the edge moved by `delta` (its ends at
 * the moved ends, within the weld tolerance; a curve passing through the
 * moved middle) and two straight rulings between their ends, each in as
 * many pieces as lines ending on it made. Tool soak
 * 2026-12-20, seed 22: the top edge of a slab offset down its side by the
 * slab's thickness, whose fin is the side; the loft refused a copy lying
 * on the side's bottom edge.
 */
function existingFin(mesh: HalfEdgeMesh, rail: HalfEdge, delta: Vector3): Face | null {
    const tol = activeWeldTolerance();
    const near = (q: Vector3, p: Vector3): boolean => q.distanceTo(p) <= tol * Math.max(1, p.length());
    const mid = (h: HalfEdge): Vector3 => sampleHalfEdgeUniform(h, 3, mesh)[1];
    // How many of `loop`'s edges, from the `from`-th on, run straight from `a` to `b`; 0 when they do not.
    const straight = (loop: readonly HalfEdge[], from: number, a: Vector3, b: Vector3): number => {
        const span = b.clone().sub(a);
        let far = 0;
        for (let k = from; k < loop.length && loop[k].curve.type === 'line'; k++) {
            const q = loop[k].vertex.position;
            const t = q.clone().sub(a).dot(span) / span.lengthSq();
            if (t <= far || !near(q, a.clone().addScaledVector(span, t))) return 0;
            if (near(q, b)) return k + 1 - from;
            far = t;
        }
        return 0;
    };
    for (const f of facesAroundEdge(rail)) {
        if (f.innerLoops.length > 0) continue;
        const outline = mesh.getFaceHalfEdges(f, 'outer');
        const i = outline.findIndex((h) => h === rail || h === rail.twin || (h.vertex === rail.vertex && h.twin?.vertex === rail.twin?.vertex) || (h.vertex === rail.twin?.vertex && h.twin?.vertex === rail.vertex));
        if (outline.length < 4 || i < 0) continue;
        const loop = [...outline.slice(i), ...outline.slice(0, i)];
        const [a, b] = [loop[0].twin!.vertex.position, loop[0].vertex.position];
        const [pa, pb] = [a.clone().add(delta), b.clone().add(delta)];
        const up = straight(loop, 1, b, pb);
        if (up === 0) continue;
        const copy = loop[1 + up];
        const curved = rail.curve.type !== 'line';
        if (curved && !(copy?.curve.type === rail.curve.type && near(copy.vertex.position, pa) && near(mid(copy), mid(rail).add(delta)))) continue;
        const over = curved ? 1 : straight(loop, 1 + up, pb, pa);
        if (over > 0 && straight(loop, 1 + up + over, pa, a) === loop.length - 1 - up - over) return f;
    }
    return null;
}

/**
 * The post `drawn` from `v` up to `end`, in the order it runs. It can leave
 * from, pass and reach other corners at the same points, where two sheets
 * have a vertex each. `undefined` when it does not get there.
 */
function postUp(mesh: HalfEdgeMesh, v: Vertex, drawn: readonly HalfEdge[], end: Vertex): Post | undefined {
    const halves = drawn.flatMap((h) => (h.twin ? [h, h.twin] : []));
    const ends = new Set(verticesAt(mesh, end.position, end));
    const post: HalfEdge[] = [];
    for (let at = v; !ends.has(at);) {
        const left = halves.filter((h) => !post.includes(h) && !post.includes(h.twin!));
        const here = new Set(verticesAt(mesh, at.position, at));
        const next = left.find((h) => h.twin!.vertex === at) ?? left.find((h) => here.has(h.twin!.vertex));
        if (!next) return undefined;
        post.push(next);
        at = next.vertex;
    }
    return post;
}

/**
 * Why a sweep that leaves any of its face open is refused.
 * @internal
 */
export const NOT_SKINNED = 'the kernel could not skin the edge to its offset copy.';

/**
 * Draw the moved copy of `rail`, which lies at `foot` and whose posts
 * `start` and `end` are drawn, and return the face it sweeps. A curved
 * edge's face goes on its known outline as the copy is drawn, a straight
 * edge's is filled as drawn lines are, and set there when nothing filled
 * it. `null` when lines across the sweep divide it into several faces and
 * none can be told; a sweep that is open anywhere throws.
 */
function sweptFace(
    mesh: HalfEdgeMesh, rail: HalfEdge, foot: Foot, delta: Vector3, start: Post | undefined, end: Post | undefined, aCopy: Vertex, bCopy: Vertex,
): Face | null {
    const open = (): never => { throw new Error(NOT_SKINNED); };
    const named = (copy: readonly HalfEdge[]): Face | null => {
        const whole = finStandingAt(mesh, foot, delta);
        const id = whole ? null : mesh.halfEdges.get(rail.id) === rail ? faceBetweenEdgeAndCopy(mesh, rail, copy) : null;
        return whole ?? (id === null ? null : mesh.faces.get(id) ?? null);
    };
    if (rail.curve.type === 'line') {
        const copy = sketchDrawSegment(mesh, aCopy, bCopy);
        const filled = sweptQuadFilled(mesh, foot.a, foot.b, delta);
        // (A line across the fin divides it: it is all there, and its part between the edge and the copy, if any, is named.)
        if (filled === 'all') return named(copy);
        if (filled === 'none' && start && end && [rail, ...start, ...end, ...copy].every((h) => mesh.halfEdges.get(h.id) === h)) {
            const sheet = sheetOnSweptLine(mesh, rail, start, end, copy);
            if (sheet) return sheet;
        }
        closeSweepBesideCorners(mesh, foot.a, foot.b, delta);
        return sweptQuadFilled(mesh, foot.a, foot.b, delta) === 'all' ? named(copy) : open();
    }
    const there = edgeLyingAt(mesh, { ...foot, a: aCopy.position, b: bCopy.position, middle: foot.middle.clone().add(delta) });
    if (there && start && end) return faceOnSweptCurve(mesh, rail, start, end, there) ?? open();
    // (A copy that divides a face is drawn as any curve is.)
    if (!start || !end || mesh.findCommonFace(aCopy, bCopy)) {
        const copy = makeMovedCurveEdge(mesh, rail, delta, aCopy, bCopy);
        // (Along a flat face the copy divides that face, and no second one is laid on it.)
        return named([copy]) ?? (start && end && !facesAroundEdge(rail).some((f) => liesInFace(mesh, f, delta)) ? faceOnSweptCurve(mesh, rail, start, end, copy) : null) ?? open();
    }
    let face: Face | null = null;
    drawFilledFromArrangement(mesh, () => {
        const copy = makeMovedCurveEdge(mesh, rail, delta, aCopy, bCopy, true);
        // (A straight edge there, so near the curve that it stands for it, is not its copy.)
        if (copy.curve.type === rail.curve.type) face = faceOnSweptCurve(mesh, rail, start, end, copy);
        return [copy];
    }, true);
    return face ?? open();
}

/**
 * Where an edge to sweep lies: its ends, its middle and its kind of curve.
 * @internal
 */
export interface Foot { a: Vector3; b: Vector3; middle: Vector3; type: HalfEdge['curve']['type'] }

/**
 * Where `edge` lies ({@link Foot}).
 * @internal
 */
export function footOf(mesh: HalfEdgeMesh, edge: HalfEdge): Foot {
    const { a, b } = edgeEndpoints(edge);
    return { a: a.position.clone(), b: b.position.clone(), middle: sampleHalfEdgeUniform(edge, 3, mesh)[1].clone(), type: edge.curve.type };
}

/** The edges lying at `foot`, one half of each: corners parted at one point have an edge each. */
function* edgesLyingAt(mesh: HalfEdgeMesh, foot: Foot): Generator<HalfEdge> {
    const ends = new Set(verticesAt(mesh, foot.b));
    for (const v of verticesAt(mesh, foot.a)) {
        for (const h of collectVertexFans(v, mesh.loopWalkBound(), 'edgesLyingAt').flat()) {
            // (Two arcs between the same corners are two edges.)
            if (ends.has(h.vertex) && h.curve.type === foot.type
                && sampleHalfEdgeUniform(h, 3, mesh)[1].distanceTo(foot.middle) <= activeWeldTolerance()) yield h;
        }
    }
}

/**
 * The edge lying at `foot`, one half of it, or `null`.
 * @internal
 */
export function edgeLyingAt(mesh: HalfEdgeMesh, foot: Foot): HalfEdge | null {
    for (const h of edgesLyingAt(mesh, foot)) return h;
    return null;
}

/**
 * The fin under `delta` on any edge lying at `foot`: raised from a face's
 * corner, a sheet can take a vertex of its own at the same point, and it
 * then stands on an edge beside the one swept.
 */
function finStandingAt(mesh: HalfEdgeMesh, foot: Foot, delta: Vector3): Face | null {
    for (const h of edgesLyingAt(mesh, foot)) {
        const fin = existingFin(mesh, h, delta);
        if (fin) return fin;
    }
    return null;
}

/** Whether `delta` runs in the plane of the face `f`: a flat one, also where it is stored as a ruled quad. */
function liesInFace(mesh: HalfEdgeMesh, f: Face, delta: Vector3): boolean {
    const n = flatFaceNormal(mesh, f);
    return n !== null && Math.abs(delta.dot(n)) / delta.length() < ladderInPlaneTol();
}

/**
 * Whether what the edge at `foot` swept under `delta` is there in full, for
 * several edges swept one after another: a later one can draw again what an
 * earlier one made.
 * @internal
 */
export function isSwept(mesh: HalfEdgeMesh, foot: Foot, delta: Vector3): boolean {
    return foot.type === 'line' ? sweptQuadFilled(mesh, foot.a, foot.b, delta) === 'all' : finStandingAt(mesh, foot, delta) !== null;
}

/**
 * The edge rung leaving the plane, and every free edge: the fin —
 * the ruled quad between the edge and its translated copy. Two
 * recipes, by whether the edge already bounds a face:
 *
 *  - **A free edge** — the Skin recipe. The copy is authored as free
 *    geometry first (its own two vertices; a line via
 *    `makeEdgeVertex`, an arc via `makeArcEdge` with the translated
 *    center), then `loftBetweenEdges` skins the edge to it with the
 *    copy aligned anti-parallel (`orientRailB`), so the quad is never
 *    a bow-tie.
 *  - **A face-bound edge** — drawn, as the Line tool would draw it:
 *    the two rulings from the edge's endpoints through
 *    `sketchDrawSegment`, then the copy edge closing the 4-cycle (a
 *    line through the same op, whose face the plane's fill makes; an arc
 *    via `makeArcEdge`, whose face goes on the known outline, `SweptQuad`).
 *    When that leaves no face, the face is set on corners of its own, and
 *    when that cannot be either, the sweep is refused. Measured 2026-09-23: `loftBetweenEdges`
 *    splices its rulings into the endpoint rotations with
 *    `linkEdgePairAtVertex`, and at a vertex that already carries a
 *    face fan that splice threads the host's loop through the fin
 *    (validator: "loop did not close", rail B "not on boundary
 *    loop") — for a line rail and an arc rail alike; Skin's own
 *    coverage is free wires only. The drawn 4-cycle goes through the
 *    boundary-fan sort an earlier change retired (a post at a face-boundary
 *    vertex lands in the fan's boundary gap) and closes validator-
 *    clean as a `ruled` quad with the arc rails intact.
 *
 *    A wire lying in a face (a slit or a bridge, both halves
 *    face-less: `FaceRegion.faceHoldingWire`) is drawn the same way:
 *    the face's region runs along both its sides, so it is not a free
 *    rail, and the loose-edge loft would thread the face's loop through
 *    the fin (the tool fuzzer's `offset-overlap-null-label`).
 *    Where a ruling cannot be placed (a post from a slit's
 *    tip at a junction of wires) the sketch path refuses with its
 *    typed `NonManifoldRejection`.
 *
 *  - **An edge with a face on BOTH sides** (an edge of a closed shell,
 *    or one that already carries a fin) has no free side. Since
 *    ADR-110 phase 4 (decision 2026-10-15) the fin takes a NEW use
 *    of it: built as for a loose edge, on a free copy of the edge that
 *    `loftBetweenEdges` joins onto it, so the fin stands on the edge
 *    beside the faces already there. It used to be refused ("no free
 *    side to raise a fin from").
 * @internal
 */
export function ladderFin(mesh: HalfEdgeMesh, he: HalfEdge, offset: Vector3): string | null {
    const rail = boundarySide(he) ?? he;
    if (!ladderCopiesCurve(rail)) throw new Error(LADDER_CURVE_KIND_REASON);
    // No free side, or an edge that already has more than one use: the
    // loft takes a new use (ADR-110 phase 4). A wire from a face's corner is drawn.
    const fullUse = rail.face !== null || edgeStoresRadialRing(rail);
    const { a, b } = edgeEndpoints(rail);
    const faceBound = !fullUse && (rail.twin?.face != null || faceHoldingWire(mesh, rail) !== null || vertexTouchesFace(mesh, a) || vertexTouchesFace(mesh, b));
    const delta = offset.clone();
    // The fin there already (an edge of a box offset down its own wall,
    // by the wall's height): it is that face, and nothing is drawn.
    const there = existingFin(mesh, rail, delta);
    if (there) return there.id;

    // (The loft draws its own sides; where one is there already, swept from
    // the next edge, the fin is drawn, and shares it.)
    const topThere = [a, b].some((v) => mesh.findVertexAt(v.position.clone().add(delta)));
    // (Into a face standing on the edge already it runs in that face's plane, and divides it as drawn lines do.)
    if (faceBound || (fullUse && (topThere || facesAroundEdge(rail).some((f) => liesInFace(mesh, f, delta))))) {
        const aCopy = vertexAt(mesh, a.position.clone().add(delta));
        const bCopy = vertexAt(mesh, b.position.clone().add(delta));
        if (aCopy === a || bCopy === b || aCopy === bCopy) {
            throw new Error('the offset copy lands on the edge itself.');
        }
        // (Drawing a post can draw the edge again, so its place is read first.)
        const foot = footOf(mesh, rail);
        const [postA, postB] = [postUp(mesh, a, sketchDrawSegment(mesh, a, aCopy), aCopy), postUp(mesh, b, sketchDrawSegment(mesh, b, bCopy), bCopy)];
        const now = mesh.halfEdges.get(rail.id) === rail ? rail : edgeLyingAt(mesh, foot);
        if (!now) throw new Error(NOT_SKINNED);
        const fin = sweptFace(mesh, now, foot, delta, postA, postB, aCopy, bCopy);
        // (Raised into a solid from its edge, the fin can come between two of its faces there.)
        if (fin) pairClosedShell(mesh, [fin, ...mesh.getFaceHalfEdges(fin).filter(edgeStoresRadialRing).flatMap((h) => facesAroundEdge(h))]);
        return fin?.id ?? null;
    }

    // A copy's end that lands on a vertex there already (the top corner
    // of the fin the rung before raised from the next edge) is that
    // vertex: a second vertex at its place leaves the loft no fin to build.
    const aAt = a.position.clone().add(delta);
    const bAt = b.position.clone().add(delta);
    const aCopy = mesh.findVertexAt(aAt) ?? mesh.addVertex(aAt);
    const bThere = mesh.findVertexAt(bAt);
    let copy: HalfEdge;
    if (rail.curve.type !== 'line') {
        copy = makeMovedCurveEdge(mesh, rail, delta, aCopy, bThere ?? mesh.addVertex(bAt), true);
    } else {
        copy = bThere ? mesh.makeFaceEdge(aCopy, bThere, true) : mesh.makeEdgeVertex(aCopy, bAt).edge;
    }
    const railB = orientRailB(rail, copy);
    const face = mesh.loftBetweenEdges(rail, railB);
    if (!face) throw new Error(NOT_SKINNED);
    return face.id;
}
