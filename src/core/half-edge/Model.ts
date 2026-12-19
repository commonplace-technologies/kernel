// The model a host holds (plan: the model behind a handle, slice M2). A
// `Model` is a handle: it has no fields of its own, and the kernel finds the
// model's data from it through a table no host can reach. So a host names
// things in a model by id, reads them through `kernelQuery`, changes them
// through the verbs, and never depends on how the kernel stores them.
//
// The table is shared by every copy of the kernel package loaded in one
// program (it hangs off `globalThis` under a registered symbol), so a model
// made by one copy is read by another, as a mesh is (`kernelOperands.ts`
// reads a mesh by its tag for the same reason).
import { HalfEdgeMesh } from './HalfEdgeMesh';

interface ModelTable {
    readonly meshes: WeakMap<object, HalfEdgeMesh>;
    readonly models: WeakMap<HalfEdgeMesh, object>;
}

const TABLE_KEY = Symbol.for('@commonplace-technologies/kernel/models');

function table(): ModelTable {
    const g = globalThis as { [TABLE_KEY]?: ModelTable };
    return (g[TABLE_KEY] ??= { meshes: new WeakMap(), models: new WeakMap() });
}

/**
 * A model: any number of solids, sheets, wires and points, in one frame, Z
 * up, unitless. A handle: it holds nothing a host can read. Name the things
 * in it by id, read it with `kernelQuery(model)`, change it with the verbs,
 * and save it with `saveMesh(model)`.
 *
 * Every function that takes a `HalfEdgeMesh` takes a `Model` too.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export class Model {
    /** A new, empty model. */
    constructor() {
        bind(this, new HalfEdgeMesh());
    }

    /** The model's id: the same for as long as the model lives, and different for every model. */
    get id(): string {
        return meshOf(this).id;
    }

    /** A copy of this model that shares nothing with it. Ids are kept. */
    clone(): Model {
        return modelOf(meshOf(this).clone());
    }
}

function bind(model: Model, mesh: HalfEdgeMesh): void {
    const t = table();
    t.meshes.set(model, mesh);
    t.models.set(mesh, model);
}

/** True for a mesh, read by its tag so a second copy of the package's class passes too. */
function isMesh(v: unknown): v is HalfEdgeMesh {
    return v instanceof HalfEdgeMesh
        || (typeof v === 'object' && v !== null && (v as { type?: unknown }).type === 'half-edge' && (v as { faces?: unknown }).faces instanceof Map);
}

/**
 * The mesh a model hides, the mesh itself when given one, or `null` for
 * anything else.
 * @internal
 */
export function meshOrNull(x: unknown): HalfEdgeMesh | null {
    if (isMesh(x)) return x;
    if (typeof x !== 'object' || x === null) return null;
    return table().meshes.get(x) ?? null;
}

/**
 * The mesh a model hides, or the mesh itself. Throws a `TypeError` for
 * anything else: a caller handed the kernel something that is not a model.
 * @internal
 */
export function meshOf(x: Model | HalfEdgeMesh): HalfEdgeMesh {
    const mesh = meshOrNull(x);
    if (!mesh) throw new TypeError('Expected a Model.');
    return mesh;
}

/**
 * The model that hides `mesh`: always the same handle for the same mesh.
 * @internal
 */
export function modelOf(mesh: HalfEdgeMesh): Model {
    const t = table();
    const known = t.models.get(mesh);
    if (known) return known as Model;
    const model = Object.create(Model.prototype) as Model;
    bind(model, mesh);
    return model;
}

/**
 * True for a model handle (not a bare mesh).
 * @internal
 */
export function isModel(x: unknown): x is Model {
    return typeof x === 'object' && x !== null && !isMesh(x) && table().meshes.has(x);
}

/**
 * `fn`, taking a model (or the mesh it hides) where it took a mesh.
 * @internal
 */
export function acceptsModel<A extends unknown[], R>(fn: (mesh: HalfEdgeMesh, ...rest: A) => R): (model: Model | HalfEdgeMesh, ...rest: A) => R {
    return (model, ...rest) => fn(meshOf(model), ...rest);
}
