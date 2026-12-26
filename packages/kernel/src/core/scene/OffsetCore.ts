/**
 * The Offset tool's model changes, store-free
 * (ADR-048 the unified Offset, ADR-078 the single commit dispatcher,
 * ADR-101 the face set and the offset curve, the ADR-095 ladder).
 *
 * One step per mode, each the whole commit of that mode as ONE undo step:
 *
 * - {@link faceOffsetStep} — Push of one face: `planOffset` names
 *   the executor ({@link executeOffsetPlan}), the result is validated,
 *   and the mesh's before and after go into an `ExtrudeStateChangeCommand`
 *   named `Offset`. The operand policy lives here: a through-style push
 *   on a `−1` void is refused (ADR-014 Q2), a single curved face the
 *   planner cannot push is refused (`curvedPushRefusal`).
 * - {@link frameInsetStep} — the frame inset of a face's outer loop.
 * - {@link faceSetOffsetStep} — a face set moved in place (`Offset
 *   faces`) or given a wall (`Offset wall`), from {@link planFaceSetOffset}.
 * - {@link chainOffsetStep} — the offset curve of an edge chain (`Offset
 *   edges`), from {@link planChainOffset}.
 * - {@link groupOffsetStep} — several loose edges or vertices moved by
 *   one vector (`Offset selection`).
 * - {@link ladderVertexStep} / {@link ladderEdgeStep} — the ladder's
 *   point rung (`Offset point to edge`) and edge rung (`Offset edge to
 *   face`).
 *
 * The Offset tool keeps its preview, snapping, typed-value parsing,
 * selection and footer, and calls these on commit; the Offset verb
 * (`core/verbs/offsetVerb.ts`) calls them headlessly. Each step runs its
 * command through `env.execute` (the tool's runs the imprint and
 * remembers the commit for a retype; the verb's runs the imprint) and
 * says why it refused through `env.notify`, with the tool's codes and
 * sentences.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { ExtrudeStateChangeCommand, StateChangeCommand, type OffsetGestureMetadata } from '../commands/MeshCommands';
import { closedBandToAxis } from '../half-edge/ClosedBandPastReach';
import { computeFrameInsetPositions, frameInsetIsInvalid, maxSafeFrameInset } from '../half-edge/CurvedSurfaceBuilders';
import { edgeCurveToJSON } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import { openEditCheck } from '../half-edge/ScopedValidation';
import { outsetFrameSide, outsetLeavesSurface } from '../half-edge/FrameOutset';
import { isIntrinsicDiscFace } from '../half-edge/HostPatchCore';
import { DegenerateFaceNormal } from '../half-edge/DegeneracyErrors';
import { isMeshClosed } from '../half-edge/MeshValidator';
import { curvedPushRefusal, offsetFaceNormal, planOffset } from '../half-edge/OffsetPlan';
import { TOLERANCES } from '../math/KernelTolerances';
import { FACE_PROBE_REL } from '../math/tolerances/scene';
import { invalidResultRefusal } from '../half-edge/OffsetSelfCrossing';
import { faceHoleOutlines } from '../half-edge/FrameInsetHoles';
import { drawClosedFrame, frameInsetCloseAt, frameInsetClosingDistance } from './FrameInsetClose';
import { type FaceOffsetPolicy, executeOffsetPlan } from './OffsetPlanExecution';
import { type OffsetNoticeEnv, restoreStart, offsetMinDistance, refuse, refuseSaid, type OffsetStepEnv } from './OffsetStepEnv';
import { stateThicknessLoss } from './OffsetFaceSet';
import { loneSheetLean } from '../half-edge/OffsetWallShift';
import { joinSolidsThePushMet, pushStartBox } from '../half-edge/PushJoinsSolids';
import { closedShell } from '../half-edge/HingeLine';
import { pushThroughItself } from './OffsetThroughItself';
import { partEmptiedByPush, pushedPastBack } from './PushToBackFace';
import { withCappedSheet } from './OffsetCappedSheet';
import { findSolidShells } from '../half-edge/DisjointShells';
import { rodPushedToAxis, rodSweepToAxis, type RodWall } from './PushPastAxis';
import { offsetSaid } from '../half-edge/OffsetSaid';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';
import { faceIdsNamedInMesh, giveFaceIds } from '../half-edge/FaceIdKeep';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { say, sentences } from '../messages/say';

// The modes split out of this file, re-exported for its callers.
export { ladderInPlaneTol, offsetMinDistance, ladderMinDistance } from './OffsetStepEnv';
export type { OffsetNotice, OffsetNoticeEnv, OffsetStepEnv, OffsetSaid } from './OffsetStepEnv';
export {
    vertexAt,
    ladderCopiesCurve,
    LADDER_CURVE_KIND_MESSAGE,
    LADDER_CURVE_KIND_REASON,
    boundarySide,
    ladderCopyPolyline,
    faceBetweenEdgeAndCopy,
    applyGroupOffset,
    groupOffsetStep,
    ladderVertexStep,
    warmLadderCircle,
    ladderCircleOf,
    planLadderEdge,
    ladderOffsetInPlane,
    ladderArcConcentric,
    ladderCircleConcentric,
    ladderCircleRadiusAt,
    ladderCircleDistance,
    ladderTranslateSweep,
    ladderEdgeStep,
    ladderStrip,
    ladderArcStrip,
    ladderFin,
} from './OffsetLadder';
export type { LadderEdgePlan, LadderCircle } from './OffsetLadder';
export {
    canMoveFaceInPlace,
    curvedSlidePreview,
    isCurvedSlide,
    planarFacesAround,
    moveBendsNeighbor,
    isStraightPush,
    planFaceExtend,
    extrudeDistanceAlongOutward,
    executeOffsetPlan,
} from './OffsetPlanExecution';
export { carvePocketIntoSolid, onCurvedRailWall, shearVertices } from './OffsetCarvePocket';
export type { FaceOffsetPolicy, FaceOffsetExecution } from './OffsetPlanExecution';
export { planFaceSetOffset, faceSetRange, faceSetOffsetStep, THICKNESS_VARIES } from './OffsetFaceSet';
export type { FaceSetMode, FaceSetPlans } from './OffsetFaceSet';
export { planChainOffset, chainOffsetStep, chainLiftStep } from './OffsetChain';

export { outsetLeavesSurface };

/**
 * The exactness work's sibling: may this face's offset slant (ADR-095
 * amendment 2026-09-26)? A planar face bounded only by straight edges
 * (outer loop and holes), not a developed disc or a host patch, whose
 * offset plans either way (probed just off the face) are ones the shear
 * can follow — the grow / new-prism extrude, the translate of a solid's
 * face, the composer pocket and the through-cut. Curved boundaries,
 * curved hosts and sub-region bumps keep the normal-only push.
 * @internal
 */
export function canOffsetRhombically(mesh: HalfEdgeMesh, face: Face): boolean {
    if (isIntrinsicDiscFace(face) || face.surface.kind === 'host-patch') return false;
    if (!mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)) return false;
    for (const start of [face.outerLoop, ...face.innerLoops]) {
        if (!start) return false;
        let h: HalfEdge = start;
        let steps = 0;
        do {
            if (h.curve.type !== 'line') return false;
            h = h.next!;
        } while (h && h !== start && ++steps < 100_000);
    }
    const verts = mesh.getFaceVertices(face, 'outer');
    const probe = scaleFor(verts.map((v) => v.position)) * FACE_PROBE_REL;
    return RHOMBIC_PLAN_KINDS.has(planOffset(mesh, face, probe).kind)
        && RHOMBIC_PLAN_KINDS.has(planOffset(mesh, face, -probe).kind);
}

/** The offset plans a rhombic face offset can run: each slants by translating a loop or a cap. */
const RHOMBIC_PLAN_KINDS = new Set(['grow', 'sketch-cap', 'translate', 'composer-carve', 'through-cut', 'reject']);

/**
 * ADR-021 Phase 1 — the gesture metadata an `ExtrudeStateChangeCommand`
 * carries, read off `face` BEFORE the offset (the outer loop's corners and
 * curves, the normal it moves along, the signed distance, the Context's
 * sign): what the tool captures when the drag starts.
 * @internal
 */
export function faceOffsetMetadata(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    operandSign: '+1' | '-1',
): OffsetGestureMetadata {
    const metadata: OffsetGestureMetadata = {
        loopPositions: mesh.getFaceVertices(face).map((v) => v.position.clone()),
        normal: offsetFaceNormal(mesh, face),
        distance,
        operandSign,
    };
    const curves = mesh.getFaceHalfEdges(face, 'outer').map((he) => edgeCurveToJSON(he.curve));
    if (curves.length > 0) metadata.loopEdgeCurves = curves;
    return metadata;
}

/**
 * What {@link applyFaceOffset} did: `applied` — the mesh holds the
 * validated result; `executed` — an executor changed the mesh (its `top`
 * is then the face that stands for the operand, as on
 * {@link FaceOffsetExecution}), even when the postcondition then undid it.
 * @internal
 */
export interface FaceOffsetApplied {
    applied: boolean;
    executed: boolean;
    top?: Face | null;
}

/**
 * The operands of one face offset.
 * @internal
 */
export interface FaceOffsetInput extends FaceOffsetPolicy {
    faceId: string;
    /** Signed, along the face's outward normal (`offsetFaceNormal`). */
    distance: number;
    /** The in-plane slant (ADR-095 amendment 2026-09-26); zero for a square push. */
    shear: Vector3;
    startState: unknown;
}

/**
 * ADR-078 — the unified commit dispatcher. Restore `startState`, ask the
 * SINGLE `planOffset` classifier what to do (the same classifier the
 * preview reads, so preview and commit cannot diverge), run the matching
 * executor, and check the result: an invalid one is rolled back and
 * refused (`cannot-build`).
 *
 * The Euler–Poincaré invariant (`expectClosed`) is asserted only when the
 * OPERAND was a closed solid, keyed on the input so a wrongly opened shell
 * is caught rather than excused. Winding is checked as `'+1'` for both
 * operand signs: definition meshes are always positively wound,
 * the sign is Context metadata, so rule 10 catches an offset that turns a
 * definition inside out.
 * @internal
 */
export function applyFaceOffset(mesh: HalfEdgeMesh, input: FaceOffsetInput, env: OffsetNoticeEnv): FaceOffsetApplied {
    restoreStart(mesh, input.startState);
    const face = mesh.faces.get(input.faceId);
    if (!face) return { applied: false, executed: false };
    // A push at or under the model's weld is a click without a drag, as a
    // frame inset's is (plan 041 P3, class 7 D1). `planOffset`'s own floor
    // is a resolution of the face's extent, far under the weld: a sketch
    // pushed by less than a weld became a closed "box" whose cap lay on
    // its base, every side face a sliver the weld would collapse.
    if (!(Math.abs(input.distance) > offsetMinDistance()) || !Number.isFinite(input.distance)) {
        // `zero-distance`, the code a zero distance has always had (the
        // verb catalog names it so).
        refuse(
            env,
            'zero-distance', sentences(say('zero-distance#offset')),
            `(distance ${input.distance})`,
        );
        return { applied: false, executed: false };
    }
    const expectClosed = isMeshClosed(mesh);
    const plan = planOffset(mesh, face, input.distance);
    const check = openEditCheck(mesh);
    let result: ReturnType<typeof executeOffsetPlan>;
    try {
        result = executeOffsetPlan(mesh, face, plan, expectClosed, input.shear.clone(), input, env);
    } catch (err) {
        check.close();
        // A neighbor with no area (a self-crossing sweep leaves one) has no side for the push to meet: refuse.
        if (!(err instanceof DegenerateFaceNormal)) throw err;
        restoreStart(mesh, input.startState);
        refuse(env, 'degenerate-face', sentences(say('degenerate-face#neighbor')), `(${err.message})`);
        return { applied: false, executed: false };
    }
    if (!result.committed) { check.close(); return { applied: false, executed: false }; }
    // The `translate` success path already validated inside `offsetSurface`.
    if (result.validated) check.close();
    else {
        const errors = check.validate('+1', expectClosed ? { expectClosed: true } : undefined);
        if (errors.length > 0) {
            restoreStart(mesh, input.startState);
            const why = invalidResultRefusal(mesh, input.faceId, errors);
            refuse(env, why.code, why.message, `(${errors[0]})`);
            return { applied: false, executed: true, top: result.top };
        }
    }
    // The face that stands for the operand keeps its id and its color: the
    // floor of a pocket and the cap of a boss are the pushed face, moved,
    // as a whole face pushed is.
    if (result.top && face.color !== undefined && result.top.color === undefined) result.top.color = face.color;
    if (result.top && result.top.id !== input.faceId && !mesh.faces.has(input.faceId)) {
        giveFaceIds(mesh, new Map([[result.top, input.faceId]]), faceIdsNamedInMesh(mesh));
    }
    return { applied: true, executed: true, top: result.top };
}

/**
 * What {@link faceOffsetStep} did: {@link FaceOffsetApplied}, and whether
 * its undo step landed (`committed`; the W13 gate may refuse it).
 * @internal
 */
export interface FaceOffsetStepResult extends FaceOffsetApplied {
    committed: boolean;
}

/**
 * Push one face as ONE undo step: {@link applyFaceOffset}, then an
 * `ExtrudeStateChangeCommand` named `Offset` from `startState` to the
 * result, carrying `metadata` (ADR-021), run from `startState` so the W13
 * gate judges it. A single curved face the planner
 * cannot push is refused before the gesture starts
 * ({@link faceOffsetRefusal}).
 *
 * `faceId` or `startState` missing is the tool's gesture with no operand:
 * the mesh as it is is committed, as the tool always has.
 * @internal
 */
export function faceOffsetStep(
    mesh: HalfEdgeMesh,
    input: Omit<FaceOffsetInput, 'faceId' | 'startState'> & {
        faceId: string | null;
        startState: unknown;
        metadata: OffsetGestureMetadata;
    },
    env: OffsetStepEnv,
): FaceOffsetStepResult {
    // A face of an open sheet refused where a solid's would build is tried on the sheet capped (`OffsetCappedSheet`).
    return withCappedSheet(mesh, input, env, faceOffsetStepOnce);
}

/** {@link faceOffsetStep} on the mesh as it is. */
function faceOffsetStepOnce(
    mesh: HalfEdgeMesh,
    input: Omit<FaceOffsetInput, 'faceId' | 'startState'> & {
        faceId: string | null;
        startState: unknown;
        metadata: OffsetGestureMetadata;
    },
    env: OffsetStepEnv,
): FaceOffsetStepResult {
    // The face's box at the start state: what the push swept (`PushJoinsSolids`).
    if (input.faceId && input.startState) restoreStart(mesh, input.startState);
    const before = input.faceId && input.startState ? pushStartBox(mesh, input.faceId) : undefined;
    // Decision: a lone twisted face's slab is its copy moved one way.
    const pushed = input.faceId ? mesh.faces.get(input.faceId) : undefined;
    // A face of a sheet has no inside: pushed either way, it grows a solid.
    const onSolid = !!pushed && closedShell(mesh, pushed);
    const lean = pushed && input.startState ? loneSheetLean(mesh, pushed) : null;
    // A rod's wall pushed in to its axis removes what it sweeps; past the axis, too far (decisions 2026-12-23, 2026-12-24).
    const rod = pushed && input.startState ? rodPushedToAxis(mesh, pushed, input.distance, input.shear) : null;
    if (rod) {
        const removed = rod.atAxis ? removeToAxis(mesh, pushed!, rod) : 'past';
        if (removed === 'removed') {
            env.stampSince?.(input.startState);
            const cut = snapshotForRestore(mesh);
            restoreStart(mesh, input.startState);
            const committed = env.execute(new ExtrudeStateChangeCommand(mesh, input.startState, cut, input.metadata));
            return { applied: true, executed: true, top: null, committed };
        }
        if (removed === 'loading') refuse(env, 'loading', sentences(say('loading#rail-sweep')), /* internal */ '(the Boolean has not loaded)');
        else refuseSaid(env, 'too-far', offsetSaid('offset/past-axis', { limit: rod.radius }, env.formatDistance), [-rod.radius]);
        return { applied: false, executed: false, committed: false };
    }
    // Pushed exactly onto the part's back: the part is deleted (decision 2026-12-21).
    // The model's closed shells, read at most once for both checks below (the mesh does not change between them).
    let shells: Set<string>[] | undefined;
    const solids = (): readonly ReadonlySet<string>[] => (shells ??= findSolidShells(mesh).solids);
    const emptied = pushed && input.startState ? partEmptiedByPush(mesh, pushed, input.distance, input.shear, solids) : null;
    if (emptied) {
        mesh.deleteEntities(emptied);
        env.stampSince?.(input.startState);
        const gone = snapshotForRestore(mesh);
        restoreStart(mesh, input.startState);
        const committed = env.execute(new ExtrudeStateChangeCommand(mesh, input.startState, gone, input.metadata));
        return { applied: true, executed: true, top: null, committed };
    }
    // Pushed past the far end of the whole part behind the face (a lone plate): too far; the refusal says where the far
    // end is, and a host stops the push there (decision 2026-12-21). Past any other back the push keeps going (2026-12-24).
    // A `−1` void is left to the plan, which refuses a push through its far wall in its own words (ADR-014 Q2).
    const past = pushed && input.startState && input.operandSign() !== '-1' ? pushedPastBack(mesh, pushed, input.distance, input.shear, solids) : null;
    if (past) {
        const said = offsetSaid('offset/too-far', { what: past.what }, env.formatDistance);
        refuse(env, 'too-far', said.message, /* internal */ `(pushed ${-input.distance}, past the back: ${past.what} at ${past.back})`, past.stops.map((d) => -d));
        return { applied: false, executed: false, committed: false };
    }
    const applied: FaceOffsetApplied = input.faceId && input.startState
        ? applyFaceOffset(mesh, { ...input, faceId: input.faceId }, env) : { applied: true, executed: false };
    if (!applied.applied) return { ...applied, committed: false };
    const carver = () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading');
    // Walls run through the solid's own side: the solid joined with (or cut by) the slab instead (#860).
    const through = applied.executed && input.faceId && before
        ? pushThroughItself(mesh, { ...input, faceId: input.faceId }, applied.top?.id ?? input.faceId, before, carver, applyFaceOffset)
        : { kind: 'clear' as const };
    if (through.kind === 'refused') {
        refuse(env, through.code, through.message, through.detail);
        return { ...applied, applied: false, committed: false };
    }
    if (through.kind === 'rebuilt') applied.top = through.top;
    // A push that runs into another solid joins it (decision 2026-11-25); not while the Boolean loads. A push straight
    // into a solid only shrinks it, so it runs into nothing: a solid that already touched it stays apart (decision
    // 2026-12-19). A sheet's face grows a solid whichever way it goes.
    const grows = input.distance > 0 || input.shear.lengthSq() > 0 || !onSolid;
    if (through.kind === 'loading' || (applied.executed && grows && input.faceId && joinSolidsThePushMet(mesh, applied.top?.id ?? input.faceId, carver, before).refused)) {
        restoreStart(mesh, input.startState);
        refuse(env, 'loading', sentences(say('loading#rail-sweep')), /* internal */ '(the Boolean has not loaded)');
        return { ...applied, applied: false, committed: false };
    }
    env.stampSince?.(input.startState);
    const after = snapshotForRestore(mesh);
    if (applied.executed) restoreStart(mesh, input.startState);
    const committed = env.execute(new ExtrudeStateChangeCommand(mesh, input.startState, after, input.metadata));
    const d = Math.abs(input.distance);
    if (committed && applied.executed && lean) stateThicknessLoss(env, input.distance, { thinnest: d * lean.min, thickest: d * lean.max });
    return { ...applied, top: applied.top && (mesh.faces.get(applied.top.id) ?? applied.top), committed };
}

/**
 * ADR-028 R4 slice 6 — why a single face cannot be pushed or pulled at all
 * (a swept-curve piece, a trimmed patch, a cone's tip), or `null`: said
 * before the gesture starts, as `curved-pull-unsupported`.
 * @internal
 */
export function faceOffsetRefusal(mesh: HalfEdgeMesh, face: Face): string | null {
    return curvedPushRefusal(mesh, face);
}

// ─── Frame inset ──────────────────────────────────────────────────────────

/**
 * Why a face cannot be frame-inset at all, or `null`: `offsetFace` insets
 * straight-edged polygons only.
 * @internal
 */
export function frameInsetRefusal(mesh: HalfEdgeMesh, face: Face): string | null {
    const curved = mesh.getFaceHalfEdges(face, 'outer').some((he) => he.curve && he.curve.type !== 'line');
    if (curved || mesh.getFaceVertices(face).length < 3) {
        return 'Frame inset needs a face with straight edges. Select the face itself to offset it along its normal.';
    }
    return null;
}

/**
 * What {@link frameInsetStep} did: `applied` — the inset was made and
 * checked; `committed` — its undo step landed; `face` — the face inside
 * the frame (the one a push would take next).
 * @internal
 */
export interface FrameInsetStepResult {
    applied: boolean;
    committed: boolean;
    face?: Face;
}

/**
 * Frame-inset the outer loop of `faceId` by `distance` (positive inward)
 * from `startState`, as ONE `StateChangeCommand` — or refuse visibly and
 * run nothing. Refusals (the mesh left at `startState`):
 * `unknown-face` (the face is gone, or `offsetFace`
 * declined), `zero-distance`, `too-far`
 * (judged by the kernel's own `frameInsetIsInvalid`, naming the
 * `maxSafeFrameInset` that works), `cannot-build` (the
 * `validateMesh` postcondition, `expectClosed` when the operand was a
 * closed solid).
 * @internal
 */
export function frameInsetStep(
    mesh: HalfEdgeMesh,
    input: { faceId: string | null; distance: number; startState: unknown },
    env: OffsetStepEnv,
): FrameInsetStepResult {
    const { distance, startState } = input;
    restoreStart(mesh, startState);
    const face = input.faceId ? mesh.faces.get(input.faceId) : undefined;
    if (!face) {
        refuse(env, 'unknown-face', sentences(say('unknown-face#inset-gone')));
        return { applied: false, committed: false };
    }
    const verts = mesh.getFaceVertices(face);
    const positions = verts.map((v) => v.position);
    const normal = mesh.computePathNormal(verts);
    const fmt = env.formatDistance;

    if (Math.abs(distance) <= offsetMinDistance() || !Number.isFinite(distance)) {
        refuse(env, 'zero-distance', sentences(say('zero-distance#frame-inset')), `(distance ${distance})`);
        return { applied: false, committed: false };
    }
    if (distance < 0 && outsetLeavesSurface(mesh, face, normal)) {
        refuse(env, 'outset-off-face', sentences(say('outset-off-face')), `(distance ${distance})`);
        return { applied: false, committed: false };
    }
    // An inset keeps the face's holes inside its inner face, clear of the frame.
    const holes = distance > 0 ? faceHoleOutlines(mesh, face) : [];
    const inset = verts.length >= 3 ? computeFrameInsetPositions(positions, normal, distance) : [];
    // At exactly the distance where the inner outline closes, the frame alone.
    const closing = verts.length >= 3 && holes.length === 0 ? frameInsetClosingDistance(positions, normal, distance) : null;
    if (closing === null && verts.length >= 3 && frameInsetIsInvalid(positions, inset, normal, holes)) {
        // The bisection stops where a closing side is a hair long
        // (`frameInsetIsInvalid`); the closing distance itself builds.
        const close = holes.length === 0 ? frameInsetCloseAt(positions, normal, distance) : { at: Infinity, rate: 0 };
        const bisected = maxSafeFrameInset(positions, normal, distance, holes);
        const hair = 2 * APPROXIMATION_REL * scaleFor(positions) / close.rate;
        const safe = Number.isFinite(close.at) && close.at - bisected <= hair ? close.at : bisected;
        const verb = distance > 0 ? 'inset' : 'outset';
        const crosses = frameInsetIsInvalid(positions, inset, normal) ? 'crosses' : 'opening';
        const message = safe > offsetMinDistance()
            ? sentences(say('too-far#frame', { case: `${verb}-${crosses}`, distance: Math.abs(distance), safe }), { formatDistance: fmt })
            : sentences(say('too-far#frame-none', { verb }));
        refuse(env, 'too-far', message, `(requested ${distance}, safe ${safe})`);
        return { applied: false, committed: false };
    }
    if (distance < 0 && verts.length >= 3
        && !outsetFrameSide(mesh, verts, mesh.getFaceEdges(face), computeFrameInsetPositions(positions, normal, distance), normal)) {
        refuse(env, 'outset-off-face', sentences(say('outset-off-face#blocked')), `(distance ${distance})`);
        return { applied: false, committed: false };
    }

    const expectClosed = isMeshClosed(mesh);
    const check = openEditCheck(mesh);
    if (closing !== null) {
        const inner = drawClosedFrame(mesh, face, closing);
        const errors = inner === undefined ? [] : check.validate('+1', expectClosed ? { expectClosed: true } : undefined);
        if (inner === undefined || errors.length > 0) {
            if (inner === undefined) check.close();
            restoreStart(mesh, startState);
            refuse(env, 'unknown-face', sentences(say('unknown-face#inset-failed')),
                inner === undefined ? undefined : `(${errors[0]})`);
            return { applied: false, committed: false };
        }
        return commitFrameInset(mesh, startState, env, inner?.id);
    }
    const result = mesh.offsetFace(face, distance);
    if (!result) {
        check.close();
        restoreStart(mesh, startState);
        refuse(env, 'unknown-face', sentences(say('unknown-face#inset-failed')), /* internal */ `(offsetFace returned null for distance ${distance})`);
        return { applied: false, committed: false };
    }
    const errors = check.validate('+1', expectClosed ? { expectClosed: true } : undefined);
    if (errors.length > 0) {
        restoreStart(mesh, startState);
        refuse(
            env,
            'cannot-build', sentences(say('cannot-build#frame')),
            `(${errors[0]})`,
        );
        return { applied: false, committed: false };
    }

    return commitFrameInset(mesh, startState, env, result.face.id);
}

/**
 * Commit the frame inset now in `mesh` as one `StateChangeCommand`;
 * `faceId` names the face inside the frame, if one is left.
 */
function commitFrameInset(mesh: HalfEdgeMesh, startState: unknown, env: OffsetStepEnv, faceId: string | undefined): FrameInsetStepResult {
    env.stampSince?.(startState);
    // Back to the before-state, so the W13 gate judges the inset against
    // it (its baseline is taken as the command starts), as
    // `stateChangeStep` does.
    const after = snapshotForRestore(mesh);
    restoreStart(mesh, startState);
    const committed = env.execute(new StateChangeCommand(mesh, startState, after, sentences(say('step.frame-inset'))));
    const face = faceId === undefined ? undefined : mesh.faces.get(faceId);
    return { applied: true, committed, ...(face ? { face } : {}) };
}

/** Carve out what a rod's wall sweeps on its way to the axis; a part it empties is deleted. Why not, `mesh` untouched. */
function removeToAxis(mesh: HalfEdgeMesh, face: Face, rod: RodWall): 'removed' | 'loading' | 'past' {
    const ended = closedBandToAxis(mesh, face);
    const sweep = ended === undefined ? rodSweepToAxis(mesh, face, rod) : ended?.whole;
    if (!sweep) return 'past';
    const drill = RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading';
    if (drill === 'loading') return 'loading';
    if (!drill) return 'past';
    for (const tip of ended?.less ?? []) if (drill.carveCutterExactly(sweep, tip) !== null) return 'past';
    const why = drill.carveCutterExactly(mesh, sweep);
    if (why === null) return 'removed';
    if (!why.emptied) return 'past';
    mesh.deleteEntities(new Set([...mesh.faces.keys(), ...mesh.halfEdges.keys(), ...mesh.vertices.keys()]));
    return 'removed';
}
