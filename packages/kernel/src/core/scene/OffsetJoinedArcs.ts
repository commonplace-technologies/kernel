/**
 * A push refused beside a circle held as several arcs: the arcs joined
 * (`joinCircleArcs`), and the push run on the part so read.
 *
 * STEP files often hold a circle as two arcs. Where nothing else meets at
 * the vertex between them the solid is that of the whole circle, and so is
 * the push. The vertex goes with it; a push that builds without this keeps
 * every edge as it was.
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { joinCircleArcs } from '../half-edge/JoinCircleArcs';
import type { FaceOffsetStepResult } from './OffsetCore';
import type { Step, StepInput } from './OffsetCappedSheet';
import { withRetry } from './OffsetRetry';
import type { OffsetStepEnv } from './OffsetStepEnv';

/**
 * Run `step`; where it is refused and arcs of one circle about the face
 * can be joined, run it on the part with them joined. What the joined
 * part's push says is said in place of the first's: it is the same solid,
 * better read.
 * @internal
 */
export function withJoinedArcs(mesh: HalfEdgeMesh, input: StepInput, env: OffsetStepEnv, step: Step): FaceOffsetStepResult {
    return withRetry(mesh, input, env, step, (code) => code !== 'loading', (m, id) => (joinCircleArcs(m, m.faces.get(id)!) > 0 ? {} : null));
}
