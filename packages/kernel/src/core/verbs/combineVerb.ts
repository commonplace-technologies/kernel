/**
 * Booleans and a rigid move as edits on one mesh (plan 132 step 5): the
 * mesh-level counterparts of the host's Bake and Move, which act on
 * Contexts in a scene. Each is one undoable step through the host's
 * history, with the postcondition gate, or a coded refusal and the mesh
 * as it was.
 */
import { aliasSnapPending, snapAliasedFaces } from '../half-edge/AliasSnap';
import type { Matrix4 } from '../math/linear';
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion, type BooleanOptions, type BooleanResult } from '../bsp/MeshBoolean';
import { emptyRefitReport } from '../bsp/RefitReportStart';
import { editLane, editLaneOpsLoaded } from '../half-edge/EditLane';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { newEntityId } from '../half-edge/EntityId';
import type { VerbOperandIds } from './VerbBecame';
import type { Model } from '../Model';
import { meshOf } from '../half-edge/ModelTable';
import { bakeRigidTransform, isRigidTransform } from '../scene/bakeRigidTransform';
import { activeMesh, runMeshVerb, VerbOperandError, type MeshVerbContext, type VerbResult, type VerbOutcome, type VerbRunOptions, type GeneralRefusalCode } from './VerbCore';
import { COMBINE_CODES, MOVE_CODES } from './verbCodes';
import { chooseBodies, combineBodies } from './combineBodies';
import { say, sentences } from '../messages/say';
import { coarserThanInForce } from '../ModelTolerances';
import { operandExtentOf } from '../ToleranceContext';

/**
 * A Boolean edit's operand.
 * @internal
 */
export interface CombineParams {
    /**
     * The other solid. It is read, never changed. Left out, the tool is
     * `cutterBodyIds` (a difference), or the bodies of `bodyIds` are
     * joined or met with one another.
     */
    readonly other?: Model;
    /**
     * The bodies of the edited mesh the Boolean changes (`query(model).bodies()`
     * ids). Left out, every body (but the cutter bodies). Every body not
     * named is left as it was.
     */
    readonly bodyIds?: readonly string[];
    /**
     * `subtract` only: bodies of the edited mesh to cut the others with,
     * instead of `other`. Used up unless `keepCutter`.
     */
    readonly cutterBodyIds?: readonly string[];
}

/**
 * {@link CombineParams} with the option (the third argument) the verb
 * reads beside them.
 * @internal
 */
export interface CombineRun extends CombineParams {
    /**
     * Refuse with `exact-refused` where the exact engine refuses, instead
     * of running the BSP fallback (whose answer is kept only where its
     * re-fit leaves nothing faceted, since 2026-12-18). Default `false`:
     * the fallback runs. With it the result is always the exact engine's
     * (`engine: 'exact'`).
     */
    readonly exactOnly?: boolean;
    /** `subtract` with `cutterBodyIds`: leave the cutter bodies where they were. Default `false`: they are used up. */
    readonly keepCutter?: boolean;
}

/**
 * What a Boolean edit reports.
 * @internal
 */
export interface CombineValue {
    /**
     * The engine that made the result: the exact one, the BSP fallback, or
     * the BSP fallback with its curved faces re-fitted onto their surfaces
     * and the answer checked against the operands (`refitted`).
     */
    readonly engine: 'exact' | 'bsp' | 'refitted' | undefined;
    /**
     * Faces of the result that are flat facets of a curved wall the BSP
     * fallback could not put back on its surface. Zero from the exact engine,
     * and zero whenever every cut wall was re-fitted.
     */
    readonly faceted: number;
}

/** The refusal of a verb whose host has no mesh to edit (`activeMesh` threw). */
function noMesh<T>(error: unknown): Promise<VerbResult<T, GeneralRefusalCode>> {
    return Promise.resolve({
        ok: false,
        // `activeMesh` throws only this.
        error: { code: 'unsupported-geometry', message: (error as Error).message, kind: 'geometry' },
        notices: [],
        created: { vertices: [], halfEdges: [], faces: [] },
        removed: { vertices: [], halfEdges: [], faces: [] },
        became: { faces: [], halfEdges: [], vertices: [], bodies: [] },
    });
}

function combine(
    ctx: MeshVerbContext,
    name: string,
    op: (a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptions) => BooleanResult,
    params: CombineRun,
    run: VerbRunOptions | undefined,
): VerbOutcome<CombineValue, typeof COMBINE_CODES> {
    let mesh: HalfEdgeMesh;
    let other: HalfEdgeMesh | null;
    try {
        mesh = activeMesh(ctx);
        other = params.other === undefined ? null : meshOf(params.other);
    } catch (error) {
        return noMesh(error);
    }
    const scoped = params.bodyIds !== undefined || params.cutterBodyIds !== undefined;
    let taken: VerbOperandIds | null = null;
    return runMeshVerb(ctx, {
        name,
        codes: COMBINE_CODES,
        mesh,
        operands: () => taken,
        load: [loadExactBooleanEngine],
        check: () => {
            if (other === mesh) throw new VerbOperandError(say('same-operand'));
            if (other && params.cutterBodyIds !== undefined) throw new VerbOperandError(say('invalid-operands#two-tools'));
            if (!other && !scoped) throw new VerbOperandError(say('invalid-operands#no-tool'));
            if (params.keepCutter && params.cutterBodyIds === undefined) throw new VerbOperandError(say('invalid-operands#keep-cutter'));
            if (scoped) chooseBodies(mesh, params.bodyIds, params.cutterBodyIds);
        },
        mutate: (target, _checked, notify): CombineValue => {
            // The model edited governs (John, 2026-12-31): the Boolean runs
            // under its tolerances, never the other's, and says so when the
            // other was made to coarser ones (`ModelTolerances.ts`).
            const coarser = other ? coarserThanInForce(other, operandExtentOf(Array.from(other.vertices.values(), (v) => v.position))) : null;
            if (coarser) {
                const said = say('other-coarser', coarser);
                notify({ level: 'warning', code: said.code, message: sentences(said) });
            }
            // The exact engine first; where it refuses, the BSP engine with each
            // cut curved wall put back on its own surface (ADR-026 §G), as Bake asks.
            const refitReport = emptyRefitReport();
            // ADR-310 D3: a coincidence decided once stays decided: the
            // faces of each alias class go onto its plane first, in both
            // operands (the other on a copy: it is read, never changed), so
            // the answer is the same whichever is edited.
            snapAliasedFaces(target);
            const options: BooleanOptions = { exactFirst: true, exactOnly: params.exactOnly === true, refitCurvedFaces: true, refitReport };
            const ownCarriers = target.records.carriers;
            if (scoped) {
                const chosen = chooseBodies(target, params.bodyIds, params.cutterBodyIds);
                const otherTaken = other ? snappedOperand(target, other) : null;
                const made = combineBodies(target, chosen, op, options, { other: otherTaken, keepCutter: params.keepCutter === true, take: takeOperand });
                taken = made.operands;
                if (!(editLaneOpsLoaded() && editLane().cloneMeshInto(made.mesh, target))) target.fromJSON(made.mesh.toJSON());
                target.records.carriers = other ? other.records.carriers : ownCarriers;
                return { engine: made.engine, faceted: refitReport.stillFacetedCount };
            }
            if (!other) throw new VerbOperandError(say('invalid-operands#no-tool'));
            const operand = snappedOperand(target, other);
            taken = operand.ids;
            const read = operand.mesh;
            const result = op(target, read, options);
            // The Boolean's own reason is the verb's code: `empty-result`,
            // `disjoint`, `numerical-failure`, `unsupported-input`,
            // `non-manifold-result`, `invalid-solid`; `exact-refused` with `exactOnly`.
            if (!result.ok) throw new VerbOperandError(result.detail, result.reason);
            // A structural copy (the edit lane's clone), not a JSON round
            // trip; JSON only where the result
            // holds an entity under another's id.
            if (!(editLaneOpsLoaded() && editLane().cloneMeshInto(result.mesh, target))) target.fromJSON(result.mesh.toJSON());
            // The carriers of the other solid's faces that come through
            // whole, for the step's carrier sync to keep (`CarrierSync.ts`);
            // the model's own it read before the step.
            target.records.carriers = other.records.carriers;
            return { engine: result.engine?.used, faceted: refitReport.stillFacetedCount };
        },
    }, run);
}

/**
 * The other solid as {@link takeOperand} takes it in, with its faces put
 * on the alias planes (ADR-310 D3), on a copy where it would otherwise be
 * the caller's own mesh: it is read, never changed.
 */
function snappedOperand(target: HalfEdgeMesh, other: HalfEdgeMesh): { mesh: HalfEdgeMesh; ids: VerbOperandIds } {
    const operand = takeOperand(target, other);
    let read = operand.mesh;
    if (aliasSnapPending(read)) {
        if (read === other) {
            read = new HalfEdgeMesh();
            if (!(editLaneOpsLoaded() && editLane().cloneMeshInto(other, read))) read.fromJSON(other.toJSON());
        }
        snapAliasedFaces(read);
    }
    return { mesh: read, ids: operand.ids };
}

/**
 * The other solid as the Boolean takes it in, with the ids of its faces
 * and half-edges. Where it holds an id the model holds too (a copy loaded
 * from a save of the model), the Boolean runs on a copy that gives each
 * such entity a new id, and `original` maps it back: the ids in `became`
 * then name one entity each.
 */
function takeOperand(target: HalfEdgeMesh, other: HalfEdgeMesh): { mesh: HalfEdgeMesh; ids: VerbOperandIds } {
    const shared = new Map<string, string>();
    for (const map of [other.vertices, other.halfEdges, other.faces] as ReadonlyArray<ReadonlyMap<string, unknown>>) {
        for (const id of map.keys()) {
            if (target.vertices.has(id) || target.halfEdges.has(id) || target.faces.has(id)) shared.set(id, newEntityId());
        }
    }
    const idsOf = (mesh: HalfEdgeMesh, original?: ReadonlyMap<string, string>): VerbOperandIds => ({
        faces: new Set(mesh.faces.keys()),
        halfEdges: new Set(mesh.halfEdges.keys()),
        vertices: new Set(mesh.vertices.keys()),
        ...(original ? { original } : {}),
    });
    if (shared.size === 0) return { mesh: other, ids: idsOf(other) };
    const remap = (v: unknown): unknown => {
        if (typeof v === 'string') return shared.get(v) ?? v;
        if (Array.isArray(v)) return v.map(remap);
        if (v && typeof v === 'object') {
            const o: Record<string, unknown> = {};
            for (const [k, x] of Object.entries(v)) o[k] = remap(x);
            return o;
        }
        return v;
    };
    const copy = new HalfEdgeMesh();
    copy.fromJSON(remap(other.toJSON()) as ReturnType<HalfEdgeMesh['toJSON']>);
    const original = new Map<string, string>();
    for (const [id, renamed] of shared) original.set(renamed, id);
    return { mesh: copy, ids: idsOf(copy, original) };
}

/**
 * Replace the edited mesh with its union with another solid.
 * @internal
 */
export function unite(ctx: MeshVerbContext, params: CombineRun, run?: VerbRunOptions): VerbOutcome<CombineValue, typeof COMBINE_CODES> {
    return combine(ctx, 'Unite', meshUnion, params, run);
}

/**
 * Replace the edited mesh with itself less another solid.
 * @internal
 */
export function subtract(ctx: MeshVerbContext, params: CombineRun, run?: VerbRunOptions): VerbOutcome<CombineValue, typeof COMBINE_CODES> {
    return combine(ctx, 'Subtract', meshDifference, params, run);
}

/**
 * Replace the edited mesh with what it shares with another solid.
 * @internal
 */
export function intersect(ctx: MeshVerbContext, params: CombineRun, run?: VerbRunOptions): VerbOutcome<CombineValue, typeof COMBINE_CODES> {
    return combine(ctx, 'Intersect', meshIntersection, params, run);
}

/**
 * Move the whole edited mesh by a rigid transform (a rotation and a
 * translation). A scale or a mirror is refused with `not-rigid`: a scale
 * would need every radius and offset rescaled, and a mirror turns every
 * face inside out.
 * @internal
 */
export function move(ctx: MeshVerbContext, params: { matrix: Matrix4 }, run?: VerbRunOptions): VerbOutcome<undefined, typeof MOVE_CODES> {
    let mesh: HalfEdgeMesh;
    try {
        mesh = activeMesh(ctx);
    } catch (error) {
        return noMesh(error);
    }
    return runMeshVerb(ctx, {
        name: sentences(say('step.move')),
        codes: MOVE_CODES,
        mesh,
        check: () => {
            if (!isRigidTransform(params.matrix)) throw new VerbOperandError(say('not-rigid'));
        },
        mutate: (target): undefined => {
            bakeRigidTransform(target, params.matrix);
            return undefined;
        },
    }, run);
}

