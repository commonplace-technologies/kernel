// The model carries its history (plan: the model behind a handle, slice
// M3): the verb host a model makes for each verb, and `undo` and `redo` as
// verbs whose subject is the model.
import type { Model } from '../Model';
import { withModelTolerances } from '../ModelTolerances';
import { isModel, meshOf, storedHistory, storeHistory } from '../half-edge/ModelTable';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { MeshVerbContext } from '../verbs/VerbCore';
import { MeshHistory, meshVerbContext as meshHostContext, type MeshHostContext } from './MeshHistory';

/**
 * The history `mesh`'s verbs commit through: the one its model was given,
 * else one of its own, made on first use.
 * @internal
 */
export function historyOf(mesh: HalfEdgeMesh): MeshHistory {
    const known = storedHistory(mesh) as MeshHistory | undefined;
    if (known) return known;
    const made = new MeshHistory();
    storeHistory(mesh, made);
    return made;
}

/**
 * The verb host for one verb on `model`: the model is the document's root,
 * steps run on its history, and `cameraId`, when given, is the saved
 * camera a drawn entity's lineage records.
 * @internal
 */
export function modelHost(model: Model, cameraId?: string): MeshHostContext {
    const mesh = meshOf(model);
    const root = { geometry: mesh };
    const camera = cameraId === undefined ? undefined : { id: cameraId, persistence: 'saved' };
    return {
        commandManager: historyOf(mesh),
        sceneGraph: {
            root: () => root, definitionAt: () => root, activeCamera: () => camera,
        },
        activePath: [],
    };
}

/**
 * The host a verb runs in: a model's own (`modelHost`), or the edit
 * context the caller passed.
 * @internal
 */
export function verbHost(subject: MeshVerbContext | Model, cameraId?: string): MeshVerbContext {
    return isModel(subject) ? modelHost(subject, cameraId) : subject;
}

/**
 * Take back the newest change in the model's history. `false` when there
 * is nothing to undo. A history shared by several models (`new Model({
 * history })`) takes back its newest step, whichever model that changed.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function undo(model: Model): boolean {
    const mesh = meshOf(model);
    return withModelTolerances(mesh, () => historyOf(mesh).undo());
}

/**
 * Make again the change `undo` last took back. `false` when there is
 * nothing to redo; a new change clears what could be redone.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function redo(model: Model): boolean {
    const mesh = meshOf(model);
    return withModelTolerances(mesh, () => historyOf(mesh).redo());
}

/**
 * The verb host over one model (or mesh) and a `MeshHistory`. Given a
 * model and no history, it commits through the model's own, so
 * `undo(model)` takes its steps back. A verb takes the model itself as
 * its subject, so a host no longer needs this.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function meshVerbContext(model: Model | HalfEdgeMesh, history?: MeshHistory): MeshHostContext {
    const mesh = meshOf(model);
    return meshHostContext(mesh, history ?? (isModel(model) ? historyOf(mesh) : new MeshHistory()));
}
