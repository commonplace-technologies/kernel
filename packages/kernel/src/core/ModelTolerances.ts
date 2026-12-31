// Each model's own tolerances (deep-dive item S7, first slice: "tolerance
// should sit at the model, not the application", John, 2026-12-31).
//
// The kernel reads its tolerances from process-wide state: the weld on
// `toleranceContext` and the two ratios in `useExactTopology.ts`. A load
// puts a document's saved tolerances there, so with two models open the
// last one loaded used to set the weld for both. Now a loaded model keeps
// the tolerances that were in force when it loaded, and every verb, save,
// query and undo on it runs with them in force, then puts the previous
// ones back. A model used alone sees exactly what it saw before: its own
// tolerances are the ones already in force.
//
// A host that sets a tolerance itself (`toleranceContext.update`,
// `configureTolerances`, `resetLinear`, `armOperandFirst`) sets it for
// every model, as before: each model's own tolerances hold only until the
// next such write. A model made empty (`new Model()`) has none of its own
// and reads whatever is in force.
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { DEFAULT_TOLERANCES, toleranceContext, type WeldSettings } from './ToleranceContext';
import { getLinearRel, getPlanarityRel, hostToleranceWrites, putRels } from './half-edge/useExactTopology';

/** A model's own tolerances, and the host write count they were taken at. */
interface OwnTolerances {
    readonly weld: WeldSettings;
    readonly linearRel: number;
    readonly planarityRel: number;
    readonly writes: number;
}

const own = new WeakMap<HalfEdgeMesh, OwnTolerances>();

function inForce(): Omit<OwnTolerances, 'writes'> {
    return { weld: toleranceContext.weldSettings(), linearRel: getLinearRel(), planarityRel: getPlanarityRel() };
}

function put(t: Omit<OwnTolerances, 'writes'>): void {
    toleranceContext.putWeldSettings(t.weld);
    putRels(t.linearRel, t.planarityRel);
}

/**
 * Keep the tolerances in force now as `mesh`'s own (after a load put a
 * document's tolerances in force).
 * @internal
 */
export function keepTolerancesInForce(mesh: HalfEdgeMesh): void {
    own.set(mesh, { ...inForce(), writes: hostToleranceWrites() });
}

/**
 * Make `t` `mesh`'s own tolerances (`configureTolerances(model, …)`). A
 * `null` weld is unset: each edit welds at its operand's size.
 * @internal
 */
export function setOwnTolerances(mesh: HalfEdgeMesh, t: { readonly weld: number | null; readonly linearRatio: number; readonly planarityRatio: number }): void {
    const weld: WeldSettings = t.weld !== null
        ? { weld: t.weld, set: true, operandRatio: null }
        : { weld: DEFAULT_TOLERANCES.linearTolerance, set: false, operandRatio: toleranceContext.weldSettings().operandRatio };
    own.set(mesh, { weld, linearRel: t.linearRatio, planarityRel: t.planarityRatio, writes: hostToleranceWrites() });
}

/**
 * The tolerances in force now, as `tolerancesOf` gives a model's.
 * @internal
 */
export function tolerancesInForce(): { readonly weld: number | null; readonly linearRatio: number; readonly planarityRatio: number } {
    const t = inForce();
    return { weld: t.weld.set ? t.weld.weld : null, linearRatio: t.linearRel, planarityRatio: t.planarityRel };
}

/**
 * Give `copy` the tolerances `source` keeps as its own, if it keeps any
 * (a clone, an extract).
 * @internal
 */
export function copyOwnTolerances(source: HalfEdgeMesh, copy: HalfEdgeMesh): void {
    const t = own.get(source);
    if (t) own.set(copy, t);
}

/**
 * Whether `mesh` keeps tolerances of its own that still hold (no host
 * write since they were taken).
 * @internal
 */
export function hasOwnTolerances(mesh: HalfEdgeMesh): boolean {
    const t = own.get(mesh);
    return t !== undefined && t.writes === hostToleranceWrites();
}

/**
 * Run `fn` with `mesh`'s own tolerances in force, and the ones in force
 * before it back after, however `fn` ends. A mesh with none of its own
 * (or none still holding) runs `fn` as it is. Synchronous only: a scope
 * that awaited would hand its tolerances to whatever ran meanwhile.
 * Nests: the innermost model's tolerances hold inside it. When the host
 * sets a tolerance inside `fn`, its write stands.
 * @internal
 */
export function withModelTolerances<T>(mesh: HalfEdgeMesh | null | undefined, fn: () => T): T {
    const t = mesh ? own.get(mesh) : undefined;
    const writes = hostToleranceWrites();
    if (!t || t.writes !== writes) return fn();
    const before = inForce();
    put(t);
    try {
        return fn();
    } finally {
        if (hostToleranceWrites() === writes) put(before);
    }
}

/**
 * `target` with each method call run under `mesh`'s own tolerances (a
 * query or a tessellation a host keeps and asks later). Returned as it is
 * when `mesh` keeps none.
 * @internal
 */
export function scopedToModel<T extends object>(mesh: HalfEdgeMesh, target: T): T {
    if (!own.has(mesh)) return target;
    return new Proxy(target, {
        get(obj, key, receiver) {
            const value = Reflect.get(obj, key, receiver) as unknown;
            if (typeof value !== 'function') return value;
            return (...args: unknown[]) => withModelTolerances(mesh, () => (value as (...a: unknown[]) => unknown).apply(obj, args));
        },
    });
}

/**
 * The tolerances `mesh` works under, as plain data: its own when it keeps
 * them, else the ones in force (a verb sent to a worker carries them).
 * @internal
 */
export function tolerancesFor(mesh: HalfEdgeMesh): Omit<OwnTolerances, 'writes'> {
    return withModelTolerances(mesh, inForce);
}

/**
 * Keep `t` as `mesh`'s own tolerances (a model a worker rebuilt from
 * the page's copy).
 * @internal
 */
export function giveTolerances(mesh: HalfEdgeMesh, t: Omit<OwnTolerances, 'writes'>): void {
    own.set(mesh, { ...t, writes: hostToleranceWrites() });
}

/**
 * The tolerances `mesh` is edited under: its own while they hold, else
 * those in force. Read outside a verb, those in force are the host's;
 * inside one, the subject model's.
 * @internal
 */
export function tolerancesOf(mesh: HalfEdgeMesh): { readonly weld: number | null; readonly linearRatio: number; readonly planarityRatio: number } {
    const t = own.get(mesh);
    const held = t && t.writes === hostToleranceWrites() ? t : { ...inForce(), writes: 0 };
    return { weld: held.weld.set ? held.weld.weld : null, linearRatio: held.linearRel, planarityRatio: held.planarityRel };
}

/**
 * How `other` is coarser than the subject model of the verb running now
 * (whose tolerances are in force), for a Boolean's warning: its weld (in
 * model units, read at `extent`, the other's size, where either weld is
 * unset) is larger, or it lets a face be flat farther off its plane.
 * `null` when it is not coarser in either.
 * @internal
 */
export function coarserThanInForce(other: HalfEdgeMesh, extent: number): { readonly why: 'weld' | 'flatness'; readonly theirs: number; readonly ours: number } | null {
    const ours = inForce();
    const theirs = tolerancesOf(other);
    // An unset weld is the ratio times the operand's size (operand first):
    // both read at the other's size, so equal ratios give equal welds.
    const ourWeld = ours.weld.set ? ours.weld.weld : ours.linearRel * extent;
    const theirWeld = theirs.weld ?? theirs.linearRatio * extent;
    if (theirWeld > ourWeld) return { why: 'weld', theirs: theirWeld, ours: ourWeld };
    if (theirs.planarityRatio > ours.planarityRel) return { why: 'flatness', theirs: theirs.planarityRatio * extent, ours: ours.planarityRel * extent };
    return null;
}
