/**
 * The resolved layer as entity changes.
 *
 * A gesture's resolved layer is recorded as the entities it
 * added, removed or changed: the difference between the kernel's JSON
 * before the gesture and after it. Replaying a delta never runs the
 * kernel, so a later kernel cannot change what an old gesture built. This
 * is the record MicroStation's Design History keeps, the prior art D2
 * cites.
 *
 * The JSON is the one `toJSON()` produces (`HalfEdgeMeshIO.meshToJSON`):
 * an object whose collections are arrays of records keyed by `id`
 * (`vertices`, `halfEdges`, `faces`). Any other top-level value is
 * compared whole. Nothing here knows what a vertex or a face is, so the
 * same delta serves any kernel JSON of that shape.
 *
 * Applying a delta reproduces the target JSON exactly, record order
 * included: `fromJSON` rebuilds the mesh's maps in array order, and map
 * order reaches the spatial index and every walk over the mesh. Each
 * added or removed record carries its index, and the records a gesture
 * keeps stay in the order they had, so the order costs nothing more. A
 * collection whose kept records were reordered (an id removed and added
 * again moves to the end of its map) carries both orders whole.
 *
 * Records are shared, not copied: a delta holds the very record objects
 * of the two JSON values it was taken from. Those values are never
 * mutated (`fromJSON` only reads them), so nothing aliases live state.
 */

/**
 * One record of a collection, keyed by `id`.
 * @internal
 */
export interface EntityRecord {
    readonly id: string;
    readonly [key: string]: unknown;
}

/**
 * One record's change. `before` absent: the gesture added it. `after`
 * absent: the gesture removed it. `inner` present: it changed, and
 * `inner` is the delta between its two versions (so a changed record
 * costs what changed in it, not the record twice).
 * @internal
 */
export interface EntityChange {
    readonly id: string;
    readonly before?: EntityRecord;
    readonly after?: EntityRecord;
    /** A changed record: the delta from its old version to its new one. */
    readonly inner?: MeshDelta;
    /** The record's index in the base, when it was there. */
    readonly beforeIndex?: number;
    /** The record's index in the target, when it is there. */
    readonly afterIndex?: number;
}

/**
 * The changes to one collection.
 * @internal
 */
export interface CollectionDelta {
    readonly changes: readonly EntityChange[];
    /**
     * The target's record order, present only when the kept records were
     * reordered (see the module header).
     */
    readonly order?: readonly string[];
    /** The base's record order, present whenever `order` is. */
    readonly baseOrder?: readonly string[];
}

/**
 * A top-level value that is not a collection, replaced whole.
 * @internal
 */
export interface ValueChange {
    readonly before: unknown;
    readonly after: unknown;
    /** Whether the key existed in the base / in the target. */
    readonly hadBefore: boolean;
    readonly hasAfter: boolean;
}

/**
 * The resolved layer of one gesture on one kernel.
 * @internal
 */
export interface MeshDelta {
    readonly collections: Readonly<Record<string, CollectionDelta>>;
    readonly values: Readonly<Record<string, ValueChange>>;
    /**
     * Top-level values that are objects on both sides, diffed in turn: a
     * scene's definition carries its whole mesh as one such value.
     */
    readonly objects?: Readonly<Record<string, MeshDelta>>;
}

type Json = Record<string, unknown>;

function isPlainObject(value: unknown): value is Json {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isCollection(value: unknown): value is EntityRecord[] {
    if (!Array.isArray(value)) return false;
    // A journal checkpoint's record array (`JournalCheckpoint.CHECKPOINT_ID`) is one by construction.
    if ((value as { [CHECKPOINT_ID]?: number })[CHECKPOINT_ID] !== undefined) return true;
    for (const r of value) {
        if (r === null || typeof r !== 'object' || typeof (r as { id?: unknown }).id !== 'string') return false;
    }
    return true;
}

/**
 * Structural equality over JSON values; key order is ignored.
 * @internal
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
        // NaN is not produced by toJSON; treat it as unequal like JSON would not round-trip it.
        return false;
    }
    const aArr = Array.isArray(a);
    if (aArr !== Array.isArray(b)) return false;
    if (aArr) {
        const x = a as unknown[];
        const y = b as unknown[];
        if (x.length !== y.length) return false;
        for (let i = 0; i < x.length; i++) if (!jsonEqual(x[i], y[i])) return false;
        return true;
    }
    const x = a as Json;
    const y = b as Json;
    let count = 0;
    for (const k in x) {
        if (x[k] === undefined) continue;
        count++;
        if (!jsonEqual(x[k], y[k])) return false;
    }
    for (const k in y) if (y[k] !== undefined) count--;
    return count === 0;
}

/**
 * Set by the kernel's journal checkpoint (`JournalCheckpoint.ts`,
 * `CHECKPOINT_BASE`) on a record array built from an earlier one by
 * replacing the records at `changed`, in ascending order; every other
 * record is the earlier array's own. A registered symbol: commands may
 * not import the kernel's internals.
 */
const CHECKPOINT_BASE = Symbol.for('commonplace.checkpoint.base');
/** The number the checkpoint gives each array it builds; a base is named by it, not held. */
const CHECKPOINT_ID = Symbol.for('commonplace.checkpoint.id');

interface CheckpointBase {
    readonly baseId: number | undefined;
    /** Ascending indices in `base` of the records replaced, and of those taken out. */
    readonly changed: readonly number[];
    readonly removed?: readonly number[];
}

function checkpointBase(records: unknown): CheckpointBase | undefined {
    return Array.isArray(records) ? (records as { [CHECKPOINT_BASE]?: CheckpointBase })[CHECKPOINT_BASE] : undefined;
}

/** Whether `after` was built by the checkpoint from `before` (see {@link CHECKPOINT_BASE}). */
function builtFrom(after: unknown, before: unknown): boolean {
    const baseId = checkpointBase(after)?.baseId;
    return baseId !== undefined && Array.isArray(before) && (before as { [CHECKPOINT_ID]?: number })[CHECKPOINT_ID] === baseId;
}

/**
 * Set by the journal checkpoint (`JournalCheckpoint.ts`, `RECORD_INDEX`)
 * on its record arrays, and kept here on an array made from one without
 * reordering it: each record's index by id.
 */
const RECORD_INDEX = Symbol.for('commonplace.records.index');

/** A record array's index by id, as far as it is read here (`JournalCheckpoint.RecordIndex`). */
interface IdIndex { get(id: string): number | undefined }

function recordIndex(records: unknown): IdIndex | undefined {
    return Array.isArray(records) ? (records as { [RECORD_INDEX]?: IdIndex })[RECORD_INDEX] : undefined;
}

/**
 * The record with `id` in `records`, by the array's {@link RECORD_INDEX}
 * when it has one (`undefined` when it has one and `id` is not in it), or
 * `null` when it has none.
 * @internal
 */
export function indexedRecord(records: readonly EntityRecord[], id: string): EntityRecord | undefined | null {
    const index = recordIndex(records);
    if (index === undefined) return null;
    const i = index.get(id);
    // The index may be shared with arrays built from this one by adding
    // records (`JournalCheckpoint.ts`): past this array's end, not in it.
    return i === undefined || i >= records.length || records[i].id !== id ? undefined : records[i];
}

/**
 * Where {@link diffCollection} found each record it changed in place: its
 * index in the before-state's array and in the after-state's. Kept off
 * the delta itself (deltas are saved with a gesture history, and their
 * shape does not change), so a delta built any other way has none.
 */
const innerAt = new WeakMap<EntityChange, readonly [before: number, after: number]>();

function changedInPlace(id: string, before: EntityRecord, after: EntityRecord, beforeIndex: number, afterIndex: number): EntityChange {
    const change: EntityChange = { id, inner: diffMeshJSON(before, after) };
    innerAt.set(change, [beforeIndex, afterIndex]);
    return change;
}

/**
 * The index, in the state `direction` leads to, of the record `change`
 * changes in place, when the diff that made it recorded one: a hint to be
 * checked against the record's id (the state may hold other records).
 * @internal
 */
export function innerChangeIndex(change: EntityChange, direction: 'forward' | 'inverse'): number | undefined {
    return innerAt.get(change)?.[direction === 'forward' ? 1 : 0];
}

/**
 * Whether a record taken out of `before` was appended to `after` under the
 * same id (an entity removed and entered again): a move, which the walk
 * below reads as a reorder.
 */
function movedToEnd(before: readonly EntityRecord[], after: readonly EntityRecord[], built: CheckpointBase): boolean {
    const removed = built.removed ?? [];
    const first = before.length - removed.length;
    if (removed.length === 0 || first >= after.length) return false;
    const appended = new Set<string>();
    for (let i = first; i < after.length; i++) appended.add(after[i].id);
    return removed.some((r) => appended.has(before[r].id));
}

function diffCollection(before: readonly EntityRecord[], after: readonly EntityRecord[]): CollectionDelta | null {
    const changes: EntityChange[] = [];
    const built = checkpointBase(after);
    if (built !== undefined && builtFrom(after, before) && !movedToEnd(before, after, built)) {
        // Built from `before` by replacing these records, taking those out
        // and appending the rest: no other differs. In the order the walk
        // below gives: changes in place, then records added, then removed.
        const removed = built.removed ?? [];
        let k = 0;
        for (const i of built.changed) {
            while (k < removed.length && removed[k] < i) k++;
            const j = i - k;
            if (!jsonEqual(before[i], after[j])) changes.push(changedInPlace(after[j].id, before[i], after[j], i, j));
        }
        for (let i = before.length - removed.length; i < after.length; i++) changes.push({ id: after[i].id, after: after[i], afterIndex: i });
        for (const r of removed) changes.push({ id: before[r].id, before: before[r], beforeIndex: r });
        return changes.length === 0 ? null : { changes };
    }
    // The run both share in order: no index needed, and a record the two
    // states share (a journal checkpoint's) is passed by identity.
    const n = Math.min(before.length, after.length);
    let s = 0;
    for (; s < n && before[s].id === after[s].id; s++) {
        if (!jsonEqual(before[s], after[s])) changes.push(changedInPlace(after[s].id, before[s], after[s], s, s));
    }
    if (s === before.length && s === after.length) return changes.length === 0 ? null : { changes };
    const beforeIndex = new Map<string, number>();
    for (let j = s; j < before.length; j++) beforeIndex.set(before[j].id, j);
    const afterIds = new Set<string>();
    const kept: string[] = [];
    for (let i = s; i < after.length; i++) {
        const r = after[i];
        afterIds.add(r.id);
        const j = beforeIndex.get(r.id);
        if (j === undefined) {
            changes.push({ id: r.id, after: r, afterIndex: i });
            continue;
        }
        kept.push(r.id);
        const prior = before[j];
        if (!jsonEqual(prior, r)) changes.push(changedInPlace(r.id, prior, r, j, i));
    }
    for (let j = s; j < before.length; j++) {
        if (!afterIds.has(before[j].id)) changes.push({ id: before[j].id, before: before[j], beforeIndex: j });
    }
    // The kept records must stand in `before` in the order they stand in `after`.
    let k = 0;
    let reordered = false;
    for (let j = s; j < before.length; j++) {
        if (!afterIds.has(before[j].id)) continue;
        if (before[j].id !== kept[k++]) { reordered = true; break; }
    }
    if (changes.length === 0 && !reordered) return null;
    if (!reordered) return { changes };
    return { changes, order: after.map(r => r.id), baseOrder: before.map(r => r.id) };
}

/** The collections the journal checkpoint builds. */
const isEntityKey = (key: string): boolean => key === 'vertices' || key === 'halfEdges' || key === 'faces';

/**
 * Whether every entity collection of `after` (each record array the journal
 * checkpoint builds, `JournalCheckpoint.ts`) was built from `before`'s:
 * their diff then costs what changed, not the model. Collections the model
 * keeps beside its entities (the carriers) are read whole and are not
 * asked: a caller reads the entities' changes only.
 * @internal
 */
export function diffIsLocal(before: unknown, after: unknown): boolean {
    const b = (before ?? {}) as Json;
    const a = (after ?? {}) as Json;
    let any = false;
    for (const key of Object.keys(a)) {
        if (!isCollection(a[key]) || !isEntityKey(key)) continue;
        if (!builtFrom(a[key], b[key])) return false;
        any = true;
    }
    return any;
}

/**
 * The delta that takes `before` to `after`. Both are `toJSON()` values of
 * one kernel. Returns a delta with no entries when the two are equal.
 * @internal
 */
export function diffMeshJSON(before: unknown, after: unknown): MeshDelta {
    const b = (before ?? {}) as Json;
    const a = (after ?? {}) as Json;
    const collections: Record<string, CollectionDelta> = {};
    const values: Record<string, ValueChange> = {};
    const objects: Record<string, MeshDelta> = {};
    const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
    for (const key of keys) {
        const bv = b[key];
        const av = a[key];
        const hadBefore = key in b && bv !== undefined;
        const hasAfter = key in a && av !== undefined;
        if (hadBefore && hasAfter && (builtFrom(av, bv) || (isCollection(bv) && isCollection(av)))) {
            const d = diffCollection(bv as EntityRecord[], av as EntityRecord[]);
            if (d) collections[key] = d;
        } else if (hadBefore && hasAfter && isPlainObject(bv) && isPlainObject(av)) {
            const d = diffMeshJSON(bv, av);
            if (!isEmptyMeshDelta(d)) objects[key] = d;
        } else if (hadBefore !== hasAfter || !jsonEqual(bv, av)) {
            values[key] = { before: bv, after: av, hadBefore, hasAfter };
        }
    }
    return Object.keys(objects).length > 0 ? { collections, values, objects } : { collections, values };
}

/**
 * Whether the delta changes nothing.
 * @internal
 */
export function isEmptyMeshDelta(delta: MeshDelta): boolean {
    return Object.keys(delta.collections).length === 0
        && Object.keys(delta.values).length === 0
        && Object.keys(delta.objects ?? {}).length === 0;
}

type Direction = 'forward' | 'inverse';

/**
 * Thrown when a delta is applied to JSON it was not taken from: a record
 * it expects to find (or not find) is not as the delta recorded it.
 * @internal
 */
export class MeshDeltaMismatch extends Error {
    constructor(message: string) {
        super(`MeshDelta: ${message}`);
        this.name = 'MeshDeltaMismatch';
    }
}

function applyCollection(
    base: readonly EntityRecord[],
    delta: CollectionDelta,
    direction: Direction,
    key: string,
    verify: boolean,
): EntityRecord[] {
    const index = recordIndex(base);
    if (index !== undefined && !(direction === 'forward' ? delta.order : delta.baseOrder) && delta.changes.every((c) => c.inner)) {
        // Only records changed in place: the base copied, those replaced
        // by index, and the copy keeps the base's index.
        const out = base.slice();
        for (const c of delta.changes) {
            const i = index.get(c.id);
            if (i === undefined || i >= base.length || base[i].id !== c.id) throw new MeshDeltaMismatch(`${key} ${c.id} is not present`);
            out[i] = applyMeshDelta(out[i], c.inner!, direction, { verify }) as EntityRecord;
        }
        Object.defineProperty(out, RECORD_INDEX, { value: index });
        return out;
    }
    const byId = new Map<string, EntityRecord>();
    for (const r of base) byId.set(r.id, r);
    for (const c of delta.changes) {
        const current = byId.get(c.id);
        if (c.inner) {
            if (current === undefined) throw new MeshDeltaMismatch(`${key} ${c.id} is not present`);
            byId.set(c.id, applyMeshDelta(current, c.inner, direction, { verify }) as EntityRecord);
            continue;
        }
        const from = direction === 'forward' ? c.before : c.after;
        const to = direction === 'forward' ? c.after : c.before;
        if (verify) {
            if (from === undefined ? current !== undefined : current === undefined || !jsonEqual(current, from)) {
                throw new MeshDeltaMismatch(`${key} ${c.id} is not as the delta recorded it`);
            }
        }
        if (to === undefined) byId.delete(c.id);
        else byId.set(c.id, to);
    }
    const order = direction === 'forward' ? delta.order : delta.baseOrder;
    let out: EntityRecord[];
    if (order) {
        out = [];
        for (const id of order) {
            const r = byId.get(id);
            if (r === undefined) throw new MeshDeltaMismatch(`${key} order names ${id}, which is not present`);
            out.push(r);
        }
    } else {
        // The kept records in the base's order, then each new one put at its index.
        const removed = new Set<string>();
        const inserted: { index: number; record: EntityRecord }[] = [];
        for (const c of delta.changes) {
            if (c.inner) continue;
            const from = direction === 'forward' ? c.before : c.after;
            const to = direction === 'forward' ? c.after : c.before;
            if (to === undefined) removed.add(c.id);
            else if (from === undefined) {
                const index = direction === 'forward' ? c.afterIndex : c.beforeIndex;
                if (index === undefined) throw new MeshDeltaMismatch(`${key} ${c.id} has no index`);
                inserted.push({ index, record: to });
            }
        }
        out = [];
        for (const r of base) if (!removed.has(r.id)) out.push(byId.get(r.id)!);
        inserted.sort((x, y) => x.index - y.index);
        for (const { index, record } of inserted) {
            if (index > out.length) throw new MeshDeltaMismatch(`${key} ${record.id} index ${index} is past the end`);
            out.splice(index, 0, record);
        }
    }
    if (out.length !== byId.size) throw new MeshDeltaMismatch(`${key} order does not cover every record`);
    return out;
}

/** Keys that write into an object's prototype rather than onto it. */
const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Apply `delta` to `base`, a `toJSON()` value. `forward` takes the
 * before-state to the after-state; `inverse` takes it back. Returns new
 * JSON; `base` is not modified.
 *
 * With `verify` (the default), every record the delta touches is checked
 * against what the delta recorded, and a mismatch throws
 * {@link MeshDeltaMismatch} rather than writing a mesh nobody built.
 * @internal
 */
export function applyMeshDelta(
    base: unknown,
    delta: MeshDelta,
    direction: Direction,
    options: { verify?: boolean } = {},
): Json {
    const verify = options.verify ?? true;
    const out: Json = { ...((base ?? {}) as Json) };
    // A delta names keys of a mesh payload: never one that reaches an object's prototype.
    for (const part of [delta.collections, delta.values, delta.objects ?? {}]) {
        for (const key of Object.keys(part)) {
            if (UNSAFE_KEYS.has(key)) throw new MeshDeltaMismatch(`${key} is not a key a mesh holds`);
        }
    }
    for (const [key, d] of Object.entries(delta.collections)) {
        const current = out[key];
        const records = current === undefined ? [] : current;
        if (!isCollection(records)) throw new MeshDeltaMismatch(`${key} is not a collection`);
        out[key] = applyCollection(records, d, direction, key, verify);
    }
    for (const [key, v] of Object.entries(delta.values)) {
        const fromPresent = direction === 'forward' ? v.hadBefore : v.hasAfter;
        const from = direction === 'forward' ? v.before : v.after;
        const toPresent = direction === 'forward' ? v.hasAfter : v.hadBefore;
        const to = direction === 'forward' ? v.after : v.before;
        if (verify) {
            const present = key in out && out[key] !== undefined;
            if (present !== fromPresent || (present && !jsonEqual(out[key], from))) {
                throw new MeshDeltaMismatch(`${key} is not as the delta recorded it`);
            }
        }
        if (toPresent) out[key] = to;
        else delete out[key];
    }
    for (const [key, d] of Object.entries(delta.objects ?? {})) {
        const current = out[key];
        if (!isPlainObject(current)) throw new MeshDeltaMismatch(`${key} is not an object`);
        out[key] = applyMeshDelta(current, d, direction, { verify });
    }
    return out;
}

/**
 * The delta that undoes `delta`.
 * @internal
 */
export function invertMeshDelta(delta: MeshDelta): MeshDelta {
    const collections: Record<string, CollectionDelta> = {};
    for (const [key, d] of Object.entries(delta.collections)) {
        const changes: EntityChange[] = d.changes.map(c => (c.inner
            ? { id: c.id, inner: invertMeshDelta(c.inner) }
            : {
                id: c.id,
                before: c.after,
                after: c.before,
                beforeIndex: c.afterIndex,
                afterIndex: c.beforeIndex,
            }));
        collections[key] = d.order
            ? { changes, order: d.baseOrder, baseOrder: d.order }
            : { changes };
    }
    const values: Record<string, ValueChange> = {};
    for (const [key, v] of Object.entries(delta.values)) {
        values[key] = { before: v.after, after: v.before, hadBefore: v.hasAfter, hasAfter: v.hadBefore };
    }
    if (!delta.objects) return { collections, values };
    const objects: Record<string, MeshDelta> = {};
    for (const [key, d] of Object.entries(delta.objects)) objects[key] = invertMeshDelta(d);
    return { collections, values, objects };
}

/**
 * How many records the delta carries: what it costs to keep.
 * @internal
 */
export function meshDeltaSize(delta: MeshDelta): number {
    let n = Object.keys(delta.values).length;
    for (const d of Object.values(delta.collections)) {
        for (const c of d.changes) n += c.inner ? meshDeltaSize(c.inner) : 1;
    }
    for (const d of Object.values(delta.objects ?? {})) n += meshDeltaSize(d);
    return n;
}
