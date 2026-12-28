/**
 * A push refused on the part as it stands, tried once more on the same
 * solid held another way: a circle's arcs joined (`OffsetJoinedArcs`), the
 * open sheets beside it set aside (`OffsetSheetsAside`).
 */
import { ExtrudeStateChangeCommand } from '../commands/MeshCommands';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import type { FaceOffsetStepResult } from './OffsetCore';
import type { Step, StepInput } from './OffsetCappedSheet';
import type { OffsetNotice } from './OffsetNotice';
import { restoreStart, type OffsetStepEnv } from './OffsetStepEnv';

/**
 * How the part is made ready for the second try, from its start: `null`
 * where there is nothing to change (the mesh may be left changed). Else
 * what is put right after the push builds, which may turn its answer down.
 * @internal
 */
export type Prepare = (mesh: HalfEdgeMesh, faceId: string) => { finish?: () => boolean } | null;

/**
 * Run `step`; where it is refused with a code `on` takes, run it once more
 * on the part as `prepare` leaves it, committed as one step from
 * `input.startState`. What the second try says is said in place of the
 * first's, unless its answer was turned down.
 * @internal
 */
export function withRetry(mesh: HalfEdgeMesh, input: StepInput, env: OffsetStepEnv, step: Step, on: (code: string) => boolean, prepare: Prepare): FaceOffsetStepResult {
    if (!input.faceId || !input.startState) return step(mesh, input, env);
    // What the first try says is held, and said as it was only where it stands.
    const said: [warn: boolean, notice: OffsetNotice][] = [];
    const first = step(mesh, input, { ...env, notify: (n) => { said.push([false, n]); }, warn: (n) => { said.push([true, n]); } });
    const stands = () => { for (const [warn, n] of said) (warn ? env.warn ?? env.notify : env.notify)?.(n); return first; };
    if (first.committed || said.length === 0 || !said.every(([, n]) => on(n.code))) return stands();
    restoreStart(mesh, input.startState);
    const ready = mesh.faces.has(input.faceId) ? prepare(mesh, input.faceId) : null;
    if (!ready) { restoreStart(mesh, input.startState); return stands(); }
    let landed = false;
    const r = step(mesh, { ...input, startState: snapshotForRestore(mesh) }, { ...env, execute: (command) => { command.execute(); landed = true; return true; } });
    if (!landed || !r.committed) { restoreStart(mesh, input.startState); return { ...r, committed: false }; }
    if (ready.finish && !ready.finish()) { restoreStart(mesh, input.startState); return stands(); }
    const after = snapshotForRestore(mesh);
    restoreStart(mesh, input.startState);
    const committed = env.execute(new ExtrudeStateChangeCommand(mesh, input.startState, after, input.metadata));
    const top = r.top ? mesh.faces.get(r.top.id) ?? null : r.top;
    return { ...r, top, committed };
}
