/**
 * The record changes that take a mesh's checkpoint back to a snapshot it
 * stood at (ADR-120): what `JournalRestore.ts` and `LiveSpeculation.ts`
 * hand the delta replay (`replayIntoMesh`) to write back. Pure: it reads
 * two `toJSON`-shaped values and writes nothing.
 * @internal
 */
import { CHECKPOINT_BASE, checkpointId, RECORD_INDEX, type RecordIndex } from './JournalCheckpoint';
import type { RecordChanges } from './MeshDeltaReplay';
import { jsonEqual } from './RestoreInPlace';

/** What {@link CHECKPOINT_BASE} holds. */
interface CheckpointBase { readonly baseId: number; readonly changed: readonly number[]; readonly removed: readonly number[]; readonly added: number }

type Json = Record<string, unknown>;
interface IdRecord { readonly id: string }

const ENTITY_KEYS = ['vertices', 'halfEdges', 'faces'] as const;
const RECORD_KEYS = new Set(['revolutions', 'loftResamples', 'loftRails', 'sweeps', 'patchFills', 'carriers', 'carrierOfFace', 'carrierOfHalfEdge']);

/** The snapshot's records by id, per record array (built once per snapshot). */
const byIdCache = new WeakMap<readonly IdRecord[], Map<string, IdRecord>>();

function byId(records: readonly IdRecord[]): Map<string, IdRecord> {
    let m = byIdCache.get(records);
    if (!m) {
        m = new Map();
        for (const r of records) m.set(r.id, r);
        byIdCache.set(records, m);
    }
    return m;
}

/**
 * The changes that take `now` (the mesh's current checkpoint, sharing
 * every unchanged record with `snapshot`) back to `snapshot`, or `null`
 * when a top-level record differs that the replay cannot write.
 * @internal
 */
export function changesBack(now: Json, snapshot: Json): Record<string, RecordChanges> | null {
    const changes: Record<string, RecordChanges> = {};
    for (const key of ENTITY_KEYS) {
        const c = entityChangesBack(now[key] as IdRecord[], snapshot[key] as IdRecord[]);
        if (c) changes[key] = c;
    }
    const keys = new Set([...Object.keys(now), ...Object.keys(snapshot)]);
    for (const key of keys) {
        if ((ENTITY_KEYS as readonly string[]).includes(key)) continue;
        if (jsonEqual(now[key], snapshot[key])) continue;
        if (!RECORD_KEYS.has(key)) return null;
        changes[key] = { set: new Map(), removed: new Set(), reorder: false };
    }
    return changes;
}

/**
 * One collection's changes from `current` back to `target`, or `null`
 * when there are none. The checkpoint shares every unchanged record with
 * the snapshot, in its order, so the common case is a walk of the two
 * arrays side by side comparing references. Where they part, an id is
 * looked up (in the arrays' own index, `RECORD_INDEX`, when they carry
 * one) only to tell a record added since from one removed since: an
 * entity added since is at the end of the mesh's order, so the two
 * arrays are the same records but for those taken out of `target` and
 * those appended to `current`. A record found in both but out of step
 * (moved in the order) sends the rest through the lookup of every id.
 */
function entityChangesBack(current: readonly IdRecord[], target: readonly IdRecord[]): RecordChanges | null {
    const based = changesFromBase(current, target);
    if (based !== undefined) return based;
    const set = new Map<string, IdRecord>();
    let i = 0;
    const n = Math.min(current.length, target.length);
    for (; i < n; i++) {
        const r = current[i], t = target[i];
        if (r === t) continue;
        if (r.id !== t.id) break;
        if (!jsonEqual(t, r)) set.set(r.id, t);
    }
    if (i === current.length && i === target.length) {
        return set.size > 0 ? { set, removed: new Set(), reorder: false } : null;
    }
    // The orders part at `i`: an entity added, removed or moved since.
    const inTarget = idLookup(target);
    const inCurrent = idLookup(current);
    const removed = new Set<string>();
    let j = i;
    while (i < current.length && j < target.length) {
        const r = current[i], t = target[j];
        if (r === t) { i++; j++; continue; }
        if (r.id === t.id) {
            if (!jsonEqual(t, r)) set.set(r.id, t);
            i++; j++;
            continue;
        }
        if (!inTarget(r.id)) { removed.add(r.id); i++; continue; }
        if (!inCurrent(t.id)) { set.set(t.id, t); j++; continue; }
        // Both still there, out of step: moved in the order.
        return everyIdBack(current, target, i, j, set, removed);
    }
    for (; i < current.length; i++) {
        const r = current[i];
        if (inTarget(r.id)) return everyIdBack(current, target, i, j, set, removed);
        removed.add(r.id);
    }
    for (; j < target.length; j++) {
        const t = target[j];
        if (inCurrent(t.id)) return everyIdBack(current, target, i, j, set, removed);
        set.set(t.id, t);
    }
    return { set, removed, reorder: true };
}

/**
 * {@link entityChangesBack} read off how `current` was built from
 * `target` ({@link CHECKPOINT_BASE}: the indices of `target` replaced and
 * taken out, and how many records were appended), with no walk of
 * either; `undefined` when `current` was not built from `target`.
 */
function changesFromBase(current: readonly IdRecord[], target: readonly IdRecord[]): RecordChanges | null | undefined {
    const base = (current as { [CHECKPOINT_BASE]?: CheckpointBase })[CHECKPOINT_BASE];
    const id = checkpointId(target);
    if (!base || id === undefined || base.baseId !== id) return undefined;
    const set = new Map<string, IdRecord>();
    const removed = new Set<string>();
    const gone = base.removed;
    // A record replaced in place: at its index less the records taken out before it.
    let k = 0;
    for (const i of base.changed) {
        while (k < gone.length && gone[k] < i) k++;
        const t = target[i], r = current[i - k];
        if (r.id !== t.id) return undefined;
        if (r !== t && !jsonEqual(t, r)) set.set(t.id, t);
    }
    const goneById = new Map<string, IdRecord>();
    for (const g of gone) goneById.set(target[g].id, target[g]);
    for (const [gid, t] of goneById) set.set(gid, t);
    for (let a = current.length - base.added; a < current.length; a++) {
        const r = current[a];
        const t = goneById.get(r.id);
        // Taken out and appended again under its id: the same entity,
        // moved in the order; written back only if its record differs.
        if (t !== undefined) { if (jsonEqual(t, r)) set.delete(r.id); } else removed.add(r.id);
    }
    const reorder = gone.length > 0 || base.added > 0;
    return set.size > 0 || removed.size > 0 || reorder ? { set, removed, reorder } : null;
}

/** Whether a record of `records` has an id: through its `RECORD_INDEX`, else a map of it built once. */
function idLookup(records: readonly IdRecord[]): (id: string) => boolean {
    const index = (records as { [RECORD_INDEX]?: RecordIndex })[RECORD_INDEX];
    if (index) return (id) => { const k = index.get(id); return k !== undefined && records[k]?.id === id; };
    const m = byId(records);
    return (id) => m.has(id);
}

/**
 * The rest of {@link entityChangesBack} from `current[i]` and
 * `target[j]` on, every record looked up by id, onto what the walk
 * found before them.
 */
function everyIdBack(current: readonly IdRecord[], target: readonly IdRecord[], i: number, j: number,
    set: Map<string, IdRecord>, removed: Set<string>): RecordChanges {
    const targetById = byId(target);
    const present = new Set<string>();
    for (let k = i; k < current.length; k++) {
        const r = current[k];
        const t = targetById.get(r.id);
        if (t === undefined) { removed.add(r.id); continue; }
        present.add(r.id);
        if (t !== r && !jsonEqual(t, r)) set.set(r.id, t);
    }
    for (let k = j; k < target.length; k++) {
        const t = target[k];
        if (!present.has(t.id) && !set.has(t.id)) set.set(t.id, t);
    }
    return { set, removed, reorder: true };
}
