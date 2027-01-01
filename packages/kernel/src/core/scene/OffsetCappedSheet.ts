/**
 * A push on an open sheet refused where the same push on a closed solid
 * builds: the sheet capped, pushed as a solid, and the caps taken out.
 *
 * A push past an event of its slide (an edge beside the face shrinking to
 * nothing) is built on closed solids only: on a sheet the sides have no
 * solid to close (`SlidePastEvent`). The exact answer on the sheet is the
 * closed solid's, less the faces the sheet does not have. So the sheet's
 * open loops are capped (`capSheetLoops`: a flat face for a flat loop,
 * triangles between its corners for one that is not), the push runs on
 * the capped part as on any solid, and what is left of the caps is
 * removed (`capPieces`). The answer stands only where that leaves a valid
 * mesh whose faces do not run through each other; else the sheet's own
 * refusal stands.
 *
 * A push the sheet could not cut into itself (`cannot-build`) is tried the
 * same way: a window pushed through walls raised around a floor, which
 * have no face under them, cuts through the capped walls as through a
 * solid's (#1549).
 */
import type { Command } from '../commands/Command';
import { ExtrudeStateChangeCommand, type OffsetGestureMetadata } from '../commands/MeshCommands';
import { facesMeetImplOrNull } from '../half-edge/FacesMeetCore';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { closedShell } from '../half-edge/HingeLine';
import { validateMesh } from '../half-edge/MeshValidator';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import { capPieces, capSheetLoops, deleteFacesAndLeftovers, inCapPlane } from '../half-edge/SheetCaps';
import type { OffsetNotice } from './OffsetNotice';
import { meshAtStart, restoreStart, type OffsetStepEnv } from './OffsetStepEnv';
import type { FaceOffsetInput, FaceOffsetStepResult } from './OffsetCore';

/**
 * What a face's push is run on.
 * @internal
 */
export type StepInput = Omit<FaceOffsetInput, 'faceId' | 'startState'> & { faceId: string | null; startState: unknown; metadata: OffsetGestureMetadata };
/**
 * One push of a face.
 * @internal
 */
export type Step = (mesh: HalfEdgeMesh, input: StepInput, env: OffsetStepEnv) => FaceOffsetStepResult;

/**
 * The refusals a capped sheet is tried for: the slide's event past which
 * only a solid is built (`too-far`), and a cut the sheet could not make
 * into itself (`cannot-build`).
 */
const CAPPED_FOR = new Set(['too-far', 'cannot-build']);

/**
 * Run `step` for the push of a face of an open sheet; where it is refused
 * `too-far` or `cannot-build`, try the push on the sheet capped ({@link pushCapped}). The
 * sheet's own refusal is said only when that does not build; where the
 * capped part's push stops at a stated amount, that refusal is said
 * instead. A face of a closed solid is pushed as it is.
 * @internal
 */
export function withCappedSheet(mesh: HalfEdgeMesh, input: StepInput, env: OffsetStepEnv, step: Step): FaceOffsetStepResult {
    const face = input.faceId && input.startState ? mesh.faces.get(input.faceId) : undefined;
    if (!face || closedShell(mesh, face)) return step(mesh, input, env);
    // What the first try says is held, and said as it was only where it stands.
    const said: [warn: boolean, notice: OffsetNotice][] = [];
    const first = step(mesh, input, { ...env, notify: (n) => { said.push([false, n]); }, warn: (n) => { said.push([true, n]); } });
    const tell = () => { for (const [warn, n] of said) (warn ? env.warn ?? env.notify : env.notify)?.(n); };
    if (first.committed || !said.some(([, n]) => CAPPED_FOR.has(n.code))) { tell(); return first; }
    const capped = pushCapped(mesh, input, env, step);
    if (capped && 'committed' in capped) return capped;
    // Where the capped part's push stops short of a stated amount, that stop is the sheet's too.
    const stop = capped?.said.find((n) => n.code === 'too-far' && n.stops?.length);
    if (stop) { env.notify?.(stop); return first; }
    tell();
    return first;
}

/**
 * The push of `input.faceId` on its sheet capped, the caps then taken out,
 * committed as one step from `input.startState`. Else the mesh is put back
 * at the start: `null` where the sheet cannot be capped or what is left is
 * not valid, runs through itself or keeps a piece of a cap; what the
 * capped push said (`said`) where it does not land.
 */
function pushCapped(mesh: HalfEdgeMesh, input: StepInput, env: OffsetStepEnv, step: Step): FaceOffsetStepResult | { said: OffsetNotice[] } | null {
    const faceId = input.faceId!;
    restoreStart(mesh, input.startState);
    const meet = facesMeetImplOrNull();
    const own = new Set(mesh.faces.keys());
    const caps = meet ? capSheetLoops(mesh, faceId) : null;
    if (!caps || !meet) { restoreStart(mesh, input.startState); return null; }
    const cappedStart = snapshotForRestore(mesh);
    const startFaces = new Set(mesh.faces.keys());
    const said: OffsetNotice[] = [];
    let landed = false;
    const run = (command: Command) => { command.execute(); landed = true; return true; };
    const r = step(mesh, { ...input, startState: cappedStart }, { formatDistance: env.formatDistance, execute: run, traced: env.traced, notify: (n) => { said.push(n); } });
    if (!landed || !r.committed) { restoreStart(mesh, input.startState); return { said }; }
    const pieces = capPieces(mesh, caps, own);
    if (pieces.size > 0) deleteFacesAndLeftovers(mesh, pieces);
    if (!mesh.faces.has(faceId) && r.top && !mesh.faces.has(r.top.id)) { restoreStart(mesh, input.startState); return null; }
    const capLeft = [...mesh.faces.keys()].some((id) => !startFaces.has(id) && inCapPlane(mesh, caps, id));
    if (capLeft || validateMesh(mesh).length > 0 || meet.crossesAnew(mesh, () => meshAtStart(input.startState))) { restoreStart(mesh, input.startState); return null; }
    env.stampSince?.(input.startState);
    const after = snapshotForRestore(mesh);
    restoreStart(mesh, input.startState);
    const committed = env.execute(new ExtrudeStateChangeCommand(mesh, input.startState, after, input.metadata));
    const top = mesh.faces.get(faceId) ?? (r.top ? mesh.faces.get(r.top.id) : undefined) ?? null;
    return { applied: true, executed: true, top, committed };
}
