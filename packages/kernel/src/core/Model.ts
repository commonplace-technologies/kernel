// The model a host holds (plan: the model behind a handle, slices M2 and
// M3). A `Model` is a handle: it has no fields of its own, and the kernel
// finds the model's data, and the history its verbs commit through, from
// it through a table no host can reach (`half-edge/ModelTable.ts`). So a
// host names things in a model by id, reads them through `query`,
// changes them through the verbs, and never depends on how the kernel
// stores them.
import type { MeshHistory } from './commands/MeshHistory';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { bind, knownModel, meshOf, storeHistory } from './half-edge/ModelTable';
import { copyOwnTolerances } from './ModelTolerances';

/**
 * A model: any number of solids, sheets, wires and points, in one frame, Z
 * up, unitless. A handle: it holds nothing a host can read. Name the things
 * in it by id, read it with `query(model)`, change it with the verbs,
 * and save it with `saveModel(model)`.
 *
 * A model carries its own undo history: each verb's change is one step,
 * `undo(model)` takes the newest back and `redo(model)` puts it again. A
 * host that keeps one history for several models (a document with nested
 * definitions) passes that history to each: `new Model({ history })`,
 * `model.clone({ history })` or `loadModel(document, { history })`. Each
 * model's saves still say what became of its own ids.
 *
 * @since 2026-Q4
 * @stability stable
 * @public
 */
export class Model {
    /**
     * A new, empty model.
     * @param options.history The history its verbs commit through, shared with other models; leave out for one of its own.
     */
    constructor(options: {
        /**
         * The history its verbs commit through, shared with other models; leave out for one of its own.
         * @experimental
         */
        readonly history?: MeshHistory;
    } = {}) {
        const mesh = new HalfEdgeMesh();
        bind(this, mesh);
        if (options.history) storeHistory(mesh, options.history);
    }

    /** The model's id: the same for as long as the model lives, and different for every model. */
    get id(): string {
        return meshOf(this).id;
    }

    /** A copy of this model that shares nothing with it but `options.history`, when given. Ids are kept. */
    clone(options: {
        /**
         * The history the copy's verbs commit through, shared with other models; leave out for one of its own.
         * @experimental
         */
        readonly history?: MeshHistory;
    } = {}): Model {
        const copy = meshOf(this).clone();
        copyOwnTolerances(meshOf(this), copy);
        if (options.history) storeHistory(copy, options.history);
        return modelOf(copy);
    }
}

/**
 * The model that hides `mesh`: always the same handle for the same mesh.
 * @internal
 */
export function modelOf(mesh: HalfEdgeMesh): Model {
    const known = knownModel(mesh);
    if (known) return known as Model;
    const model = Object.create(Model.prototype) as Model;
    bind(model, mesh);
    return model;
}

