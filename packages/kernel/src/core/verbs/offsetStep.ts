/**
 * The Offset verb's dispatcher, loaded on
 * first use so the kernels it reaches (the offset planner and its
 * executors, the composer, the plane solve, the chain offset) ride in
 * their own chunk, not first paint.
 *
 * It resolves the verb's operand ids in the mesh, applies the
 * operand policy the Offset tool applies before its gesture starts (a
 * single curved face that cannot be pushed, a face that cannot be framed,
 * a chain that is not one open planar chain, a ladder edge the commit
 * cannot copy, a mixed group), and runs the SAME core step the tool's
 * commit runs (`core/scene/OffsetCore.ts`): the same commands, undo names,
 * refusal codes and sentences. The step's command is imprinted as the
 * tool imprints it (ADR-108 D8), in the same undo step.
 * @internal
 */
import { loadOffsetCircle } from '../half-edge/OffsetCircleCore';
import { Vector3 } from '../math/linear';
import { operandExtentOf, toleranceContext } from '../ToleranceContext';
import type { Command } from '../commands/Command';
import { imprintOrTakeBack } from '../commands/CommitImprintStep';
import { commitImprintImplOrNull } from '../half-edge/CommitImprintCore';
import { loadFacesMeet } from '../half-edge/FacesMeetCore';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { edgeDrawPolyline } from '../half-edge/CurvedEdgeGeometry';
import { edgeChainOffsetDistanceTo } from '../half-edge/EdgeChainOffset';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { planeMoveLimitAt } from '../half-edge/PlaneResolve';
import { offsetSaid } from '../half-edge/OffsetSaid';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { facesAround } from '../scene/RuledStanding';
import { offsetFaceNormal } from '../half-edge/OffsetPlan';
import { initLiveComposer } from '../half-edge/LiveComposer';
import { edgeOf } from '../half-edge/RadialRingCore';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import {
    LADDER_CURVE_KIND_MESSAGE,
    canOffsetRhombically,
    chainOffsetStep,
    faceOffsetMetadata,
    faceOffsetRefusal,
    faceOffsetStep,
    faceSetOffsetStep,
    faceSetRange,
    frameInsetRefusal,
    frameInsetStep,
    groupOffsetStep,
    ladderCopiesCurve,
    ladderEdgeStep,
    ladderVertexStep,
    planChainOffset,
    planFaceSetOffset,
    planLadderEdge,
    type OffsetNotice,
    type OffsetStepEnv,
} from '../scene/OffsetCore';
import { canFrameInset, openPlanarChain } from '../scene/OffsetOperands';
import { RAIL_SWEEP_HELD, loadRailSweep } from '../scene/railSweepLoader';
import type { OffsetParams } from './offsetVerb';
import type { VerbNoticeSink } from './VerbNotice';
import { VerbOperandError, activeMesh, definitionToEdit, type MeshVerbContext } from './VerbCore';
import { hypot2, hypot3 } from '../math/hypot';
import { say, sentences } from '../messages/say';

/**
 * What an Offset step did: whether its undo step landed, and the selection
 * the tool would leave (selection contract S1).
 * @internal
 */
export interface OffsetStepOutcome {
    committed: boolean;
    ids: string[];
}

const vec = (v: readonly [number, number, number]): Vector3 => new Vector3(v[0], v[1], v[2]);
/** Face kinds whose wall is built by the trimmed-rail offset (`OffsetWallDevelopable`). */
const DEVELOPABLE_KINDS = new Set(['developable-bezier', 'tangent-developable', 'trimmed-rail']);

function faceOf(mesh: HalfEdgeMesh, id: string): Face {
    const face = mesh.faces.get(id);
    if (!face) throw new VerbOperandError(say('unknown-face', { face: id }));
    return face;
}

function edgeOfId(mesh: HalfEdgeMesh, id: string): HalfEdge {
    const he = mesh.halfEdges.get(id);
    if (!he) throw new VerbOperandError(say('unknown-edge', { edge: id }));
    return he;
}

function vertexOfId(mesh: HalfEdgeMesh, id: string): Vertex {
    const v = mesh.vertices.get(id);
    if (!v) throw new VerbOperandError(say('unknown-vertex', { vertex: id }));
    return v;
}

/** Distinct undirected edges, whichever half each id names. */
function distinctEdges(mesh: HalfEdgeMesh, ids: readonly string[]): HalfEdge[] {
    const byEdge = new Map<string, HalfEdge>();
    for (const id of ids) {
        const he = edgeOfId(mesh, id);
        const key = edgeOf(he).id;
        if (!byEdge.has(key)) byEdge.set(key, he);
    }
    return [...byEdge.values()];
}

function distinctFaces(mesh: HalfEdgeMesh, ids: readonly string[]): Face[] {
    return [...new Set(ids)].map((id) => faceOf(mesh, id));
}

/**
 * Load what this offset may reach before it runs (never rejects): the
 * host's live composer, where it has one (`LiveComposer.ts`), for the
 * composer pocket and the through-cut; the
 * curved-wall evaluator for a face on, or drawn on, a curved wall; and,
 * for every push and every move of faces (each joins a solid it runs
 * into: `PushJoinsSolids`), the Boolean sweep and drill (in a build that
 * ships them), so the result never depends on whether an earlier edit
 * happened to load them.
 * @internal
 */
export async function prepareOffset(ctx: MeshVerbContext, params: OffsetParams): Promise<void> {
    await initLiveComposer();
    if (params.mode === 'ladder' && params.edgeIds.length === 1) {
        // A closed circle's rung is loaded off first paint.
        await loadOffsetCircle().catch(() => undefined);
        return;
    }
    if (params.mode !== 'push' && params.mode !== 'wall' && params.mode !== 'move') return;
    let mesh: HalfEdgeMesh;
    try { mesh = activeMesh(ctx); } catch { return; }
    // A wall on a developable sheet is its exact offset slab, built by the trimmed-rail offset.
    if (params.mode === 'wall') {
        if (params.faceIds.some((id) => DEVELOPABLE_KINDS.has(mesh.faces.get(id)?.surface.kind ?? ''))) {
            await loadDevelopedArcEvaluator().catch(() => undefined);
        }
        // The exact fuse that joins a wall to a solid it runs into (`joinSolidsTheWallMet`).
        if (!RAIL_SWEEP_HELD) await loadRailSweep().catch(() => undefined);
        return;
    }
    const face = mesh.faces.get(params.faceIds[0] ?? '');
    if (!face) return;
    const kind = face.surface.kind;
    if (kind === 'host-patch' || kind === 'trimmed-rail') await loadDevelopedArcEvaluator().catch(() => undefined);
    // A rail wall's sweep and drill; the exact carve of a flat face on a curved solid, or of a curved outline; and the
    // exact fuse of the grow fallback, which any push can reach (`fuseGrownPrismExactly`). Loaded for every push: a
    // carver that had not landed yet sent that fallback to a different refusal, so the result hung on what had run before
    // in the process (Thingi10K 41713 and 51352, 2026-11-22).
    if (!RAIL_SWEEP_HELD) await loadRailSweep().catch(() => undefined);
    // A move that runs its solid through itself is found by rule 45, in a build without the sweep too.
    if (params.mode === 'move') await loadFacesMeet().catch(() => undefined);
}

/**
 * The step environment of a headless offset: refusals are kept (the verb
 * turns the last into its typed error), the command runs through the
 * Context's history, and what it made or moved is imprinted in the same
 * undo step, as the tool's commit does.
 */
function verbEnv(ctx: MeshVerbContext, mesh: HalfEdgeMesh, notify: VerbNoticeSink): OffsetStepEnv & { refusal: OffsetNotice | null } {
    const formatDistance = ctx.formatDistance ?? ((n: number) => String(n));
    const env: OffsetStepEnv & { refusal: OffsetNotice | null } = {
        refusal: null,
        notify: (n) => { env.refusal = n; },
        // A loss the committed step states is the verb's warning.
        warn: (n) => notify({ level: 'warning', code: n.code, message: n.detail ?? n.message }),
        formatDistance,
        // The step and its imprint land together or not at all: an imprint the
        // history refuses takes the step back and refuses it, the refusal kept
        // as the history's last; one that throws takes it back and throws.
        execute: (command: Command) => {
            const cm = ctx.commandManager;
            if (!cm.execute(command)) return false;
            const refusal = imprintOrTakeBack(commitImprintImplOrNull(), cm, mesh, command, { name: command.name ?? sentences(say('step.offset')) }, { notify, formatDistance });
            if (!refusal) return true;
            if (refusal.kind === 'threw') throw refusal.error;
            return false;
        },
    };
    return env;
}

/**
 * What {@link checkOffset} resolved: the mode's operands read from the
 * mesh, every rule a commit applies before it builds checked.
 * @internal
 */
export type CheckedOffset =
    | { mode: 'push'; face: Face; shear: Vector3 }
    | { mode: 'inset'; face: Face }
    | { mode: 'move' | 'wall'; faces: Face[]; plans: ReturnType<typeof planFaceSetOffset> }
    | { mode: 'chain'; chain: NonNullable<ReturnType<typeof openPlanarChain>>; plan: NonNullable<ReturnType<typeof planChainOffset>> }
    | { mode: 'group'; edges: HalfEdge[]; vertices: Vertex[] }
    | { mode: 'ladder'; vertex: Vertex }
    | { mode: 'ladder'; he: HalfEdge; plan: ReturnType<typeof planLadderEdge> };

/**
 * The Offset's checks: resolve the operand ids in
 * the mesh and apply the operand policy the tool applies before
 * its gesture starts. Needs no amount (`distance`, `vector`); reads the
 * mesh, never changes it. Throws {@link VerbOperandError} with the tool's
 * code and sentence.
 * @internal
 */
export function checkOffset(ctx: MeshVerbContext, params: OffsetParams): CheckedOffset {
    const mesh = activeMesh(ctx);
    const formatDistance = ctx.formatDistance ?? ((n: number) => String(n));
    const { mode } = params;
    switch (mode) {
        case 'push': {
            const face = faceOf(mesh, one(params.faceIds, 'face', mode));
            const curved = faceOffsetRefusal(mesh, face);
            if (curved) throw new VerbOperandError(curved, 'curved-pull-unsupported');
            const shear = params.shear ? vec(params.shear) : new Vector3();
            if (shear.lengthSq() > 0) {
                // Only the part in the face's plane slants it.
                const n = offsetFaceNormal(mesh, face).normalize();
                shear.addScaledVector(n, -shear.dot(n));
                if (shear.lengthSq() > 0 && !canOffsetRhombically(mesh, face)) {
                    throw new VerbOperandError(say('cannot-slant'));
                }
            }
            return { mode, face, shear };
        }
        case 'inset': {
            const face = faceOf(mesh, one(params.faceIds, 'face', mode));
            const curved = frameInsetRefusal(mesh, face);
            if (curved) throw new VerbOperandError(curved, 'inset-not-flat');
            if (!canFrameInset(mesh, face)) {
                throw new VerbOperandError(say('inset-not-flat'));
            }
            return { mode, face };
        }
        case 'move':
        case 'wall': {
            const faces = distinctFaces(mesh, params.faceIds);
            if (faces.length === 0) throw new VerbOperandError(say('offset/invalid-operands', { mode, want: 'faces' }));
            const plans = planFaceSetOffset(mesh, faces, formatDistance);
            if (!(mode === 'move' ? plans.move ?? plans.revolved : plans.wall)) {
                const why = plans.unavailable[mode];
                throw new VerbOperandError(why?.detail ?? say('cannot-build#wall'), 'cannot-build');
            }
            return { mode, faces, plans };
        }
        case 'chain': {
            const edges = distinctEdges(mesh, params.edgeIds);
            const chain = edges.length > 0 ? openPlanarChain(mesh, edges) : null;
            if (!chain) {
                throw new VerbOperandError(say('not-a-chain'));
            }
            let refusal: OffsetNotice | null = null;
            const plan = planChainOffset(chain.vertices.map((v) => v.position), chain.normal, chain.arcs, {
                formatDistance,
                notify: (n) => { refusal = n; },
            });
            if (!plan) {
                const r = refusal as OffsetNotice | null;
                throw new VerbOperandError(r?.detail ?? r?.message ?? say('cannot-build#chain'), r?.code ?? 'cannot-build', r?.cause);
            }
            return { mode, chain, plan };
        }
        case 'group': {
            const edges = distinctEdges(mesh, params.edgeIds);
            const vertices = [...new Set(params.vertexIds)].map((id) => vertexOfId(mesh, id));
            if (edges.length === 0 && vertices.length === 0) {
                throw new VerbOperandError(say('nothing-to-offset'));
            }
            if (edges.length > 0 && vertices.length > 0) {
                throw new VerbOperandError(say('mixed-selection'));
            }
            return { mode, edges, vertices };
        }
        case 'ladder': {
            if (params.edgeIds.length + params.vertexIds.length !== 1) {
                throw new VerbOperandError(say('offset/invalid-operands', { mode: 'ladder', want: 'one-element' }));
            }
            if (params.vertexIds.length === 1) return { mode, vertex: vertexOfId(mesh, params.vertexIds[0]) };
            const he = edgeOfId(mesh, params.edgeIds[0]);
            if (he.curve.type === 'surface-intersection') {
                throw new VerbOperandError(say('edge-between-curved-faces'));
            }
            if (!ladderCopiesCurve(he)) throw new VerbOperandError(LADDER_CURVE_KIND_MESSAGE, 'edge-between-curved-faces');
            const hostFace = he.face ?? he.twin?.face ?? null;
            return { mode, he, plan: planLadderEdge(mesh, he, hostFace) };
        }
    }
}

/**
 * Run one Offset in the mesh (see {@link OffsetParams}) whose
 * operands {@link checkOffset} resolved: run the mode's core step.
 * Throws {@link VerbOperandError} for a refusal, with the tool's code and
 * sentence; returns `committed: false` when the W13 gate refused the step.
 * @internal
 */
export function offsetStep(ctx: MeshVerbContext, params: OffsetParams, checked: CheckedOffset, notify: VerbNoticeSink): OffsetStepOutcome {
    const mesh = activeMesh(ctx);
    const definition = definitionToEdit(ctx.sceneGraph, ctx.activePath);
    const sign: '+1' | '-1' = definition.sign === '-1' ? '-1' : '+1';
    const env = verbEnv(ctx, mesh, notify);
    // Operand first (ADR-083 D2), with a weld the host set from the model's
    // size or none: what the Offset acts on welds at a millionth of its own
    // extent, the model's weld a ceiling. With none set it welded at the
    // legacy 1e-4 whatever its size.
    const outcome = toleranceContext.withOperand(offsetOperandExtent(mesh, params), () => dispatch(mesh, sign, env, params, checked));
    if (!outcome.committed && env.refusal) {
        const r = env.refusal;
        throw new VerbOperandError(r.detail ?? r.message, r.code, r.cause, undefined, r.stops);
    }
    return outcome;
}

/**
 * The extent of what an Offset acts on, for its weld (ADR-083 D2, local
 * tolerance): the diagonal of the box of the named faces' boundaries,
 * edges and vertices, combined with how far they move. A curved edge
 * counts along its length, not by its ends: a circle has one vertex, so
 * a cylinder's cap read by its corners alone spans nothing, and a wall
 * or move far under the cap's weld passed as a real one (a sheet a
 * millionth of the cap thick, which the render welds shut). A weld set from the
 * whole model's size is then a ceiling, not a floor: pushing a millimeter
 * face on a site plan welds at a millionth of what the push spans.
 */
function offsetOperandExtent(mesh: HalfEdgeMesh, params: OffsetParams): number {
    const points: Vector3[] = [];
    for (const id of params.faceIds) {
        const f = mesh.faces.get(id);
        if (f) for (const h of mesh.getFaceHalfEdges(f)) points.push(...edgeDrawPolyline(h, mesh));
    }
    for (const id of params.edgeIds) {
        const h = mesh.halfEdges.get(id);
        if (h) points.push(...edgeDrawPolyline(h, mesh));
    }
    for (const id of params.vertexIds) {
        const v = mesh.vertices.get(id);
        if (v) points.push(v.position);
    }
    const reach = params.distance !== undefined ? Math.abs(params.distance) : params.vector ? hypot3(params.vector[0], params.vector[1], params.vector[2]) : 0;
    return hypot2(operandExtentOf(points), Number.isFinite(reach) ? reach : 0);
}

/** The amount a mode needs (the schema checks it; a direct call is checked here). */
function need<T>(value: T | undefined, what: string, mode: string): T {
    if (value === undefined) throw new VerbOperandError(say('offset/invalid-operands', { mode, want: what }));
    return value;
}

function one(list: readonly string[], what: string, mode: string): string {
    if (list.length !== 1) throw new VerbOperandError(say('offset/invalid-operands', { mode, want: `one-${what}` }));
    return list[0];
}

/** Whether `face` and every face around its corners is flat. */
function flatAllAround(mesh: HalfEdgeMesh, face: Face): boolean {
    const corners = [...mesh.getFaceVertices(face, 'outer'), ...face.innerLoops.flatMap((_, i) => mesh.getFaceVertices(face, i))];
    return [...facesAround(corners)].every((f) => !!flatFaceNormal(mesh, f));
}

/** `env` with a push's too-far refusal said of a move: a move that goes on as a push refuses as one (decision 2026-12-23). */
function inWordsOfAMove(env: OffsetStepEnv): OffsetStepEnv {
    const reword = (to?: (n: OffsetNotice) => void) => to && ((n: OffsetNotice) => to(movesWords(n)));
    return { ...env, notify: reword(env.notify), warn: reword(env.warn) };
}

/** A push's too-far sentences, said of a move; any other notice as it is. */
function movesWords(n: OffsetNotice): OffsetNotice {
    if (n.code !== 'too-far') return n;
    for (const what of ['through', 'emptied'] as const) {
        const push = offsetSaid('offset/too-far', { what }, String);
        if (n.message !== push.message) continue;
        const move = offsetSaid('offset/too-far-move', { what }, String);
        // The full sentence may carry the carve's own reason after it.
        const detail = n.detail?.startsWith(push.detail) ? move.detail + n.detail.slice(push.detail.length) : n.detail;
        return { ...n, message: move.message, detail };
    }
    return n;
}

/** Push `face` by `distance`, slanted by `shear`. */
function pushOne(mesh: HalfEdgeMesh, sign: '+1' | '-1', env: OffsetStepEnv, face: Face, distance: number, shear: Vector3, sides?: OffsetParams['sides']): OffsetStepOutcome {
    const faceId = face.id;
    const step = faceOffsetStep(mesh, {
        faceId,
        distance,
        shear,
        sides,
        // Marked as a restore point (as the tool's is), so the step's
        // restores to it write back only what changed.
        startState: snapshotForRestore(mesh),
        operandSign: () => sign,
        metadata: faceOffsetMetadata(mesh, face, distance, sign),
    }, env);
    if (!step.committed) return { committed: false, ids: [] };
    // The face moved in place keeps its id; else what the executor made, or nothing.
    const ids = step.top === undefined ? [faceId] : step.top ? [step.top.id] : [];
    return { committed: true, ids };
}

function dispatch(
    mesh: HalfEdgeMesh,
    sign: '+1' | '-1',
    env: OffsetStepEnv,
    params: OffsetParams,
    checked: CheckedOffset,
): OffsetStepOutcome {
    switch (checked.mode) {
        case 'push': {
            const { face, shear } = checked;
            return pushOne(mesh, sign, env, face, need(params.distance, 'distance', checked.mode), shear, params.sides);
        }
        case 'inset': {
            const distance = need(params.distance, 'distance', checked.mode);
            const step = frameInsetStep(mesh, { faceId: checked.face.id, distance, startState: snapshotForRestore(mesh), miters: params.miters }, env);
            return { committed: step.committed, ids: step.committed && step.face ? [step.face.id] : [] };
        }
        case 'move':
        case 'wall': {
            const { mode, faces, plans } = checked;
            const distance = need(params.distance, 'distance', mode);
            const input = { faces: plans.wall ? plans.wall.faces : faces, distance, mode, range: faceSetRange(plans, mode) };
            // One face moved past where a face or edge beside it closes up, or where its slide is no
            // solid: it goes on as a push of it does (owner decision 2026-12-23: a move, as a push,
            // keeps going past a step or a groove, the faces beside holding their planes). Flat faces
            // beside only: past a curved wall's reach a push carves the prism the face sweeps, which
            // leaves what the wall curves away from, where a move would trim the wall.
            if (mode === 'move' && faces.length === 1 && flatAllAround(mesh, faces[0])) {
                const quiet = { ...env, notify: undefined, warn: undefined };
                if (!planeMoveLimitAt(input.range, distance) && faceSetOffsetStep(mesh, input, quiet).committed) return { committed: true, ids: [faces[0].id] };
                const face = mesh.faces.get(faces[0].id);
                if (face) return pushOne(mesh, sign, inWordsOfAMove(env), face, distance, new Vector3());
            }
            const step = faceSetOffsetStep(mesh, { ...input, elsePush: faces.length === 1 }, env);
            // One face moved into its own solid (round a C-shaped part's gap): it goes on as a push of it does, joined where it arrives.
            const into = step.throughItself && mesh.faces.get(faces[0].id);
            if (into) return pushOne(mesh, sign, inWordsOfAMove(env), into, distance, new Vector3());
            // The faces stay selected: the wall keeps them, the move carries them.
            return { committed: step.committed, ids: step.committed ? step.faceIds ?? faces.map((f) => f.id) : [] };
        }
        case 'chain': {
            const { chain, plan } = checked;
            let distance = need(params.distance, 'distance', checked.mode);
            if (params.toward) {
                // The side the point is on, read off the piece nearest it.
                const p = vec(params.toward);
                let nearest = 0;
                let best = Infinity;
                for (let i = 0; i + 1 < plan.points.length; i++) {
                    const d = plan.points[i].clone().add(plan.points[i + 1]).multiplyScalar(0.5).distanceTo(p);
                    if (d < best) { best = d; nearest = i; }
                }
                const side = edgeChainOffsetDistanceTo(plan, nearest, p);
                distance = (side < 0 ? -1 : 1) * Math.abs(distance);
            }
            const step = chainOffsetStep(mesh, { vertexIds: chain.vertices.map((v) => v.id), plan, distance }, env);
            return { committed: step.committed, ids: step.committed ? [...params.edgeIds] : [] };
        }
        case 'group': {
            const step = groupOffsetStep(mesh, {
                edges: checked.edges,
                vertices: checked.vertices,
                offset: vec(need(params.vector, 'vector', checked.mode)),
            }, env);
            return { committed: step.committed, ids: step.made };
        }
        case 'ladder': {
            const offset = vec(need(params.vector, 'vector', checked.mode));
            if ('vertex' in checked) {
                const step = ladderVertexStep(mesh, { vertex: checked.vertex, offset }, env);
                return { committed: step.committed, ids: step.made };
            }
            const step = ladderEdgeStep(mesh, { he: checked.he, offset, plan: checked.plan, concentric: params.arcDistance }, env);
            return { committed: step.committed, ids: step.made ? [step.made] : [] };
        }
    }
}
