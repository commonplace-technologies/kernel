/**
 * A push refused beside a circle held as several arcs: the arcs joined
 * (`joinCircleArcs`), and the push run on the part so read.
 *
 * STEP files often hold a circle as two arcs. Where nothing else meets at
 * the vertex between them the solid is that of the whole circle, and so is
 * the push. The vertex goes with it; a push that builds without this keeps
 * every edge as it was.
 */
import { ExtrudeStateChangeCommand } from '../commands/MeshCommands';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { joinCircleArcs } from '../half-edge/JoinCircleArcs';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import type { FaceOffsetStepResult } from './OffsetCore';
import type { Step, StepInput } from './OffsetCappedSheet';
import type { OffsetNotice } from './OffsetNotice';
import { restoreStart, type OffsetStepEnv } from './OffsetStepEnv';

/**
 * Run `step`; where it is refused and arcs of one circle about the face
 * can be joined, run it on the part with them joined, committed as one
 * step from `input.startState`. What the joined part's push says is said
 * in place of the first's: it is the same solid, better read.
 * @internal
 */
export function withJoinedArcs(mesh: HalfEdgeMesh, input: StepInput, env: OffsetStepEnv, step: Step): FaceOffsetStepResult {
    if (!input.faceId || !input.startState) return step(mesh, input, env);
    // What the first try says is held, and said as it was only where it stands.
    const said: [warn: boolean, notice: OffsetNotice][] = [];
    const first = step(mesh, input, { ...env, notify: (n) => { said.push([false, n]); }, warn: (n) => { said.push([true, n]); } });
    const tell = () => { for (const [warn, n] of said) (warn ? env.warn ?? env.notify : env.notify)?.(n); };
    if (first.committed || said.length === 0 || said.some(([, n]) => n.code === 'loading')) { tell(); return first; }
    restoreStart(mesh, input.startState);
    const face = mesh.faces.get(input.faceId);
    if (!face || joinCircleArcs(mesh, face) === 0) { restoreStart(mesh, input.startState); tell(); return first; }
    let landed = false;
    const r = step(mesh, { ...input, startState: snapshotForRestore(mesh) }, { ...env, execute: (command) => { command.execute(); landed = true; return true; } });
    if (!landed || !r.committed) { restoreStart(mesh, input.startState); return { ...r, committed: false }; }
    const after = snapshotForRestore(mesh);
    restoreStart(mesh, input.startState);
    const committed = env.execute(new ExtrudeStateChangeCommand(mesh, input.startState, after, input.metadata));
    const top = r.top ? mesh.faces.get(r.top.id) ?? null : r.top;
    return { ...r, top, committed };
}
