/**
 * A face set's Offset (ADR-101), split out of `OffsetCore.ts`: moved in place (`Offset faces`) or given a wall (`Offset wall`).
 */
import { SnapshotCommand } from '../commands/MeshCommands';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { moveRefusal, wallRefusal } from '../half-edge/OffsetRefusalText';
import { OUT_OF_RANGE, offsetSaid } from '../half-edge/OffsetSaid';
import { offsetWall, planOffsetWall, type OffsetWallPlan } from '../half-edge/OffsetWall';
import { moveRevolvedInPlace, planRevolvedHollow, type RevolvedHollowPlan } from '../half-edge/RevolvedHollow';
import { PlaneResolveRejection, offsetFaceSet, planPlaneMove, planeMoveLimitAt, type PlaneMoveLimit, type PlaneMovePlan } from '../half-edge/PlaneResolve';
import { type OffsetNoticeEnv, type OffsetSaid, type OffsetStepEnv, ladderMinDistance, refuse, refuseSaid, stateLoss, FACE_SET_CODE, wrapped, run } from './OffsetStepEnv';
import { facesThePushSwept, joinSolidsThePushMet, pushStartBox } from '../half-edge/PushJoinsSolids';
import { Box3 } from '../math/linear';
import { facesMeetImplOrNull } from '../half-edge/FacesMeetCore';
import { invalidResultRefusal } from '../half-edge/OffsetSelfCrossing';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';
import { say, sentences } from '../messages/say';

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
    /** A whole solid of revolution the plane solve cannot move (a dome on
     * its base): moved in place as its offset copy instead. */
    revolved?: RevolvedHollowPlan;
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
    let revolved: RevolvedHollowPlan | undefined;
    try {
        move = planPlaneMove(mesh, new Map(faces.map((f) => [f.id, 1])));
    } catch (err) {
        revolved = revolvedMove(mesh, faces, err);
        if (!revolved) unavailable.move = moveRefusal(err, format);
    }
    return { wall, move, unavailable, ...(revolved ? { revolved } : {}) };
}

/**
 * The feasible range of one reading of a face set.
 * @internal
 */
export function faceSetRange(
    plans: Pick<FaceSetPlans, 'wall' | 'move' | 'revolved'>,
    mode: FaceSetMode,
): { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null } {
    const plan = mode === 'move' ? plans.move ?? plans.revolved : plans.wall;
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
        /** Every crossing the move leaves was there before it: the result is not refused for them. */
        crossedBefore?: boolean;
        /** The caller goes on as a push where the move runs through its own solid: answered `throughItself`, nothing said. */
        elsePush?: boolean;
    },
    env: OffsetStepEnv,
): { committed: boolean; faceIds?: string[]; throughItself?: boolean } {
    const { faces, distance } = input;
    const moving = input.mode === 'move';
    if (!(Math.abs(distance) >= ladderMinDistance())) {
        refuseSaid(env, FACE_SET_CODE, offsetSaid('offset.no-distance', { mode: input.mode }, env.formatDistance));
        return { committed: false };
    }
    // A thickness outside the planned range is an expected refusal: answer
    // it without running a command (a command that throws is reported as
    // an error — a toast).
    const sayWhy = moving ? moveRefusal : wallRefusal;
    const limit = planeMoveLimitAt(input.range, distance);
    if (limit) {
        refuseSaid(env, FACE_SET_CODE, sayWhy(new PlaneResolveRejection(limit.reason, OUT_OF_RANGE), env.formatDistance, limit.t));
        return { committed: false };
    }
    const failure: { error: unknown } = { error: null };
    let thickness: { thinnest: number; thickest: number; refit?: boolean } | undefined;
    let endGap: number | undefined;
    let joinLoading = false;
    let crossed: { moved: HalfEdgeMesh; near: Set<string>; message: string } | null = null;
    const starts = moving ? faces.map((f) => [f.id, pushStartBox(mesh, f.id)] as const) : [];
    let replaced: string[] | undefined;
    const command = new SnapshotCommand(mesh, wrapped(env, () => {
        try {
            if (moving) {
                try {
                    offsetFaceSet(mesh, faces, distance);
                } catch (err) {
                    const revolved = revolvedMove(mesh, faces, err);
                    if (!revolved) throw err;
                    replaced = moveRevolvedInPlace(mesh, revolved, faces, distance).map((f) => f.id);
                }
                joinLoading = joinSolidsTheMoveMet(mesh, starts);
                if (!joinLoading && !input.crossedBefore) crossed = solidThroughItself(mesh, starts, replaced);
            } else {
                const ids = faces.map((f) => f.id);
                ({ thickness, endGap } = offsetWall(mesh, faces, distance));
                joinLoading = joinSolidsTheWallMet(mesh, ids);
            }
        } catch (err) {
            failure.error = err;
            throw err;
        }
        if (joinLoading) throw new Error('Offset: the Boolean that joins the solids the move met has not loaded.');
        if (crossed) throw new Error(crossed.message);
    }), moving ? sentences(say('step.offset-faces')) : sentences(say('step.offset-wall')));
    if (!run(env, command, failure)) {
        // Cast: assigned inside the command, which the compiler does not follow.
        const through = crossed as { moved: HalfEdgeMesh; near: Set<string>; message: string } | null;
        if (through) {
            if (!facesMeetImplOrNull()?.crossesAnew(through.moved, () => mesh, through.near)) return faceSetOffsetStep(mesh, { ...input, crossedBefore: true }, env);
            if (input.elsePush) return { committed: false, throughItself: true };
            const why = invalidResultRefusal(mesh, faces[0].id, [through.message]);
            refuse(env, why.code, why.message, /* internal */ `(${through.message})`);
            return { committed: false };
        }
        if (joinLoading) refuse(env, 'loading', sentences(say('loading#join')), /* internal */ '(the Boolean has not loaded)');
        else if (failure.error !== null) refuseSaid(env, FACE_SET_CODE, sayWhy(failure.error, env.formatDistance, null));
        return { committed: false };
    }
    if (thickness) stateThicknessLoss(env, distance, thickness);
    if (endGap) stateLoss(env, END_REFIT, offsetSaid('offset.end-refit', { gap: endGap }, env.formatDistance));
    // A solid of revolution moved as its copy: the copy's faces are the moved ones.
    return replaced ? { committed: true, faceIds: replaced } : { committed: true };
}

/**
 * The plan of a whole solid of revolution the plane solve refused to move
 * (`curved-neighbor`: a corner that moves nonlinearly; `unsupported-face`:
 * a Bézier or ellipse turned about the axis), or `undefined`.
 */
function revolvedMove(mesh: HalfEdgeMesh, faces: readonly Face[], err: unknown): RevolvedHollowPlan | undefined {
    // `unsupported-face`: a solid turned from a Bézier or an ellipse, moved as its fitted copy.
    if (!(err instanceof PlaneResolveRejection) || (err.reason !== 'curved-neighbor' && err.reason !== 'unsupported-face')) return undefined;
    return planRevolvedHollow(mesh, faces) ?? undefined;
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
 * Whether the solid of the faces moved from `starts` runs through itself
 * near what they swept (rule 45: faces of one solid that share no edge and
 * pass through each other; fuzz hunt f8641274a4, an end of a C-shaped part
 * moved into its other end): a copy of it as moved, the faces read and the
 * first message. `replaced`: the faces a solid of revolution's copy has in
 * their place, each read from where all of them started. `null` on an open
 * sheet, or before the rule's reading has loaded.
 */
function solidThroughItself(
    mesh: HalfEdgeMesh, starts: readonly (readonly [string, ReturnType<typeof pushStartBox>])[], replaced: readonly string[] | undefined,
): { moved: HalfEdgeMesh; near: Set<string>; message: string } | null {
    const meet = facesMeetImplOrNull();
    if (!meet) return null;
    const all = new Box3();
    for (const [, box] of starts) if (box) all.union(box);
    const near = new Set<string>();
    for (const [id, box] of replaced ? replaced.map((id) => [id, all] as const) : starts) {
        for (const f of (box && mesh.faces.has(id) && facesThePushSwept(mesh, id, box)) || []) near.add(f);
    }
    const message = near.size > 0 ? meet.checkFacesMeet(mesh, { faces: near })[0] : undefined;
    if (!message) return null;
    const moved = new HalfEdgeMesh();
    moved.fromJSON(mesh.toJSON());
    return { moved, near, message };
}

/**
 * A wall that runs into another solid of the same Context joins it, as a
 * push does (decision 2026-11-25, `PushJoinsSolids`). Before, the wall's
 * slab and the solid it ran into were left as two shells overlapping in
 * one mesh (fuzz hunt 2af00a2824: a box's top given a wall up through the
 * box just above it); the mesh then bounded the overlap twice, and a later
 * Unite with it seemed to lose volume. Returns whether the join waits on
 * the Boolean's chunk (the wall is refused).
 */
function joinSolidsTheWallMet(mesh: HalfEdgeMesh, ids: readonly string[]): boolean {
    const carver = () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading');
    // The wall's whole shell is new (its other faces opened, or a sheet
    // made a slab), so all of it is what the wall swept: no start box.
    for (const id of ids) {
        if (mesh.faces.has(id) && joinSolidsThePushMet(mesh, id, carver).refused) return true;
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
const END_REFIT = 'offset.end-refit';

/**
 * Decision 2026-11-19: a twisted sheet's wall (or a lone twisted face's
 * slab) is its copy moved one way, `distance` along the move, so it is
 * thinner where the sheet leans: say how thin, measured square to it.
 * @internal
 */
export function stateThicknessLoss(env: OffsetNoticeEnv, distance: number, thickness: { thinnest: number; thickest: number; refit?: boolean }): void {
    if (!(thickness.thinnest < thickness.thickest)) return;
    // ADR-113 D4: a twisted face of a solid, its copy re-fitted through its corners.
    const why = thickness.refit ? 'refit' : 'sheet';
    stateLoss(env, THICKNESS_VARIES, offsetSaid('offset.thickness-varies', {
        why, distance: Math.abs(distance), thinnest: thickness.thinnest, thickest: thickness.thickest,
    }, env.formatDistance));
}
