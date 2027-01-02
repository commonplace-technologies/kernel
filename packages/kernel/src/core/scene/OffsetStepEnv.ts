/**
 * The Offset steps' shared ground (split out of `OffsetCore.ts`): how a step says why it refused (`OffsetNoticeEnv`), what it
 * runs its command through (`OffsetStepEnv`), the start-state restore,
 * and the shortest distance an offset takes.
 */
import type { Command } from '../commands/Command';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { restoreFromSnapshot } from '../half-edge/RestoreInPlace';
import { OFFSET_MIN_DISTANCE_LINEAR } from '../math/tolerances/scene';
import { ZERO_LENGTH } from '../math/tolerances/halfEdge';
import { toleranceContext } from '../ToleranceContext';
import type { OffsetNotice, OffsetSaid } from './OffsetNotice';
export type { OffsetNotice, OffsetSaid } from './OffsetNotice';

// ─── Notices and the step environment ─────────────────────────────────────

/**
 * Put the mesh back at a gesture's start state: through the journal when
 * the tool took it with `snapshotForRestore` (a few records instead of a
 * reload of the whole mesh), else by loading it.
 * @internal
 */
export function restoreStart(mesh: HalfEdgeMesh, startState: unknown): void {
    restoreFromSnapshot(mesh, startState as Record<string, unknown>);
}

/**
 * A mesh of its own as `startState` holds it.
 * @internal
 */
export function meshAtStart(startState: unknown): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(startState);
    return mesh;
}

/**
 * Where an Offset step's refusals go, and how it writes a distance in one.
 * @internal
 */
export interface OffsetNoticeEnv {
    notify?: (notice: OffsetNotice) => void;
    /**
     * What a step that committed says about its result: a stated loss (a
     * twisted sheet's wall is thinner where it leans). Default: `notify`.
     */
    warn?: (notice: OffsetNotice) => void;
    formatDistance: (distance: number) => string;
}

/**
 * What an Offset step runs its undo step through.
 * @internal
 */
export interface OffsetStepEnv extends OffsetNoticeEnv {
    /** Run `command` as one undo step; `true` when it landed. May throw. */
    execute: (command: Command) => boolean;
    /**
     * Wrap a command's mutation (the tool stamps what a gesture placed on
     * a guide made). Default: the mutation as it is.
     */
    traced?: (mutate: () => void) => () => void;
    /**
     * Stamp what the mesh has that `startState` did not, before the end
     * state is taken (the face offset and the frame inset, which change
     * the mesh before their command).
     */
    stampSince?: (startState: unknown) => void;
}

/**
 * Refuse with a sentence; the detail goes on the notice as its `cause`,
 * for bug reports. Nothing goes to the console: a host runs a dry run on
 * every pointer move, and the refusal is already in the result (#1553).
 * @internal
 */
export function refuse(env: OffsetNoticeEnv, code: string, message: string, detail?: string, stops?: number[]): void {
    env.notify?.({ level: 'warning', code, message, ...(detail ? { cause: detail } : {}), ...(stops?.length ? { stops } : {}) });
}

/**
 * Refuse with a short sentence and the full one behind it, and for
 * `too-far` every amount the step can stop at (`stops`).
 * @internal
 */
export function refuseSaid(env: OffsetNoticeEnv, code: string, said: OffsetSaid, stops?: number[]): void {
    env.notify?.({ level: 'warning', code, message: said.message, detail: said.detail, ...(stops?.length ? { stops } : {}) });
}

/**
 * State what a committed step lost: a short sentence and the full one
 * behind it, through `warn` (else `notify`).
 * @internal
 */
export function stateLoss(env: OffsetNoticeEnv, code: string, said: OffsetSaid): void {
    (env.warn ?? env.notify)?.({ level: 'warning', code, message: said.message, detail: said.detail });
}

/**
 * Say a short sentence and the full one behind it (no console line).
 * @internal
 */
export function say(env: OffsetNoticeEnv, code: string, message: string, detail: string): void {
    env.notify?.({ level: 'warning', code, message, detail });
}

/**
 * Say a short sentence and the full one behind it, as one pair (no console line).
 * @internal
 */
export function sayPair(env: OffsetNoticeEnv, code: string, said: OffsetSaid): void {
    say(env, code, said.message, said.detail);
}

/** @internal */
export function wrapped(env: OffsetStepEnv, mutate: () => void): () => void {
    return env.traced ? env.traced(mutate) : mutate;
}

/**
 * Run `command` through `env`; a throw counts as not landed, its error kept.
 * @internal
 */
export function run(env: OffsetStepEnv, command: Command, failure: { error: unknown }): boolean {
    try {
        return env.execute(command);
    } catch (err) {
        failure.error = failure.error ?? err;
        return false;
    }
}

/**
 * The footer code of every face-set refusal (the wall's and the move's).
 * @internal
 */
export const FACE_SET_CODE = 'cannot-build';

/**
 * The footer code of every offset-curve refusal.
 * @internal
 */
export const CHAIN_CODE = 'cannot-build';

// ─── Shared helpers (the preview reads them too) ──────────────────────────

/**
 * `|unit(offset) · hostNormal|` below which the live offset counts as
 * lying IN the host face's plane — the in-plane half of the edge fork.
 * An on-face placement lands in the plane up to float noise; this admits
 * that and sends a visibly tilted vector to the fin. A sine, so it is the
 * user's angular setting, `toleranceContext.angular` (default 1e-4 rad),
 * read at each call as the coplanar tests read it (plan 041 P3, class 7
 * D4; was the constant `OFFSET_IN_PLANE_TOL` = 1e-4, the same default).
 * @internal
 */
export function ladderInPlaneTol(): number {
    return toleranceContext.angular;
}

/**
 * An offset or frame-inset distance at or under this (local units) is a
 * click without a drag: the model's weld, so it follows the model's size
 * (plan 041 P3, class 7 D1). Never under `ZERO_LENGTH`, the shortest
 * wall `extrudeFace` builds: on a model far smaller than a unit the weld
 * is smaller still, and a push under that floor threw instead of being
 * refused.
 * @internal
 */
export function offsetMinDistance(): number {
    return Math.max(toleranceContext.linearTimes(OFFSET_MIN_DISTANCE_LINEAR), ZERO_LENGTH);
}

/**
 * A ladder, wall or chain distance below this (local units) is a click
 * without a drag: {@link offsetMinDistance}.
 * @internal
 */
export const ladderMinDistance = offsetMinDistance;
