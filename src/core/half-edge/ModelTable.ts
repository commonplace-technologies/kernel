// The table behind the model a host holds (plan: the model behind a
// handle, slices M2 and M3; the handle itself is `../Model.ts`). A `Model`
// is a handle: it has no fields of its own, and the kernel finds the
// model's data from it through a table no host can reach. So a host names
// things in a model by id, reads them through `kernelQuery`, changes them
// through the verbs, and never depends on how the kernel stores them.
//
// The table is shared by every copy of the kernel package loaded in one
// program (it hangs off `globalThis` under a registered symbol), so a model
// made by one copy is read by another, as a mesh is (`kernelOperands.ts`
// reads a mesh by its tag for the same reason).
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Model } from '../Model';

interface ModelTable {
    readonly meshes: WeakMap<object, HalfEdgeMesh>;
    readonly models: WeakMap<HalfEdgeMesh, object>;
    /** The history each model's verbs commit through (`commands/ModelHistory.ts`), when one was given or a verb has run. */
    histories?: WeakMap<HalfEdgeMesh, unknown>;
}

const TABLE_KEY = Symbol.for('@commonplace-technologies/kernel/models');

function table(): ModelTable {
    const g = globalThis as { [TABLE_KEY]?: ModelTable };
    const t = (g[TABLE_KEY] ??= { meshes: new WeakMap(), models: new WeakMap() });
    t.histories ??= new WeakMap();
    return t;
}

/**
 * Make `model` the handle of `mesh`.
 * @internal
 */
export function bind(model: object, mesh: HalfEdgeMesh): void {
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
 * The handle already made for `mesh`, if any.
 * @internal
 */
export function knownModel(mesh: HalfEdgeMesh): object | undefined {
    return table().models.get(mesh);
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

/**
 * The history a model's verbs commit through, or `undefined` when none was
 * given and no verb has run yet.
 * @internal
 */
export function storedHistory(mesh: HalfEdgeMesh): unknown {
    return table().histories?.get(mesh);
}

/**
 * Keep `history` as the one `mesh`'s verbs commit through.
 * @internal
 */
export function storeHistory(mesh: HalfEdgeMesh, history: unknown): void {
    table().histories?.set(mesh, history);
}
