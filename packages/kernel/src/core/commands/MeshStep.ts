/**
 * The kernel's own part of running one edit step (plan 132): what is
 * captured before a command runs, the passes that follow it, and the
 * postcondition gate. The app's command manager calls the three around
 * its own concerns (the edit guard, creation tags, the gesture log);
 * `MeshHistory` calls them back to back. One copy, so a headless
 * host and the app commit a step the same way.
 * @internal
 */
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { capturePatchFills, reconcilePatchFills } from '../half-edge/PatchFillRecord';
import type { Command } from './Command';
import { commandPasses } from './CommandPassLane';
import { SnapshotCommand, syncCurvedEdgeIndex } from './MeshCommands';
import {
    checkMeshPostconditionAfterExecute,
    ensureMeshPostconditionBaseline,
    type MeshPostconditionRefusal,
} from './MeshPostconditionGate';
import type { EditLaneOps } from '../half-edge/EditLane';
import type { SharedLinePair } from '../half-edge/SharedLines';
import { editLane } from '../half-edge/EditLane';
import type { CarrierTable } from '../half-edge/CarrierTable';
import { closeStepLineage, currentFaceLineage, openStepLineage, type StepLineage } from '../half-edge/FaceLineage';

/**
 * What {@link beginMeshStep} read before the command ran.
 * @internal
 */
export type MeshStepCaptures = readonly [
    mesh: HalfEdgeMesh,
    revolutions: ReturnType<EditLaneOps['captureRevolutions']>,
    resamples: ReturnType<EditLaneOps['captureLoftResamples']>,
    rails: ReturnType<EditLaneOps['captureLoftRails']>,
    sweeps: ReturnType<EditLaneOps['captureSweeps']>,
    patchFills: ReturnType<typeof capturePatchFills>,
    sharedLines: readonly SharedLinePair[],
    carriers: CarrierTable,
    lineage: StepLineage,
] | undefined;

/**
 * Before `command.execute()`: the gate's baseline and each derived
 * record's state.
 * @internal
 */
export function beginMeshStep(command: Command): MeshStepCaptures {
    // ADR-080 W13 — establish the production-postcondition
    // baseline BEFORE the mutation, so the first checked gesture
    // on a mesh (including one loaded already invalid) is judged
    // against its true pre-gesture violation set. One-time cost
    // per mesh; afterwards each accepted command's post-state
    // carries the baseline forward.
    ensureMeshPostconditionBaseline(command.validationTarget);
    // The delta baseline for the curve reconciler: which
    // arcs were ALREADY inconsistent before this command ran.
    commandPasses().captureCurveBaseline(command.validationTarget);
    const mesh = command.validationTarget;
    if (!(mesh instanceof HalfEdgeMesh)) return undefined;
    // A line two sheets share is edited as its two copies, and settled
    // after (`SharedLines.ts`): for a snapshot command, whose before-state
    // is taken first (undo restores the shared line) and whose after-state
    // is taken again once settled (redo restores it settled).
    const sharedLines = command instanceof SnapshotCommand
        ? commandPasses().splitSharedLines(mesh, () => command.captureBeforeState())
        : [];
    editLane().watchCarriers(mesh);
    const captured = [mesh, editLane().captureRevolutions(mesh), editLane().captureLoftResamples(mesh), editLane().captureLoftRails(mesh), editLane().captureSweeps(mesh), capturePatchFills(mesh), sharedLines, mesh.records.carriers] as const;
    // What the step cuts, merges and builds, for the carriers (last: nothing may throw after it opens).
    return [...captured, openStepLineage()];
}

/**
 * After `command.execute()` and before the gate: orient a closed shell,
 * let derived geometry follow the edit, and re-index curved edges.
 * @internal
 */
export function finishMeshStep(command: Command, captures: MeshStepCaptures): void {
    if (command.refreshAfterState) {
        // The passes are on the edit lane (the host's first-paint rule).
        const { normalizeShellOrientation, reconcileCurvesOf, reconcileDerivedCurves } = commandPasses();
        const fix = normalizeShellOrientation(command.validationTarget);
        // ADR-091 — an edit that moved a vertex out
        // from under an analytic curve must reconcile that curve:
        // re-fit it where an arc still exists, demote it where one
        // does not. Runs before the W13 gate for the same reason
        // the orientation pass does — the gate should judge the
        // reconciled mesh, not the transient inconsistent one.
        // ADR-091 band 4 — a Revolve follows its edited profile,
        // and a Loft's resampled points their corners, first:
        // both may move vertices, so before the curve pass.
        let followed = 0;
        if (captures) {
            const [mesh, revolutions, resamples, rails, sweeps] = captures;
            followed = editLane().reconcileRevolutions(mesh, revolutions, { refitCurves: reconcileCurvesOf }).filter((r) => r.outcome !== 'kept').length
                + editLane().reconcileLoftResamples(mesh, resamples).length
                // ADR-027 L4 — a Loft along rails, after its resampled points.
                + editLane().reconcileLoftRails(mesh, rails, reconcileCurvesOf).length
                + editLane().reconcileSweeps(mesh, sweeps, reconcileCurvesOf).filter((r) => r.outcome !== 'kept').length;
        }
        const curves = reconcileDerivedCurves(command.validationTarget);
        // ADR-117 D4 — a patch fill follows its frame, after the
        // curve pass: it reads the sides as re-fitted.
        if (captures) followed += reconcilePatchFills(captures[0], captures[5]).length;
        // The copies of each shared line welded again where they still
        // are two wires (a loop closed on one keeps them apart).
        if (captures && captures[6].length > 0) followed += commandPasses().settleSharedLines(captures[0], captures[6]);
        // The carriers follow the faces the step cut, merged and built
        // (`CarrierSync.ts`), last: they read the faces as they now stand.
        const carriers = captures ? editLane().syncCarriers(captures[0], captures[7], closeStepLineage(captures[8])) : false;
        if (fix || curves.length > 0 || followed > 0) command.refreshAfterState();
        // The carriers alone: the after-state keeps its entities (so its diff stays local).
        else if (carriers && !command.refreshRecords?.()) command.refreshAfterState();
    } else if (captures) {
        // A command whose after-state was built before it ran: what the
        // work noted is in the log around the step (a verb's), if any.
        closeStepLineage(captures[8]);
        if (command.rerecordAfterState && editLane().syncCarriers(captures[0], captures[7], currentFaceLineage()) && !command.refreshRecords?.()) command.rerecordAfterState();
    }

    // A curve whose shape changed with its vertices where they
    // were (re-fitted or demoted just above, assigned or edited
    // by the command itself) is still in the spatial index where
    // it used to run: snaps and picks read that index. Not part
    // of the saved state, so nothing to re-record.
    syncCurvedEdgeIndex(command.validationTarget);
}

/**
 * The postcondition gate on an executed command: the refusal, or `null`
 * when the command stands. A refusal that carries `confirmFresh` has
 * already undone the command; any other leaves the undo to the caller.
 * @internal
 */
export function gateMeshStep(command: Command, captures?: MeshStepCaptures): MeshPostconditionRefusal | null {
    let refusal = checkMeshPostconditionAfterExecute(command);
    if (refusal?.confirmFresh) {
        // A scoped check (a large mesh) cannot see the before-state:
        // roll back, ask there whether what it found is new, and
        // put the command back when it was all there before, through
        // the same passes as the first time (a
        // command that computes its result again would otherwise stand
        // un-oriented and un-reconciled).
        command.undo();
        if (!refusal.confirmFresh()) {
            command.execute();
            finishMeshStep(command, captures);
            refusal = null;
        }
    }
    return refusal;
}
