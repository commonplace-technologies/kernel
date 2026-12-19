// The model a host holds (plan: the model behind a handle, slices M2 and
// M3). A `Model` is a handle: it has no fields of its own, and the kernel
// finds the model's data, and the history its verbs commit through, from
// it through a table no host can reach (`half-edge/ModelTable.ts`). So a
// host names things in a model by id, reads them through `kernelQuery`,
// changes them through the verbs, and never depends on how the kernel
// stores them.
import type { MeshHistory } from './commands/MeshHistory';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { bind, knownModel, meshOf, storeHistory } from './half-edge/ModelTable';

/**
 * A model: any number of solids, sheets, wires and points, in one frame, Z
 * up, unitless. A handle: it holds nothing a host can read. Name the things
 * in it by id, read it with `kernelQuery(model)`, change it with the verbs,
 * and save it with `saveMesh(model)`.
 *
 * A model carries its own undo history: each verb's change is one step,
 * `undo(model)` takes the newest back and `redo(model)` puts it again. A
 * host that keeps one history for several models (a document with nested
 * definitions) passes that history to each: `new Model({ history })`.
 *
 * Every function that takes a `HalfEdgeMesh` takes a `Model` too.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export class Model {
    /**
     * A new, empty model.
     * @param options.history The history its verbs commit through, shared with other models; leave out for one of its own.
     */
    constructor(options: { readonly history?: MeshHistory } = {}) {
        const mesh = new HalfEdgeMesh();
        bind(this, mesh);
        if (options.history) storeHistory(mesh, options.history);
    }

    /** The model's id: the same for as long as the model lives, and different for every model. */
    get id(): string {
        return meshOf(this).id;
    }

    /** A copy of this model that shares nothing with it, its history included. Ids are kept. */
    clone(): Model {
        return modelOf(meshOf(this).clone());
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

