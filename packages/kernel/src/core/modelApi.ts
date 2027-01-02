// The model's own words for reading, drawing, saving and loading it (plan:
// the model behind a handle, slice M4): `query(model)`,
// `tessellate(model)`, `saveModel(model)` and `loadModel(document)`. Each
// takes or gives a `Model`; the mesh forms they replace (`kernelQuery`,
// `kernelTessellation`, `saveMesh`, `loadMesh`) leave in the removal
// release.
import { kernelQuery, type KernelQuery } from './half-edge/KernelQuery';
import { kernelTessellation, type KernelTessellation } from './half-edge/KernelTessellation';
import { loadMesh, saveMesh, type ModelDocument, type MeshEdit, type LoadOptions, type MeshLoadResult, type MeshSince } from './half-edge/MeshDocument';
import { modelOf, type Model } from './Model';
import { historyOf } from './commands/ModelHistory';
import { randomUuid } from './half-edge/EntityId';
import { meshOf, storeHistory } from './half-edge/ModelTable';
import { copyOwnTolerances, keepTolerancesInForce, scopedToModel } from './ModelTolerances';
import type { MeshHistory } from './commands/MeshHistory';
import { parseBecame } from './verbs/BecameSince';
import { say, sentences } from './messages/say';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './half-edge/HalfEdgeMesh';
import { MergeController } from './controller/MergeController';
import { planarFacesAt, refreshFlatSurface } from './controller/EraseSurgery';
import { joinCircleArcsAt } from './half-edge/JoinCircleArcs';
import { diffSavedModels, type SavedMeshForm } from './verbs/ModelDiff';
import type { VerbBecame } from './verbs/VerbBecame';

/**
 * Questions to ask of a model: its faces, edges, vertices and bodies by
 * id, their shapes, picks, measures. Every answer is a plain record; the
 * query reads the model as it is when asked, so one query serves through
 * any number of edits.
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export function query(model: Model): KernelQuery {
    return scopedToModel(meshOf(model), kernelQuery(model));
}

/**
 * The model drawn as triangles per face and polylines per edge, each with
 * its id, for a viewport. A second frame re-emits only what an edit
 * changed.
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export function tessellate(model: Model): KernelTessellation {
    return scopedToModel(meshOf(model), kernelTessellation(model));
}

/**
 * The model as a document to keep: plain JSON, ids included, which
 * `loadModel` reads back.
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export function saveModel(model: Model): ModelDocument {
    const mesh = meshOf(model);
    const history = historyOf(mesh);
    const base = history.sinceVersion(mesh);
    const since = base !== null ? history.becameSince(mesh) : null;
    return {
        ...saveMesh(model),
        version: randomUuid(),
        // Only a whole record: an edit that kept none leaves `since` out.
        ...(base !== null && since && !since.untracked ? { since: sinceOf(base, since.became, history.editsSince(mesh)) } : {}),
        ...(history.mergedAtBase(mesh) ? { merged: history.mergedAtBase(mesh)! } : {}),
    };
}

/**
 * A model read from a document `saveModel` wrote (or an older save):
 * `{ ok: true, model }`, with every id as it was saved and a history of its
 * own (or `options.history`, shared with other models); or
 * `{ ok: false, error }` saying why it did not load.
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export function loadModel(document: unknown, options?: LoadOptions & {
    /**
     * The history the loaded model's verbs commit through, shared with other models; leave out for one of its own.
     * @experimental
     */
    readonly history?: MeshHistory;
}): {
    /** The document loaded. */
    readonly ok: true;
    /** The loaded model. */
    readonly model: Model;
} | Extract<MeshLoadResult, { readonly ok: false }> {
    const { history: shared, ...read } = options ?? {};
    const loaded = loadMesh(document, read);
    if (!loaded.ok) return loaded;
    // The model keeps the tolerances the load put in force as its own, so
    // loading another model does not change them (`ModelTolerances.ts`).
    // Loaded under `'keep'`, it has none of its own, as a new model.
    if (read.tolerances !== 'keep') keepTolerancesInForce(loaded.mesh);
    if (shared) storeHistory(loaded.mesh, shared);
    // A save with a version starts the model's record of what became of
    // its ids: from the version it was copied from, when it says one,
    // else from itself.
    const d = document as Partial<ModelDocument>;
    if (typeof d.version === 'string' && d.version.length > 0) {
        const since = d.since && typeof d.since === 'object' && typeof d.since.version === 'string' ? d.since : null;
        const became = since ? parseBecame(since.became) : null;
        const history = historyOf(loaded.mesh);
        if (since && became) history.continueSince(loaded.mesh, since.version, became, parseEdits(since.edits));
        else history.continueSince(loaded.mesh, d.version, null);
        // A merge's record goes on with the saves that read from its `mine`.
        if (since && became && d.merged && typeof d.merged === 'object' && d.merged.mine === since.version) history.setMergedAtBase(loaded.mesh, d.merged);
    }
    return { ok: true, model: modelOf(loaded.mesh) };
}

/**
 * A new model holding just `entityIds` of `model`, under the ids they
 * have there: a face with its edges and corners, an edge (either half)
 * with its ends, a vertex. An edge that a line or arc left out had split
 * where it ended is whole again in the copy, as erasing that line or arc
 * leaves it; the healed edge has one of its pieces' ids. A corner named in
 * `entityIds` is kept, and the edge stays split there. `model` is left
 * unchanged. The new model has
 * a history of its own (or `options.history`, shared with other models).
 * `{ ok: false, error }` when `entityIds` is empty (`invalid-operands`)
 * or an id names nothing in `model` (`unknown-entity`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function extract(model: Model, operands: {
    /** Vertex, edge (either half) and face ids of `model`. At least one. */
    readonly entityIds: readonly string[];
}, options: {
    /**
     * The history the new model's verbs commit through, shared with other models; leave out for one of its own.
     * @experimental
     */
    readonly history?: MeshHistory;
} = {}): {
    /** The entities were extracted. */
    readonly ok: true;
    /** The new model. */
    readonly model: Model;
} | {
    /** Nothing was extracted. */
    readonly ok: false;
    /** Why not. */
    readonly error: {
        /** `invalid-operands` or `unknown-entity`. */
        readonly code: 'invalid-operands' | 'unknown-entity';
        /** The reason, in a sentence. */
        readonly message: string;
    };
} {
    const ids = operands?.entityIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== 'string')) {
        return { ok: false, error: { code: 'invalid-operands', message: sentences(say('invalid-operands#too-small', { field: 'entityIds', what: 'array', limit: 1 })) } };
    }
    const mesh = meshOf(model);
    const unknown = ids.filter((id) => !mesh.faces.has(id) && !mesh.halfEdges.has(id) && !mesh.vertices.has(id));
    if (unknown.length > 0) {
        return { ok: false, error: { code: 'unknown-entity', message: sentences(say('erase/unknown-entity', { id: unknown[0], more: unknown.length - 1 })) } };
    }
    const keep = new Set<string>();
    const edge = (h: HalfEdge) => {
        for (const x of [h, h.twin]) {
            if (!x) continue;
            keep.add(x.id);
            keep.add(x.vertex.id);
        }
    };
    for (const id of ids) {
        const face = mesh.faces.get(id);
        if (face) {
            keep.add(face.id);
            for (const h of mesh.getFaceHalfEdges(face, 'all')) edge(h);
            continue;
        }
        const h = mesh.halfEdges.get(id);
        if (h) edge(h);
        else keep.add(id);
    }
    // A copy, less what is not kept: faces first, so the edges they leave
    // are wires, then those wires and the corners left alone.
    const copy = mesh.clone();
    const drop = new Set<string>();
    for (const map of [copy.faces, copy.halfEdges, copy.vertices]) {
        for (const id of map.keys()) if (!keep.has(id)) drop.add(id);
    }
    if (drop.size > 0) copy.deleteEntities(drop);
    copyOwnTolerances(mesh, copy);
    healLeftOut(mesh, copy, drop, new Set(ids));
    if (options.history) storeHistory(copy, options.history);
    return { ok: true, model: modelOf(copy) };
}

/**
 * An edge of the copy that something left out of it (a line or arc that
 * ended on it) had split is whole again, as erasing that line or arc heals
 * it: straight or curved (kernel issue
 * https://github.com/commonplace-technologies/kernel/issues/1797). Only a
 * corner that lost an edge to the copy is read, and not one named in
 * `named`.
 */
function healLeftOut(mesh: HalfEdgeMesh, copy: HalfEdgeMesh, drop: ReadonlySet<string>, named: ReadonlySet<string>): void {
    const corners = new Set<string>();
    for (const id of drop) {
        const h = mesh.halfEdges.get(id);
        if (h && copy.vertices.has(h.vertex.id) && !named.has(h.vertex.id)) corners.add(h.vertex.id);
    }
    if (corners.size === 0) return;
    const ends = [...corners].map((id) => copy.vertices.get(id)).filter((v): v is Vertex => v !== undefined);
    // A flat face that gets its fourth edge back re-derives its quad-ruled
    // descriptor, as in any erase (ADR-003).
    const healed = new Set(ends.flatMap((v) => planarFacesAt(copy, v)));
    new MergeController(copy).mergeCollinearEdges(corners);
    joinCircleArcsAt(copy, ends);
    for (const f of healed) refreshFlatSurface(copy, f);
}

function sinceOf(version: string, became: VerbBecame, edits: readonly MeshEdit[] | null): MeshSince {
    return edits ? { version, became, edits } : { version, became };
}

/** A save's `since.edits` read back, or `null` when it has none or they are not edits. */
function parseEdits(input: unknown): MeshEdit[] | null {
    if (!Array.isArray(input)) return null;
    const out: MeshEdit[] = [];
    for (const e of input) {
        if (!e || typeof e !== 'object' || typeof (e as MeshEdit).verb !== 'string' || !('params' in e)) return null;
        const { verb, params, firstId } = e as MeshEdit;
        out.push(typeof firstId === 'string' ? { verb, params, firstId } : { verb, params });
    }
    return out;
}

/**
 * What became of the faces, edges, corners and bodies of `before` in `after`: two
 * saves of one model (`saveModel`), compared by id. A face in both that
 * changed shape is `kept`, a face only in `before` is `removed`, and one
 * only in `after` is `made`, unless `after` says what became of the ids
 * of `before` (its `since` names `before`'s version): then a new face
 * says what it came from (`split`, `merged`, `made`) and bodies have lines
 * too. Reads both; changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function diff(before: ModelDocument, after: ModelDocument): VerbBecame {
    const since = after.since && typeof before.version === 'string' && after.since.version === before.version ? parseBecame(after.since.became) : null;
    return diffSavedModels(before.mesh as SavedMeshForm, after.mesh as SavedMeshForm, since).became;
}
