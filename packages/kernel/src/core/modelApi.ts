// The model's own words for reading, drawing, saving and loading it (plan:
// the model behind a handle, slice M4): `query(model)`,
// `tessellate(model)`, `saveModel(model)` and `loadModel(document)`. Each
// takes or gives a `Model`; the mesh forms they replace (`kernelQuery`,
// `kernelTessellation`, `saveMesh`, `loadMesh`) leave in the removal
// release.
import { kernelQuery, type KernelQuery } from './half-edge/KernelQuery';
import { kernelTessellation, type KernelTessellation } from './half-edge/KernelTessellation';
import { loadMesh, saveMesh, type MeshDocument, type MeshEdit, type MeshLoadOptions, type MeshLoadResult, type MeshSince } from './half-edge/MeshDocument';
import { modelOf, type Model } from './Model';
import { historyOf } from './commands/ModelHistory';
import { randomUuid } from './half-edge/EntityId';
import { meshOf, storeHistory } from './half-edge/ModelTable';
import type { MeshHistory } from './commands/MeshHistory';
import { parseBecame } from './verbs/BecameSince';
import { diffSavedModels, type SavedMeshForm } from './verbs/ModelDiff';
import type { VerbBecame } from './verbs/VerbBecame';

/**
 * Questions to ask of a model: its faces, edges, vertices and bodies by
 * id, their shapes, picks, measures. Every answer is a plain record; the
 * query reads the model as it is when asked, so one query serves through
 * any number of edits.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function query(model: Model): KernelQuery {
    return kernelQuery(model);
}

/**
 * The model drawn as triangles per face and polylines per edge, each with
 * its id, for a viewport. A second frame re-emits only what an edit
 * changed.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function tessellate(model: Model): KernelTessellation {
    return kernelTessellation(model);
}

/**
 * The model as a document to keep: plain JSON, ids included, which
 * `loadModel` reads back.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function saveModel(model: Model): MeshDocument {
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
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadModel(document: unknown, options?: MeshLoadOptions & {
    /** The history the loaded model's verbs commit through, shared with other models; leave out for one of its own. */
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
    if (shared) storeHistory(loaded.mesh, shared);
    // A save with a version starts the model's record of what became of
    // its ids: from the version it was copied from, when it says one,
    // else from itself.
    const d = document as Partial<MeshDocument>;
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
 * What became of the faces, edges and bodies of `before` in `after`: two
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
export function diff(before: MeshDocument, after: MeshDocument): VerbBecame {
    const since = after.since && typeof before.version === 'string' && after.since.version === before.version ? parseBecame(after.since.became) : null;
    return diffSavedModels(before.mesh as SavedMeshForm, after.mesh as SavedMeshForm, since).became;
}
