/**
 * Undo through a checkpoint interface (ADR-037 amendment, 2026-10-19).
 *
 * Every undo, redo and rollback of a kernel command goes through
 * {@link KernelCheckpointer}: `checkpoint(kernel)` takes a token for the
 * kernel as it stands, `restore(kernel, token)` puts the kernel back to it.
 * The token is opaque to callers. Today the only implementation is
 * {@link snapshotCheckpointer}, which is `toJSON()` / `fromJSON()` exactly
 * as `SnapshotCommand` called them before; a kernel that keeps its own
 * rollback marks (a vendor kernel's, or an in-kernel delta log) would
 * supply another one through {@link checkpointerFor}.
 *
 * What still reads a token as JSON: the snapshot checkpointer's token IS
 * the kernel's `toJSON()` value, and these read it that way —
 * The delta history (`diffMeshJSON` / `replayDelta` on a settled
 * command, a host's snapshot-run composer), the cached-state hint, the
 * `peekBeforeState` / `peekAfterState` readers (imprint on commit,
 * `CommitImprintStep`), and a host gesture stream's saved-history replay. A
 * checkpointer whose token is not that JSON needs those moved onto the
 * interface first; until then {@link checkpointerFor} hands every kernel
 * the snapshot checkpointer.
 *
 * Shadow checks: a {@link ShadowCheckpointer} runs ALONGSIDE the snapshot,
 * never instead of it. It takes its own record of each command's change
 * from the two snapshot tokens either side, and after every execute, undo
 * and redo the command manager asks it to restore each end from the
 * other; the result must deep-equal the snapshot token. Nothing here
 * calls the kernel, so a shadow adds no `toJSON()` and no perf mark.
 * Shadows are registered under vitest only (`tests/test-setup/
 * checkpointShadow.ts` installs {@link meshDeltaShadow}); a shadow that
 * has matched the snapshot on every command is the evidence a later
 * change needs before it may replace the snapshot. In this change it
 * replaces nothing.
 */
import type { IGeometryKernel } from '../IGeometryKernel';
import type { MeshDelta } from './MeshDelta';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { commandPasses } from './CommandPassLane';

/**
 * What a checkpointer hands back: opaque to everyone but that checkpointer.
 * @internal
 */
export type CheckpointToken = unknown;

/**
 * Take and restore checkpoints of one kernel's state.
 * @internal
 */
export interface KernelCheckpointer {
    /** A token for `kernel` as it stands now. Later edits must not reach it. */
    checkpoint(kernel: IGeometryKernel): CheckpointToken;
    /** Put `kernel` back to the state `token` was taken from. */
    restore(kernel: IGeometryKernel, token: CheckpointToken): void;
}

/**
 * The full-state snapshot: `toJSON()` / `fromJSON()`, unchanged. Its token
 * is the kernel's JSON (see the module note for who reads it as such).
 * @internal
 */
export const snapshotCheckpointer: KernelCheckpointer = {
    checkpoint: (kernel) => kernel.toJSON(),
    restore: (kernel, token) => kernel.fromJSON(token),
};

/**
 * The checkpointer for `kernel`. Always {@link snapshotCheckpointer} for
 * now: the seam where a kernel's own rollback marks would be chosen.
 * @internal
 */
export function checkpointerFor(_kernel: IGeometryKernel): KernelCheckpointer {
    return snapshotCheckpointer;
}

/**
 * A second checkpoint path checked against the snapshot on every command.
 * `R` is its own record of one command's change.
 * @internal
 */
export interface ShadowCheckpointer<R = unknown> {
    readonly name: string;
    /** Its record of the change from `before` to `after` (snapshot tokens). */
    take(before: CheckpointToken, after: CheckpointToken): R;
    /**
     * The state `record` restores from `from`: `forward` from the before
     * token, `inverse` from the after token. Must equal the snapshot token
     * at the other end.
     */
    restore(from: CheckpointToken, record: R, direction: 'forward' | 'inverse'): CheckpointToken;
}

/** A command whose two snapshot tokens can be read. */
interface PeekableStates {
    peekBeforeState(): unknown;
    peekAfterState(): unknown;
}

/**
 * One time a shadow did not restore what the snapshot holds.
 * @internal
 */
export interface ShadowMismatch {
    readonly shadow: string;
    readonly command: string;
    readonly action: 'execute' | 'undo' | 'redo';
    readonly direction: 'forward' | 'inverse';
    readonly message: string;
}

const shadows: ShadowCheckpointer[] = [];
const records = new Map<ShadowCheckpointer, WeakMap<object, unknown>>();
let onMismatch: ((m: ShadowMismatch) => void) | null = null;
let comparisons = 0;

/**
 * Run `shadow` beside the snapshot from now on (until the returned
 * function is called). Under vitest only: in a shipped build this does
 * nothing, so no shadow ever costs a user anything.
 * @internal
 */
export function registerShadowCheckpointer(shadow: ShadowCheckpointer): () => void {
    if (!SHADOWS_ALLOWED || records.has(shadow as ShadowCheckpointer)) return () => {};
    shadows.push(shadow as ShadowCheckpointer);
    records.set(shadow as ShadowCheckpointer, new WeakMap());
    return () => {
        const i = shadows.indexOf(shadow as ShadowCheckpointer);
        if (i >= 0) shadows.splice(i, 1);
        records.delete(shadow as ShadowCheckpointer);
    };
}

/**
 * Where a mismatch goes (the test setup collects and fails the test);
 * returns the handler it replaced. `null` logs to the console.
 * @internal
 */
export function setShadowMismatchHandler(
    handler: ((m: ShadowMismatch) => void) | null,
): ((m: ShadowMismatch) => void) | null {
    const previous = onMismatch;
    onMismatch = handler;
    return previous;
}

/**
 * How many shadow-vs-snapshot comparisons have run. For tests.
 * @internal
 */
export function shadowComparisonCount(): number {
    return comparisons;
}

const SHADOWS_ALLOWED: boolean = KERNEL_SELF_CHECKS;

function hasStates(command: object): command is PeekableStates {
    const c = command as Partial<PeekableStates>;
    return typeof c.peekBeforeState === 'function' && typeof c.peekAfterState === 'function';
}

/**
 * Compare every registered shadow with the snapshot after `command` ran
 * (`execute` / `redo`) or was undone. The command is on top of its stack,
 * so it holds both snapshot tokens; one that does not (a command with no
 * snapshot, or one that threw) is skipped. Never throws: a mismatch goes
 * to the handler. Called by the command manager.
 * @internal
 */
export function compareShadowCheckpoints(command: object, name: string, action: 'execute' | 'undo' | 'redo'): void {
    if (shadows.length === 0 || !hasStates(command)) return;
    const before = command.peekBeforeState();
    const after = command.peekAfterState();
    if (before === null || before === undefined || after === null || after === undefined) return;
    for (const shadow of shadows) {
        const kept = records.get(shadow)!;
        try {
            let record = kept.get(command);
            if (record === undefined) {
                record = shadow.take(before, after);
                kept.set(command, record);
            }
            // The step's own direction, and back again, so a record that
            // only works one way is caught on the first command.
            for (const [from, to, direction] of [
                [before, after, 'forward'],
                [after, before, 'inverse'],
            ] as const) {
                comparisons++;
                const restored = shadow.restore(from, record, direction);
                if (!commandPasses().jsonEqual(restored, to)) {
                    report({ shadow: shadow.name, command: name, action, direction, message: /* internal */ 'restored state differs from the snapshot' });
                }
            }
        } catch (e) {
            report({
                shadow: shadow.name, command: name, action, direction: action === 'undo' ? 'inverse' : 'forward',
                message: e instanceof Error ? e.message : String(e),
            });
        }
    }
}

/**
 * Send a mismatch to the handler (under vitest the test setup fails the
 * test), or the console. Also an undo or redo replayed into
 * the mesh that did not give the state the snapshot holds (`ReplayStep.ts`).
 * @internal
 */
export function report(m: ShadowMismatch): void {
    if (onMismatch) onMismatch(m);
    else console.error(`checkpoint shadow ${m.shadow}: ${m.command} (${m.action}, ${m.direction}): ${m.message}`);
}

/**
 * The mesh delta as a shadow checkpoint: the record is
 * `diffMeshJSON(before, after)`, taken once per command, and restoring
 * replays it with its own check on.
 * @internal
 */
export const meshDeltaShadow: ShadowCheckpointer<MeshDelta> = {
    name: 'mesh-delta',
    take: (before, after) => commandPasses().diffMeshJSON(before, after),
    restore: (from, delta, direction) => commandPasses().applyMeshDelta(from, delta, direction),
};
