/**
 * A mesh checkpoint built from the change
 * journal (ADR-120) instead of from every entity.
 *
 * A checkpoint is the mesh's JSON (`meshToJSON`). Taken after a step, it
 * differs from the one before only in the records of the entities the
 * step wrote. {@link checkpointFrom} builds it from the one before and
 * the entities the journal saw written since: each of those is serialized
 * again, every other record is the previous checkpoint's own object. An
 * unchanged record is the same object in both, so a diff of the two can
 * skip it by identity. While no entity was added or removed the new
 * record arrays are the old ones copied with the written records
 * replaced, and say which ({@link CHECKPOINT_BASE}): the cost is a copy
 * plus what changed, with no per-entity work for the rest. Otherwise the
 * build walks the record order once.
 *
 * It is right only if the journal saw every write. An edge's curve and a
 * face's surface are never written in place (`EdgeCurveCopy.ts`), and a
 * face's inner loops changed in place are journaled (`KernelJournal`'s
 * `JournaledLoops`), so nothing is compared. `ReplayStep.checkpoint` takes it in place
 * of `toJSON` once a step has left the mesh at a token; under vitest each
 * one is compared with `toJSON` and a difference fails the test.
 * @internal
 */
import { JournaledHalfEdge } from './KernelJournal';
import { faceToRecord, halfEdgeToRecord, meshRecordsToJSON, vertexToRecord } from './HalfEdgeMeshIO';
import { overShareLimit, sharesCurveGrids } from './CurveGridShare';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';


/** One record of the mesh's JSON. */
interface IdRecord { readonly id: string }

/** The mesh's JSON, as far as this module reads it. */
interface MeshJSON {
    readonly vertices: readonly IdRecord[];
    readonly halfEdges: readonly IdRecord[];
    readonly faces: readonly IdRecord[];
}

/**
 * Ids' slots, shared by a lineage of {@link RecordIndex}es: each id is
 * given a slot once, when it is first indexed, and keeps it; `next` is
 * the next slot to give. Only ever added to, so an older index reading it
 * finds its own ids where they were.
 */
interface Slots {
    readonly ids: Map<string, number>;
    next: number;
}

/**
 * A record array's index by id, built from the index of the array it was
 * patched from in what changed (plan 070 slice 8): its ids' slots in a
 * {@link Slots} table it shares with that array, less the gaps where
 * records were removed (or another array built from the same one took
 * slots). An id's index is its slot less the width of the gaps before it.
 * Readers check the index is in range and the record there has the id.
 * @internal
 */
export class RecordIndex {
    readonly slots: Slots;
    /** The gaps' first and past-the-end slots, ascending, and the total width up to and including each. */
    readonly starts: readonly number[];
    readonly ends: readonly number[];
    readonly widths: readonly number[];
    /** Slots at or past this are not this index's. */
    readonly end: number;
    /**
     * Ids this lineage removed and then entered again (a preview puts an
     * entity back under its id): each has a slot of its own past the one
     * the shared table gives it, which an older index still reads.
     */
    readonly moved: ReadonlyMap<string, number> | null;

    constructor(slots: Slots, starts: readonly number[], ends: readonly number[], widths: readonly number[], end: number,
        moved: ReadonlyMap<string, number> | null = null) {
        this.slots = slots;
        this.starts = starts;
        this.ends = ends;
        this.widths = widths;
        this.end = end;
        this.moved = moved;
    }

    /** `id`'s slot in this index's lineage. */
    private slot(id: string): number | undefined {
        return this.moved?.get(id) ?? this.slots.ids.get(id);
    }

    /** A fresh index of `records` in their order, with slots of its own. */
    static of(records: readonly IdRecord[]): RecordIndex {
        const ids = new Map<string, number>();
        for (let i = 0; i < records.length; i++) ids.set(records[i].id, i);
        return new RecordIndex({ ids, next: records.length }, [], [], [], records.length);
    }

    get(id: string): number | undefined {
        const v = this.slot(id);
        if (v === undefined || v >= this.end) return undefined;
        let lo = 0;
        let hi = this.starts.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (this.starts[mid] <= v) lo = mid + 1; else hi = mid;
        }
        const k = lo - 1;
        if (k < 0) return v;
        if (v < this.ends[k]) return undefined;
        return v - this.widths[k];
    }

    /** The slot of the record at index `i` (its id's), for an id this index holds. */
    slotOf(id: string): number {
        return this.slot(id)!;
    }

    /**
     * The index of the array this one's array becomes with the records at
     * `removed` (ids, ascending by slot) taken out and `added` appended;
     * an added id that already has a slot (it was indexed before, so an
     * older array may still read it there) is given another in
     * {@link moved}. `null` when the index would grow too sparse or too
     * many ids have moved: the caller indexes the new array afresh.
     */
    derive(removedSlots: readonly number[], added: readonly string[], length: number): RecordIndex | null {
        const ids = this.slots.ids;
        // The slots of every id the lineage ever indexed: index afresh
        // once removed ones outnumber the live.
        if (ids.size + added.length > 2 * length + 4096) return null;
        let again = 0;
        for (const id of added) if (ids.has(id)) again++;
        if ((this.moved?.size ?? 0) + again > MAX_MOVED) return null;
        const moved = again > 0 ? new Map(this.moved ?? []) : this.moved;
        const gaps: [number, number][] = [];
        for (let k = 0; k < this.starts.length; k++) gaps.push([this.starts[k], this.ends[k]]);
        for (const v of removedSlots) gaps.push([v, v + 1]);
        // Slots another array built from this one's took: not this lineage's.
        if (this.slots.next > this.end) gaps.push([this.end, this.slots.next]);
        gaps.sort((a, b) => a[0] - b[0]);
        const starts: number[] = [];
        const ends: number[] = [];
        const widths: number[] = [];
        let width = 0;
        for (const [s, e] of gaps) {
            if (ends.length > 0 && s <= ends[ends.length - 1]) {
                const last = ends.length - 1;
                if (e > ends[last]) {
                    width += e - ends[last];
                    ends[last] = e;
                    widths[last] = width;
                }
                continue;
            }
            starts.push(s);
            ends.push(e);
            width += e - s;
            widths.push(width);
        }
        // Many gaps make every lookup slower: index afresh instead.
        if (starts.length > MAX_GAPS) return null;
        for (const id of added) {
            if (ids.has(id)) (moved as Map<string, number>).set(id, this.slots.next++);
            else ids.set(id, this.slots.next++);
        }
        return new RecordIndex(this.slots, starts, ends, widths, this.slots.next, moved);
    }
}

/** Past this many gaps an index is rebuilt (once per many edits, so the rebuild is amortized). */
const MAX_GAPS = 256;

/** Past this many ids entered again in a lineage ({@link RecordIndex.moved}), an index is rebuilt. */
const MAX_MOVED = 4096;

/**
 * What a checkpoint's record array knows of the map it was built from:
 * the map, its `shape` and `clears` then (`JournalMap`; a clear is a
 * reload, after which every entity entered anew), the insertion serial
 * then (`insertionSerial`: an entity entered since has a higher
 * `_inserted`, and stands at the end of the map's order), each id's index
 * in the array. The next array is this one with the
 * written records replaced, the removed ones taken out and the entered
 * ones appended.
 */
interface Carry {
    readonly map: ReadonlyMap<string, unknown>;
    readonly shape: number;
    readonly clears: number;
    readonly index: RecordIndex;
}

const carries = new WeakMap<readonly IdRecord[], Carry>();

/**
 * Set on a record array built from an earlier one by replacing some of
 * its records, taking some out and appending new ones after the rest:
 * `{ baseId, changed, removed, added }`, the earlier array's
 * {@link CHECKPOINT_ID}, the ascending indices in it replaced and taken
 * out, and how many records were appended. `diffMeshJSON` (`commands/MeshDelta.ts`) reads it to diff the
 * two by those alone; a registered symbol, since the kernel may not
 * import commands nor commands the kernel.
 * @internal
 */
export const CHECKPOINT_BASE: unique symbol = Symbol.for('commonplace.checkpoint.base') as never;

/**
 * Set on every record array a journaled mesh's checkpoint builds: each
 * record's index by id (a {@link RecordIndex}, read by `get`), so a reader
 * that looks records up by id (`MeshDelta.applyCollection`, the replay's
 * `touchedRecords`) need not index the array itself. A registered symbol,
 * for the reason {@link CHECKPOINT_BASE} gives.
 * @internal
 */
export const RECORD_INDEX: unique symbol = Symbol.for('commonplace.records.index') as never;

/**
 * Set on every record array a journaled mesh's checkpoint builds: a
 * number no other array has, which {@link CHECKPOINT_BASE} names its base
 * by. A registered symbol, for the reason {@link CHECKPOINT_BASE} gives.
 * @internal
 */
const CHECKPOINT_ID: unique symbol = Symbol.for('commonplace.checkpoint.id') as never;

let nextCheckpointId = 1;

/**
 * The {@link CHECKPOINT_ID} of `records`, or `undefined`.
 * @internal
 */
export function checkpointId(records: readonly unknown[]): number | undefined {
    return (records as { [CHECKPOINT_ID]?: number })[CHECKPOINT_ID];
}

function tag(records: readonly IdRecord[], index: RecordIndex): void {
    Object.defineProperty(records, RECORD_INDEX, { value: index });
    Object.defineProperty(records, CHECKPOINT_ID, { value: nextCheckpointId++ });
}

/** How one collection's records are made. */
type ToRecord<E> = (e: E) => unknown;

function shapeOf(map: ReadonlyMap<string, unknown>): number | undefined {
    return (map as { shape?: number }).shape;
}

function clearsOf(map: ReadonlyMap<string, unknown>): number {
    return (map as { clears?: number }).clears ?? 0;
}

/** When an entity last entered its map (`JournalRecord._inserted`). */
function insertedAt(e: unknown): number {
    return (e as { _inserted?: number })._inserted ?? 0;
}

/**
 * The records of `map` in its order: an entity in `dirty` serialized
 * again; any other, the
 * previous checkpoint's record. Built from the previous array by index
 * when it was built from the same map since its last reload
 * ({@link Carry}), else by a walk of the map.
 */
function records<E extends { id: string }>(
    map: ReadonlyMap<string, E>, prev: readonly IdRecord[], dirty: ReadonlySet<unknown>, toRecord: ToRecord<E>,
    since: number | undefined,
): unknown[] {
    const shape = shapeOf(map);
    const carry = carries.get(prev);
    // Entries added or removed are patched only when the caller says when
    // the mesh last stood at `prev` (`since`): an entity entered after that
    // stands at the end of the map's order.
    if (shape !== undefined && carry !== undefined && carry.map === map && carry.clears === clearsOf(map)
        && (since !== undefined || carry.shape === shape)) {
        const out = patched(map, prev, dirty, toRecord, carry, shape, since ?? Infinity);
        if (out !== null) return out;
    }
    const out = walked(map, prev, dirty, toRecord);
    if (shape !== undefined) {
        const index = RecordIndex.of(out as IdRecord[]);
        carries.set(out as IdRecord[], { map, shape, clears: clearsOf(map), index });
        tag(out as IdRecord[], index);
    }
    return out;
}

/**
 * {@link records} by index: `prev` with the written records
 * replaced, the removed ones taken out, and the entities entered since
 * appended in the order they entered (the map's). `null` if an entity is
 * not where the carry says, or the records do not come to the map's size
 * (an entry or removal the journal did not see).
 */
function patched<E extends { id: string }>(
    map: ReadonlyMap<string, E>, prev: readonly IdRecord[], dirty: ReadonlySet<unknown>, toRecord: ToRecord<E>,
    carry: Carry, shape: number, since: number,
): unknown[] | null {
    const index = carry.index;
    const replaced = new Map<number, unknown>();
    const removed = new Set<number>();
    const added: E[] = [];
    for (const d of dirty) {
        const e = d as E;
        const i = index.get(e.id);
        // Where `prev` holds this id, if it does.
        const at = i !== undefined && i < prev.length && prev[i].id === e.id ? i : -1;
        const now = map.get(e.id);
        if (now === e) {
            if (at >= 0 && insertedAt(e) <= since) {
                replaced.set(at, toRecord(e));
            } else {
                // Entered since `prev` (or entered again): at the end now.
                if (at >= 0) removed.add(at);
                added.push(e);
            }
        } else if (at >= 0) {
            // Removed from this map (or replaced under its id by another
            // entity, itself among the written). Another collection's
            // entity never shares an id with this one's.
            removed.add(at);
        }
    }
    if (prev.length - removed.size + added.length !== map.size) return null;
    const changed = [...replaced.keys()].sort((a, b) => a - b);
    const gone = [...removed].sort((a, b) => a - b);
    let out: unknown[];
    if (gone.length === 0) {
        out = prev.slice();
        for (const [i, r] of replaced) out[i] = r;
    } else {
        out = new Array(prev.length - gone.length);
        let w = 0;
        let from = 0;
        for (const g of gone) {
            for (let i = from; i < g; i++) out[w++] = prev[i];
            from = g + 1;
        }
        for (let i = from; i < prev.length; i++) out[w++] = prev[i];
        let k = 0;
        for (const i of changed) {
            while (k < gone.length && gone[k] < i) k++;
            out[i - k] = replaced.get(i);
        }
    }
    added.sort((a, b) => insertedAt(a) - insertedAt(b));
    for (const e of added) out.push(toRecord(e));
    let next = index;
    if (gone.length > 0 || added.length > 0) {
        next = index.derive(gone.map((i) => index.slotOf(prev[i].id)), added.map((e) => e.id), out.length)
            ?? RecordIndex.of(out as IdRecord[]);
    }
    carries.set(out as IdRecord[], { map: carry.map, shape, clears: carry.clears, index: next });
    // The base named by its id, not held: a chain of checkpoints each
    // holding the last would keep every array of a session alive.
    Object.defineProperty(out, CHECKPOINT_BASE, { value: { baseId: checkpointId(prev), changed, removed: gone, added: added.length } });
    tag(out as IdRecord[], next);
    return out;
}

/** {@link records} by a walk of the map beside `prev`. */
function walked<E extends { id: string }>(
    map: ReadonlyMap<string, E>, prev: readonly IdRecord[], dirty: ReadonlySet<unknown>, toRecord: ToRecord<E>,
): unknown[] {
    const out: unknown[] = [];
    let j = 0;
    for (const e of map.values()) {
        // Off step with the previous order (an entity added, removed or
        // moved since): pass the previous records the mesh no longer holds
        // clean, removed since or written (serialized again wherever they
        // now are).
        while (j < prev.length && prev[j].id !== e.id) {
            const p = map.get(prev[j].id);
            if (p !== undefined && !dirty.has(p)) break;
            j++;
        }
        if (j < prev.length && prev[j].id === e.id) {
            const record = prev[j++];
            out.push(dirty.has(e) ? toRecord(e) : record);
        } else {
            out.push(toRecord(e));
        }
    }
    return out;
}

const VERTICES: ToRecord<Vertex> = vertexToRecord;
// A half-edge's curve and trim are never written in place (a new record
// is assigned, `EdgeCurveCopy.ts`), so the journal sees every change.
const HALF_EDGES: ToRecord<HalfEdge> = halfEdgeToRecord;
// A face's surface is never written in place either (a new record is
// assigned, `EdgeCurveCopy.ts`), and its inner loops are journaled.
const FACES: ToRecord<Face> = faceToRecord;

/**
 * The checkpoint of `mesh` now, from `prev` (its checkpoint when the
 * journal was last read) and `written` (what the journal read since).
 * `since` is the insertion serial
 * (`insertionSerial`) when the journal was last read and the mesh stood
 * at `prev`; without it, a collection an entry was added to or removed
 * from is walked whole.
 *
 * `null` where the mesh's JSON writes its edge curves' surfaces once, in
 * `curveGrids` (`shareCurveGrids`, a part with large B-spline faces):
 * which surfaces it shares, and at which places, depends on every edge,
 * and a record of `prev` names its surface by its place in `prev`'s
 * table. The caller takes `toJSON` whole instead. Built as it was, the
 * checkpoint lost the table, and an undo to it read every shared surface
 * as missing (ABC 00068663, ABC 0007 00070148).
 * @internal
 */
export function checkpointFrom(mesh: HalfEdgeMesh, prev: unknown, written: readonly unknown[], since?: number): unknown {
    if (sharesCurveGrids(prev)) return null;
    const before = prev as MeshJSON;
    const dirty = new Set<unknown>();
    for (const e of written) {
        dirty.add(e);
        // A half-edge's record reads its twin's `next` (the derived ring).
        if (e instanceof JournaledHalfEdge && e.twin) dirty.add(e.twin);
    }
    const halfEdges = records(mesh.halfEdges, before.halfEdges, dirty, HALF_EDGES, since);
    // A surface written by value only grows the total where a written
    // edge carries one; then see whether `toJSON` would share them now.
    if (written.some(isGridCarrier) && overShareLimit(halfEdges as Record<string, unknown>[])) return null;
    return {
        vertices: records(mesh.vertices, before.vertices, dirty, VERTICES, since),
        halfEdges,
        faces: records(mesh.faces, before.faces, dirty, FACES, since),
        ...meshRecordsToJSON(mesh),
    };
}

/** Whether `e` is a half-edge whose curve carries a surface by value. */
function isGridCarrier(e: unknown): boolean {
    return e instanceof JournaledHalfEdge && e.curve.type === 'patch-intersection' && e.curve.surfaces.some((s) => 'grid' in s);
}


/**
 * The mesh stands exactly at `token` (a whole load just put it there, or
 * the caller took it whole): give each of its record arrays the carry a
 * build would have left, so the next checkpoint is patched from it by
 * index instead of walked. A carry still current (same map, no clear
 * since) is kept; one a clear invalidated (a whole load makes new
 * entities in the token's order) keeps its index and re-reads the map.
 * @internal
 */
export function adoptLoaded(mesh: HalfEdgeMesh, token: unknown): void {
    const json = token as Partial<MeshJSON> | null;
    if (json === null || typeof json !== 'object') return;
    adoptRecords(mesh.vertices, json.vertices);
    adoptRecords(mesh.halfEdges, json.halfEdges);
    adoptRecords(mesh.faces, json.faces);
}

function adoptRecords<E extends { id: string }>(map: ReadonlyMap<string, E>, records: readonly IdRecord[] | undefined): void {
    if (!Array.isArray(records) || records.length !== map.size) return;
    const shape = shapeOf(map);
    if (shape === undefined) return;
    const clears = clearsOf(map);
    const carry = carries.get(records);
    if (carry === undefined || carry.map !== map || carry.clears === clears) return;
    carries.set(records, { map, shape, clears, index: carry.index });
}
