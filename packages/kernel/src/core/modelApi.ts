// The model's own words for reading, drawing, saving and loading it (plan:
// the model behind a handle, slice M4): `query(model)`,
// `tessellate(model)`, `saveModel(model)` and `loadModel(document)`. Each
// takes or gives a `Model`; the mesh forms they replace (`kernelQuery`,
// `kernelTessellation`, `saveMesh`, `loadMesh`) leave in the removal
// release.
import { kernelQuery, type KernelQuery } from './half-edge/KernelQuery';
import { kernelTessellation, type KernelTessellation } from './half-edge/KernelTessellation';
import { loadMesh, saveMesh, type MeshDocument, type MeshLoadOptions, type MeshLoadResult } from './half-edge/MeshDocument';
import { modelOf, type Model } from './Model';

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
    return saveMesh(model);
}

/**
 * A model read from a document `saveModel` wrote (or an older save):
 * `{ ok: true, model }`, with every id as it was saved and a history of its
 * own; or `{ ok: false, error }` saying why it did not load.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadModel(document: unknown, options?: MeshLoadOptions): {
    /** The document loaded. */
    readonly ok: true;
    /** The loaded model. */
    readonly model: Model;
} | Extract<MeshLoadResult, { readonly ok: false }> {
    const loaded = loadMesh(document, options);
    return loaded.ok ? { ok: true, model: modelOf(loaded.mesh) } : loaded;
}
