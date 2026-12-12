/**
 * A face set's Offset (ADR-101), split out of `OffsetCore.ts`: moved in place (`Offset faces`) or given a wall (`Offset wall`).
 */
import { SnapshotCommand } from '../commands/MeshCommands';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { moveRefusal, wallRefusal } from '../half-edge/OffsetRefusalText';
import { offsetWall, planOffsetWall, type OffsetWallPlan } from '../half-edge/OffsetWall';
import { PlaneResolveRejection, offsetFaceSet, planPlaneMove, planeMoveLimitAt, type PlaneMoveLimit, type PlaneMovePlan } from '../half-edge/PlaneResolve';
import { type OffsetNoticeEnv, type OffsetSaid, type OffsetStepEnv, ladderMinDistance, refuse, refuseSaid, stateLoss, FACE_SET_CODE, wrapped, run } from './OffsetStepEnv';
import { joinSolidsThePushMet, pushStartBox } from '../half-edge/PushJoinsSolids';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';

// ─── A face set: moved in place, or a wall (ADR-101) ──────────────────────

/**
 * The two readings of a face set's Offset.
 * @internal
 */
export type FaceSetMode = 'wall' | 'move';

/**
 * Both readings of a face set, planned: the wall (`OffsetWallPlan`) and the
 * move in place (`PlaneMovePlan`), each `null` with the reason it cannot be
 * had in `unavailable`.
 * @internal
 */
export interface FaceSetPlans {
    wall: OffsetWallPlan | null;
    move: PlaneMovePlan | null;
    unavailable: { wall?: OffsetSaid; move?: OffsetSaid };
}

/**
 * Plan both readings of the Offset of `faces` (the tool plans them when
 * the gesture starts, so `Tab` flips between them without a pause).
 * @internal
 */
export function planFaceSetOffset(
    mesh: HalfEdgeMesh,
    faces: readonly Face[],
    format: (distance: number) => string,
): FaceSetPlans {
    const unavailable: FaceSetPlans['unavailable'] = {};
    let wall: OffsetWallPlan | null = null;
    let move: PlaneMovePlan | null = null;
    try {
        wall = planOffsetWall(mesh, faces);
    } catch (err) {
        unavailable.wall = wallRefusal(err, format);
    }
    try {
        move = planPlaneMove(mesh, new Map(faces.map((f) => [f.id, 1])));
    } catch (err) {
        unavailable.move = moveRefusal(err, format);
    }
    return { wall, move, unavailable };
}

/**
 * The feasible range of one reading of a face set.
 * @internal
 */
export function faceSetRange(
    plans: Pick<FaceSetPlans, 'wall' | 'move'>,
    mode: FaceSetMode,
): { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null } {
    const plan = mode === 'move' ? plans.move : plans.wall;
    return { min: plan?.min ?? null, max: plan?.max ?? null };
}

/**
 * Commit a face set's Offset — ONE `SnapshotCommand`, `Offset faces` (the
 * faces move in place along their normals, the faces beside them holding
 * their planes: `offsetFaceSet`) or `Offset wall` (their parallel copy at
 * `distance`, mitered and joined to them: `offsetWall`) — or refuse
 * visibly and run nothing. A distance outside `range` (the planned
 * feasible range) is refused before any command runs, naming the limit.
 * @internal
 */
export function faceSetOffsetStep(
    mesh: HalfEdgeMesh,
    input: {
        faces: readonly Face[];
        distance: number;
        mode: FaceSetMode;
        range: { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null };
    },
    env: OffsetStepEnv,
): { committed: boolean } {
    const { faces, distance } = input;
    const moving = input.mode === 'move';
    if (!(Math.abs(distance) >= ladderMinDistance())) {
        refuseSaid(env, FACE_SET_CODE, moving
            ? {
                message: 'The move needs a distance.',
                detail: 'Offset: the distance is zero.',
            }
            : {
                message: 'The wall needs a thickness.',
                detail: 'Offset: the wall needs a thickness other than zero.',
            });
        return { committed: false };
    }
    // A thickness outside the planned range is an expected refusal: answer
    // it without running a command (a command that throws is reported as
    // an error — a toast).
    const sayWhy = moving ? moveRefusal : wallRefusal;
    const limit = planeMoveLimitAt(input.range, distance);
    if (limit) {
        refuseSaid(env, FACE_SET_CODE, sayWhy(new PlaneResolveRejection(limit.reason, 'out of range.'), env.formatDistance, limit.t));
        return { committed: false };
    }
    const failure: { error: unknown } = { error: null };
    let thickness: { thinnest: number; thickest: number; refit?: boolean } | undefined;
    let endGap: number | undefined;
    let joinLoading = false;
    const command = new SnapshotCommand(mesh, wrapped(env, () => {
        try {
            if (moving) {
                const starts = faces.map((f) => [f.id, pushStartBox(mesh, f.id)] as const);
                offsetFaceSet(mesh, faces, distance);
                joinLoading = joinSolidsTheMoveMet(mesh, starts);
            } else ({ thickness, endGap } = offsetWall(mesh, faces, distance));
        } catch (err) {
            failure.error = err;
            throw err;
        }
        if (joinLoading) throw new Error('Offset: the Boolean that joins the solids the move met has not loaded.');
    }), moving ? 'Offset faces' : 'Offset wall');
    if (!run(env, command, failure)) {
        if (joinLoading) refuse(env, 'offset.join-loading', 'That move is still loading. Try the offset again in a moment.', '(the Boolean has not loaded)');
        else if (failure.error !== null) refuseSaid(env, FACE_SET_CODE, sayWhy(failure.error, env.formatDistance, null));
        return { committed: false };
    }
    if (thickness) stateThicknessLoss(env, distance, thickness);
    if (endGap) stateLoss(env, END_REFIT, {
        message: `The wall's end strays up to ${env.formatDistance(endGap)} from the twisted face it meets.`,
        detail: `Offset: where the wall ends against a twisted face, its end is a twisted face fitted through four corners on that face, so between them it is up to ${env.formatDistance(endGap)} off it. Every face is exact.`,
    });
    return { committed: true };
}

/**
 * Faces moved in place that drive their solid into another solid of the
 * same Context join it, as a push does (decision 2026-11-25,
 * `PushJoinsSolids`): each moved face still there, with its box before
 * the move, unions the closed shells it swept into. Before, the two
 * shells were left overlapping in one mesh (fuzz hunt ed0be730ed: a
 * box's top moved up through a box above it; the mesh then bounded the
 * overlap twice, and a later Subtract read it as lost volume). Returns
 * whether the join waits on the Boolean's chunk (the move is refused).
 */
function joinSolidsTheMoveMet(mesh: HalfEdgeMesh, starts: readonly (readonly [string, ReturnType<typeof pushStartBox>])[]): boolean {
    const carver = () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading');
    for (const [id, box] of starts) {
        if (box && mesh.faces.has(id) && joinSolidsThePushMet(mesh, id, carver, box).refused) return true;
    }
    return false;
}

/**
 * The warning a twisted sheet's wall or slab states (decision 2026-11-19).
 * @internal
 */
export const THICKNESS_VARIES = 'offset.thickness-varies';

/**
 * The warning a wall states when it ends against an unselected twisted face.
 * @internal
 */
export const END_REFIT = 'offset.end-refit';

/**
 * Decision 2026-11-19: a twisted sheet's wall (or a lone twisted face's
 * slab) is its copy moved one way, `distance` along the move, so it is
 * thinner where the sheet leans: say how thin, measured square to it.
 * @internal
 */
export function stateThicknessLoss(env: OffsetNoticeEnv, distance: number, thickness: { thinnest: number; thickest: number; refit?: boolean }): void {
    if (!(thickness.thinnest < thickness.thickest)) return;
    const f = env.formatDistance;
    // ADR-113 D4: a twisted face of a solid, its copy re-fitted through its corners.
    if (thickness.refit) {
        stateLoss(env, THICKNESS_VARIES, {
            message: `The wall is ${f(thickness.thinnest)} to ${f(thickness.thickest)} thick across the twisted faces.`,
            detail: `Offset: the far side of a twisted face is re-fitted as a twisted face through its corners, each ${f(Math.abs(distance))} from the face, so between them the wall is ${f(thickness.thinnest)} to ${f(thickness.thickest)} thick measured square to the face. Every face is exact.`,
        });
        return;
    }
    stateLoss(env, THICKNESS_VARIES, {
        message: `The wall is ${f(thickness.thinnest)} to ${f(thickness.thickest)} thick where the sheet twists.`,
        detail: `Offset: a twisted sheet is thickened by moving its copy ${f(Math.abs(distance))} one way, so measured square to the sheet the wall is ${f(thickness.thickest)} at most and ${f(thickness.thinnest)} where the sheet leans most. Every face is exact.`,
    });
}
