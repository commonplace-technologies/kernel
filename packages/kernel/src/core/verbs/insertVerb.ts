/**
 * Insert another model into the edited one, moved by a rigid transform:
 * its solids, sheets, loose edges and points, as one undo step named
 * `Insert`. The other model is read, never changed. An entity whose id the
 * edited model already holds comes in under a new id (the result's
 * `became` names where each came from). What comes in is not cut against
 * what is there: solids that touch or overlap stay apart, as a moved solid
 * does; `unite` joins them.
 * @internal
 */
import { Matrix4 } from '../math/linear';
import { toMatrix4, type Matrix4Like } from '../math/Vec3Like';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { newEntityId } from '../half-edge/EntityId';
import { unshareCurveGrids } from '../half-edge/CurveGridShare';
import { meshOf } from '../half-edge/ModelTable';
import type { Model } from '../Model';
import { bakeRigidTransform, isRigidTransform } from '../scene/bakeRigidTransform';
import type { VerbOperandIds } from './VerbBecame';
import { activeMesh, runMeshVerb, VerbOperandError, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { INSERT_CODES } from './verbCodes';
import { say, sentences } from '../messages/say';

/**
 * The operands of {@link insertModel}.
 * @internal
 */
export interface InsertRun {
    /** The model to insert. It is read, never changed. */
    readonly other: Model;
    /** A rotation and a translation that place it; left out, it comes in where it is. */
    readonly matrix?: Matrix4Like;
}

/** @internal */
export type Json = Record<string, unknown>;

/** Every `id` a saved mesh's records hold, at any depth. */
function idsIn(value: unknown, out: Set<string>): Set<string> {
    if (Array.isArray(value)) for (const v of value) idsIn(v, out);
    else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
            if (k === 'id' && typeof v === 'string') out.add(v);
            else idsIn(v, out);
        }
    }
    return out;
}

/** `value` with every string `renamed` names replaced. */
function remap(value: unknown, renamed: ReadonlyMap<string, string>): unknown {
    if (typeof value === 'string') return renamed.get(value) ?? value;
    if (Array.isArray(value)) return value.map((v) => remap(v, renamed));
    if (value && typeof value === 'object') {
        const out: Json = {};
        for (const [k, v] of Object.entries(value)) out[k] = remap(v, renamed);
        return out;
    }
    return value;
}

/**
 * A saved mesh with its edge curves' shared grids put back on each edge.
 * @internal
 */
export function unshared(json: Json): Json {
    const { curveGrids: _shared, ...rest } = json;
    return { ...rest, halfEdges: unshareCurveGrids(json as { halfEdges: Json[]; curveGrids?: unknown }) };
}

/**
 * `target` and `other` as one saved mesh: each list of records joined,
 * `other`'s ids that `target` holds renamed. `original` maps each new id
 * back to the one it had in `other`.
 * @internal
 */
export function joined(target: Json, other: Json): { json: Json; original: Map<string, string> } {
    const held = idsIn(target, new Set());
    const renamed = new Map<string, string>();
    for (const id of idsIn(other, new Set())) if (held.has(id)) renamed.set(id, newEntityId());
    const theirs = renamed.size > 0 ? remap(other, renamed) as Json : other;
    const json: Json = { ...target };
    for (const [key, value] of Object.entries(theirs)) {
        const mine = json[key];
        if (!Array.isArray(value)) {
            if (mine === undefined) json[key] = value;
            continue;
        }
        json[key] = Array.isArray(mine) ? [...mine, ...value] : value;
    }
    const original = new Map<string, string>();
    for (const [id, fresh] of renamed) original.set(fresh, id);
    return { json, original };
}

/**
 * Insert `other` into the edited mesh, moved by `matrix`, as one undo step.
 * Refusals: `same-operand` (the model itself), `not-rigid` (a scale or a mirror).
 * @internal
 */
export function insertModel(ctx: MeshVerbContext, params: InsertRun, run?: VerbRunOptions): VerbOutcome<undefined, typeof INSERT_CODES> {
    const mesh = activeMesh(ctx);
    const other = meshOf(params.other);
    const matrix = params.matrix === undefined ? new Matrix4() : toMatrix4(params.matrix);
    let taken: VerbOperandIds | null = null;
    return runMeshVerb(ctx, {
        name: sentences(say('step.insert')),
        codes: INSERT_CODES,
        mesh,
        operands: () => taken,
        check: () => {
            if (other === mesh) throw new VerbOperandError(say('same-operand#insert'));
            if (!isRigidTransform(matrix)) throw new VerbOperandError(say('not-rigid#insert'));
        },
        mutate: (target): undefined => {
            // A copy of the other model, moved: it is read, never changed.
            const placed = new HalfEdgeMesh();
            placed.fromJSON(other.toJSON());
            bakeRigidTransform(placed, matrix);
            const { json, original } = joined(unshared(target.toJSON() as Json), unshared(placed.toJSON() as Json));
            target.fromJSON(json);
            const back = new Map([...original].map(([fresh, id]) => [id, fresh]));
            const ids = (map: ReadonlyMap<string, unknown>) => new Set([...map.keys()].map((id) => back.get(id) ?? id));
            taken = { faces: ids(placed.faces), halfEdges: ids(placed.halfEdges), vertices: ids(placed.vertices), ...(original.size > 0 ? { original } : {}) };
            return undefined;
        },
    }, run);
}
