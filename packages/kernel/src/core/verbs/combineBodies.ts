/**
 * A Boolean on chosen bodies of the edited mesh: the subject is the bodies
 * `bodyIds` names (by default every body but the cutter), the tool another
 * mesh or, for a difference, bodies of the same mesh (`cutterBodyIds`).
 * Every other body is left as it was, ids and all, and the cutter bodies
 * are used up unless `keepCutter` keeps them. One undo step, as for a
 * Boolean on the whole mesh.
 *
 * The named bodies are copied out of the mesh with their ids, the Boolean
 * runs on the copies, and its answer is put back beside the bodies it did
 * not read. A cutter taken from the mesh enters the Boolean under new ids
 * that map back to its own (`original`), as another mesh's would: its
 * faces' pieces then say which cutter face they came from (`fromOther`),
 * and the cutter body is not read as joining the body it cuts.
 * @internal
 */
import type { BooleanOptions, BooleanResult } from '../bsp/MeshBoolean';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshUnionOfParts } from '../half-edge/DisjointShells';
import { kernelQuery, type BodyRecord } from '../half-edge/KernelQuery';
import type { VerbOperandIds } from './VerbBecame';
import { VerbOperandError } from './VerbCore';
import { say } from '../messages/say';

/**
 * A Boolean of two meshes, as `MeshBoolean` runs it.
 * @internal
 */
export type BooleanOp = (a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptions) => BooleanResult;

/**
 * The bodies a Boolean on chosen bodies reads.
 * @internal
 */
export interface ChosenBodies {
    /** The bodies the Boolean changes. */
    readonly subject: readonly BodyRecord[];
    /** The cutter bodies of the same mesh (a difference only). */
    readonly cutter: readonly BodyRecord[];
}

/**
 * The bodies `bodyIds` and `cutterBodyIds` name in `mesh`, checked: each
 * id names a body (`unknown-body`), no body is named as both
 * (`same-operand`), and there is a subject to change.
 * @internal
 */
export function chooseBodies(mesh: HalfEdgeMesh, bodyIds: readonly string[] | undefined, cutterBodyIds: readonly string[] | undefined): ChosenBodies {
    const bodies = kernelQuery(mesh).bodies();
    const byId = new Map(bodies.map((b) => [b.id as string, b]));
    const pick = (ids: readonly string[]): BodyRecord[] => [...new Set(ids)].map((id) => {
        const body = byId.get(id);
        if (!body) throw new VerbOperandError(say('unknown-body', { id }), 'unknown-body');
        return body;
    });
    const cutter = cutterBodyIds ? pick(cutterBodyIds) : [];
    const cutterIds = new Set(cutter.map((b) => b.id as string));
    if (bodyIds?.some((id) => cutterIds.has(id))) throw new VerbOperandError(say('same-operand#bodies'), 'same-operand');
    const subject = bodyIds ? pick(bodyIds) : bodies.filter((b) => !cutterIds.has(b.id) && b.faceIds.length > 0);
    if (subject.length === 0) throw new VerbOperandError(say('invalid-operands#no-subject'));
    return { subject, cutter };
}

/** The entity ids of `bodies`: faces, both halves of each edge, vertices. */
function entityIds(mesh: HalfEdgeMesh, bodies: readonly BodyRecord[]): Set<string> {
    const ids = new Set<string>();
    for (const b of bodies) {
        for (const id of b.faceIds) ids.add(id);
        for (const id of b.vertexIds) ids.add(id);
        for (const id of b.edgeIds) {
            ids.add(id);
            const twin = mesh.halfEdges.get(id)?.twin;
            if (twin) ids.add(twin.id);
        }
    }
    return ids;
}

/** A copy of `mesh`, ids kept, holding only `bodies` (`keep`) or all but them. */
function partOf(mesh: HalfEdgeMesh, bodies: readonly BodyRecord[], keep: boolean): HalfEdgeMesh {
    const named = entityIds(mesh, bodies);
    const copy = mesh.clone();
    const drop = new Set<string>();
    for (const map of [copy.faces, copy.halfEdges, copy.vertices] as ReadonlyArray<ReadonlyMap<string, unknown>>) {
        for (const id of map.keys()) if (named.has(id) !== keep) drop.add(id);
    }
    if (drop.size > 0) copy.deleteEntities(drop);
    return copy;
}

/**
 * What {@link combineBodies} made: the mesh to write in place of the
 * edited one, the engine that answered, and the tool's ids for `became`.
 * @internal
 */
export interface CombinedBodies {
    readonly mesh: HalfEdgeMesh;
    readonly engine: 'exact' | 'bsp' | 'refitted' | undefined;
    readonly operands: VerbOperandIds | null;
}

/**
 * The tool's copy, under ids the edited mesh does not hold, with the ids
 * of `became`: `takeOperand` in `combineVerb.ts`.
 * @internal
 */
export type TakeOperand = (target: HalfEdgeMesh, tool: HalfEdgeMesh) => { mesh: HalfEdgeMesh; ids: VerbOperandIds };

/**
 * The Boolean `op` on the chosen bodies of `target`, with the tool
 * `other` (another mesh, already taken in) or the cutter bodies. With
 * neither (a union or an intersection of the subject bodies alone), the
 * bodies are joined or met one after another, in the order named.
 * Throws the Boolean's refusal as a {@link VerbOperandError}.
 * @internal
 */
export function combineBodies(
    target: HalfEdgeMesh,
    chosen: ChosenBodies,
    op: BooleanOp,
    options: BooleanOptions,
    tool: { readonly other: { mesh: HalfEdgeMesh; ids: VerbOperandIds } | null; readonly keepCutter: boolean; readonly take: TakeOperand },
): CombinedBodies {
    const engines: Array<'exact' | 'bsp' | 'refitted' | undefined> = [];
    const run = (a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh => {
        const result = op(a, b, options);
        if (!result.ok) throw new VerbOperandError(result.detail, result.reason);
        engines.push(result.engine?.used);
        return result.mesh;
    };
    let answer: HalfEdgeMesh;
    let operands: VerbOperandIds | null = null;
    if (tool.other) {
        answer = run(partOf(target, chosen.subject, true), tool.other.mesh);
        operands = tool.other.ids;
    } else if (chosen.cutter.length > 0) {
        const taken = tool.take(target, partOf(target, chosen.cutter, true));
        answer = run(partOf(target, chosen.subject, true), taken.mesh);
        operands = taken.ids;
    } else {
        if (chosen.subject.length < 2) throw new VerbOperandError(say('invalid-operands#one-body'));
        answer = partOf(target, [chosen.subject[0]], true);
        for (const body of chosen.subject.slice(1)) answer = run(answer, partOf(target, [body], true));
    }
    const used = tool.keepCutter ? chosen.subject : [...chosen.subject, ...chosen.cutter];
    const rest = partOf(target, used, false);
    return { mesh: meshUnionOfParts(rest, [answer]), engine: engineOf(engines), operands };
}

/** The engine of a run of Booleans: the BSP engine if any step took it, then a re-fit, else the exact engine. */
function engineOf(engines: ReadonlyArray<'exact' | 'bsp' | 'refitted' | undefined>): 'exact' | 'bsp' | 'refitted' | undefined {
    if (engines.includes('bsp')) return 'bsp';
    if (engines.includes('refitted')) return 'refitted';
    return engines.includes('exact') ? 'exact' : engines[0];
}
