/**
 * Carriers: the unbounded surfaces and lines a model's flat faces and
 * drawn lines lie on, each with an id of its own, saved with the model.
 *
 * Carrier-based naming (Rockwood, December 2026) names a face by its
 * carrier and the side of each neighboring carrier it lies on, so no
 * split or merge has to choose which piece keeps an identity: the old
 * name simply matches both pieces. This module holds the table those
 * names are read against; `CarrierSync.ts` keeps it in step with the
 * model after each edit, and `CarrierNames.ts` reads names off it.
 *
 * Four kinds of carrier:
 * - a **plane**, the carrier of one or more flat faces;
 * - a **line**, the carrier of an edge that has the same plane on both
 *   sides (a line drawn across a face) or a face on one side only (the
 *   edge of a sheet). It lies in its host plane, and its sign is the side
 *   of it within that plane;
 * - a **patch**, the carrier of one or more curved faces: their surface,
 *   by value (`CarrierPatches.ts`);
 * - a **trace**, the carrier of an edge with the same patch on both sides
 *   (a ruling the face was split along) or on one side only: a straight
 *   line in its host patch's flat parameter domain, whose sign is the
 *   side of it there.
 *
 * An edge between two faces on different planes needs no line carrier:
 * it is the meet of their two planes.
 *
 * A carrier with nothing on it is a **ghost**: kept, so that a name that
 * refers to it still resolves, until the host releases it. A carrier whose
 * faces were all merged into another carrier's face follows that carrier
 * (`into`): names on either resolve to the merged face.
 *
 * The table is a value: an edit's sync replaces it, never writes into it,
 * so the table a step began with is still whole when the step ends.
 * @internal
 */

import { faceSurfaceFromJSON, faceSurfaceToJSON, type FaceSurfaceJSON } from './FaceSurface';
import type { DomainPoint, PatchSurface } from './CarrierPatches';

/** A point or direction, as saved. */
type Triple = readonly [number, number, number];

/**
 * A plane carrier: the points `p` with `normal · p = offset`, oriented by
 * `normal` (its front is where `normal · p > offset`).
 * @internal
 */
export interface PlaneCarrier {
    readonly kind: 'plane';
    readonly id: string;
    readonly normal: Triple;
    readonly offset: number;
    /** No face lies on it. */
    readonly ghost?: true;
    /** Its faces were merged into a face on this carrier: it reads as that one. */
    readonly into?: string;
    /** With `into`: it faces the other way from the carrier it went into. */
    readonly flip?: true;
    /**
     * ADR-310: the carrier whose plane this one is held to, the eldest of
     * its alias class (that carrier's own `alias` is its own id). Absent
     * on a carrier no other coincides with.
     */
    readonly alias?: string;
}

/**
 * A line carrier: the line through `point` along `direction`, in the
 * plane of the carrier `host`.
 * @internal
 */
export interface LineCarrier {
    readonly kind: 'line';
    readonly id: string;
    readonly host: string;
    readonly point: Triple;
    readonly direction: Triple;
    /** No edge lies on it. */
    readonly ghost?: true;
}

/**
 * A patch carrier: a curved surface, by value, oriented by its normal
 * `S_u × S_v`.
 * @internal
 */
export interface PatchCarrier {
    readonly kind: 'patch';
    readonly id: string;
    readonly surface: PatchSurface;
    /** No face lies on it. */
    readonly ghost?: true;
    /** Its faces were merged into a face on this carrier: it reads as that one. */
    readonly into?: string;
}

/**
 * A trace carrier: the straight line through `a` and `b` of the unit
 * parameter domain of the patch carrier `host`, oriented from `a` to `b`
 * (its front is its left in the domain).
 * @internal
 */
export interface TraceCarrier {
    readonly kind: 'trace';
    readonly id: string;
    readonly host: string;
    readonly a: DomainPoint;
    readonly b: DomainPoint;
    /** No edge lies on it. */
    readonly ghost?: true;
}

/**
 * A plane, line, patch or trace carrier.
 * @internal
 */
export type Carrier = PlaneCarrier | LineCarrier | PatchCarrier | TraceCarrier;

/**
 * The carriers of one mesh, and which carrier each flat face and each
 * line edge lies on.
 * @internal
 */
export class CarrierTable {
    /** Every carrier, live and ghost, by id. */
    readonly carriers: ReadonlyMap<string, Carrier>;
    /** The plane or patch carrier of each face on one, by face id. */
    readonly ofFace: ReadonlyMap<string, string>;
    /** The line or trace carrier of each half-edge on one, by half-edge id (both halves of an edge). */
    readonly ofHalfEdge: ReadonlyMap<string, string>;
    /**
     * The saved assignment records by id, shared down a chain of tables
     * derived one from another, so an unchanged assignment saves as the
     * same object (`carrierTableToJSON`).
     */
    readonly records: Map<string, { id: string; carrier: string }>;
    /**
     * The order carriers were first seen in, by id, shared down a chain of
     * tables like {@link records}: ADR-310's eldest. Not saved: a loaded
     * table counts from its saved order.
     */
    readonly ages: Map<string, number>;
    /**
     * The table this one was derived from, until this one is saved: its
     * saved arrays are then built from that one's, by what changed
     * ({@link carrierTableToJSON}). Dropped once saved, so a chain of
     * tables never holds more than one generation back.
     */
    base: CarrierTable | undefined;

    constructor(
        carriers: ReadonlyMap<string, Carrier> = new Map(),
        ofFace: ReadonlyMap<string, string> = new Map(),
        ofHalfEdge: ReadonlyMap<string, string> = new Map(),
        from?: CarrierTable,
    ) {
        this.carriers = carriers;
        this.ofFace = ofFace;
        this.ofHalfEdge = ofHalfEdge;
        this.records = from && from !== NO_CARRIERS ? from.records : new Map();
        this.ages = from && from !== NO_CARRIERS ? from.ages : new Map();
        this.base = from && from !== NO_CARRIERS ? from : undefined;
    }

    /** Whether the table holds nothing. */
    get empty(): boolean {
        return this.carriers.size === 0 && this.ofFace.size === 0 && this.ofHalfEdge.size === 0;
    }

    /** The plane carrier `id`, or `undefined`. */
    plane(id: string): PlaneCarrier | undefined {
        const c = this.carriers.get(id);
        return c?.kind === 'plane' ? c : undefined;
    }

    /** The line carrier `id`, or `undefined`. */
    line(id: string): LineCarrier | undefined {
        const c = this.carriers.get(id);
        return c?.kind === 'line' ? c : undefined;
    }

    /** The patch carrier `id`, or `undefined`. */
    patch(id: string): PatchCarrier | undefined {
        const c = this.carriers.get(id);
        return c?.kind === 'patch' ? c : undefined;
    }

    /** The trace carrier `id`, or `undefined`. */
    trace(id: string): TraceCarrier | undefined {
        const c = this.carriers.get(id);
        return c?.kind === 'trace' ? c : undefined;
    }
}

/**
 * The table of a mesh that has none yet.
 * @internal
 */
export const NO_CARRIERS = new CarrierTable();

/**
 * Whether two tables hold the same carriers and the same assignments.
 * @internal
 */
export function sameCarrierTable(a: CarrierTable, b: CarrierTable): boolean {
    if (a === b) return true;
    if (a.carriers.size !== b.carriers.size || a.ofFace.size !== b.ofFace.size || a.ofHalfEdge.size !== b.ofHalfEdge.size) return false;
    for (const [k, v] of a.ofFace) if (b.ofFace.get(k) !== v) return false;
    for (const [k, v] of a.ofHalfEdge) if (b.ofHalfEdge.get(k) !== v) return false;
    for (const [k, v] of a.carriers) {
        const w = b.carriers.get(k);
        if (w === v) continue;
        if (!w || JSON.stringify(recordOf(v)) !== JSON.stringify(recordOf(w))) return false;
    }
    return true;
}

/** One carrier's saved record. */
function carrierToRecord(c: Carrier): Record<string, unknown> {
    const ghost = c.ghost ? { ghost: true } : {};
    switch (c.kind) {
        case 'plane':
            return { id: c.id, kind: 'plane', normal: [...c.normal], offset: c.offset, ...ghost, ...(c.into ? { into: c.into } : {}), ...(c.flip ? { flip: true } : {}), ...(c.alias ? { alias: c.alias } : {}) };
        case 'line':
            return { id: c.id, kind: 'line', host: c.host, point: [...c.point], direction: [...c.direction], ...ghost };
        case 'patch':
            return { id: c.id, kind: 'patch', surface: patchSurfaceToJSON(c.surface), ...ghost, ...(c.into ? { into: c.into } : {}) };
        case 'trace':
            return { id: c.id, kind: 'trace', host: c.host, a: [...c.a], b: [...c.b], ...ghost };
    }
}

/** A patch's surface as saved: its rails, as a `trimmed-rail` face saves them (`FaceSurface.ts`). */
function patchSurfaceToJSON(s: PatchSurface): unknown {
    return faceSurfaceToJSON({ kind: 'trimmed-rail', rails: s.rails, sourceKind: 'ruled' });
}

/** A patch's surface read back, or `null` when it cannot be read. */
function patchSurfaceFromJSON(data: unknown): PatchSurface | null {
    if (!data || typeof data !== 'object') return null;
    const s = faceSurfaceFromJSON(data as FaceSurfaceJSON, new Map());
    return s.kind === 'trimmed-rail' ? { kind: 'rails', rails: s.rails } : null;
}

function pair(v: unknown): DomainPoint | null {
    if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
    return [v[0], v[1]];
}

/**
 * The table's saved form: three collections of records keyed by `id`, so
 * an undo step's delta (`MeshDelta.ts`) holds only the records an edit
 * changed. Absent (`{}`) for an empty table, so a model with no carriers
 * saves as it did before carriers existed.
 * @internal
 */
export function carrierTableToJSON(t: CarrierTable): Record<string, unknown> {
    if (t.empty) return {};
    // A table is a value: its saved form is built once, and every record
    // that has not changed since the table it was derived from is the same
    // object, so a checkpoint and a diff compare references.
    let json = savedForms.get(t);
    if (json) return json;
    const base = t.base;
    t.base = undefined;
    const cache = t.records;
    const assignment = (id: string, carrier: string): { id: string; carrier: string } => {
        let r = cache.get(id);
        if (!r || r.carrier !== carrier) cache.set(id, r = { id, carrier });
        return r;
    };
    const prev = base !== undefined ? savedForms.get(base) : undefined;
    if (base !== undefined && prev !== undefined) {
        // Built from the arrays of the table this one came from, by what
        // changed: the cost of the edit, and a diff of the two reads only
        // the records replaced.
        const carriers = replaced(prev.carriers, base.carriers, t.carriers, (c) => recordOf(c));
        const ofFace = carriers && replaced(prev.carrierOfFace, base.ofFace, t.ofFace, (c, id) => assignment(id, c));
        const ofHalfEdge = ofFace && replaced(prev.carrierOfHalfEdge, base.ofHalfEdge, t.ofHalfEdge, (c, id) => assignment(id, c));
        if (carriers && ofFace && ofHalfEdge) {
            json = { carriers, carrierOfFace: ofFace, carrierOfHalfEdge: ofHalfEdge };
            savedForms.set(t, json);
            return json;
        }
    }
    const carriers: Record<string, unknown>[] = [];
    for (const c of t.carriers.values()) carriers.push(recordOf(c));
    const ofFace: { id: string; carrier: string }[] = [];
    for (const [id, c] of t.ofFace) ofFace.push(assignment(id, c));
    const ofHalfEdge: { id: string; carrier: string }[] = [];
    for (const [id, c] of t.ofHalfEdge) ofHalfEdge.push(assignment(id, c));
    // Ids no longer assigned leave the cache once it is twice the table.
    if (cache.size > 2 * (ofFace.length + ofHalfEdge.length) + 64) {
        cache.clear();
        for (const r of ofFace) cache.set(r.id, r);
        for (const r of ofHalfEdge) cache.set(r.id, r);
    }
    for (const a of [carriers, ofFace, ofHalfEdge] as { id: string }[][]) indexed(a);
    json = { carriers, carrierOfFace: ofFace, carrierOfHalfEdge: ofHalfEdge };
    savedForms.set(t, json);
    return json;
}

/*
 * The saved arrays carry the marks the journal checkpoint puts on the
 * entity arrays (`JournalCheckpoint.ts`): registered symbols, so an undo
 * step's diff (`MeshDelta.ts`) reads an array built from another by what
 * changed, and applies a step by index.
 */
const CHECKPOINT_BASE = Symbol.for('commonplace.checkpoint.base');
const CHECKPOINT_ID = Symbol.for('commonplace.checkpoint.id');
const RECORD_INDEX = Symbol.for('commonplace.records.index');
/** Carrier arrays are numbered apart from the journal's (which count up from 1). */
let nextArrayId = -1;

/** Each id's index in an array, shared by the arrays built from it with no record added, taken out or moved. */
type IdIndex = ReadonlyMap<string, number>;

/** Mark `records`, built whole, with its index by id and a number of its own. */
function indexed(records: readonly { id: string }[]): void {
    const index = new Map<string, number>();
    records.forEach((r, i) => index.set(r.id, i));
    Object.defineProperty(records, RECORD_INDEX, { value: index });
    Object.defineProperty(records, CHECKPOINT_ID, { value: nextArrayId-- });
}

/**
 * The saved array of `now` built from `prev`, the saved array of `was`:
 * `prev` with the record of each entry whose value changed replaced, and
 * marked as built from it. `null` when an entry was added, taken out or
 * moved (the array is then built whole), or `prev` carries no index.
 */
function replaced<V>(
    prev: unknown, was: ReadonlyMap<string, V>, now: ReadonlyMap<string, V>, record: (v: V, id: string) => unknown,
): unknown[] | null {
    if (!Array.isArray(prev) || was.size !== now.size || prev.length !== now.size) return null;
    const index = (prev as { [RECORD_INDEX]?: IdIndex })[RECORD_INDEX];
    const id = (prev as { [CHECKPOINT_ID]?: number })[CHECKPOINT_ID];
    if (index === undefined || id === undefined) return null;
    let out: unknown[] | null = null;
    const changed: number[] = [];
    const a = was.entries(), b = now.entries();
    for (let i = 0; i < now.size; i++) {
        const [ka, va] = a.next().value as [string, V];
        const [kb, vb] = b.next().value as [string, V];
        // `prev` stands in the order `was` iterates in, unless it was
        // adopted from an undo step's arrays (`carrierTableInPlace`) whose
        // order differs: a record put by place would then land under
        // another id.
        if (ka !== kb || (prev[i] as { id?: unknown } | undefined)?.id !== kb) return null;
        if (va === vb) continue;
        out ??= prev.slice();
        out[i] = record(vb, kb);
        changed.push(i);
    }
    if (out === null) return prev;
    Object.defineProperty(out, CHECKPOINT_BASE, { value: { baseId: id, changed, removed: [], added: 0 } });
    Object.defineProperty(out, RECORD_INDEX, { value: index });
    Object.defineProperty(out, CHECKPOINT_ID, { value: nextArrayId-- });
    return out;
}

/** Each table's saved form, built once. */
const savedForms = new WeakMap<CarrierTable, Record<string, unknown>>();
/** Each carrier's saved record, built once (carriers are values). */
const savedRecords = new WeakMap<Carrier, Record<string, unknown>>();

function recordOf(c: Carrier): Record<string, unknown> {
    let r = savedRecords.get(c);
    if (!r) {
        savedRecords.set(c, r = carrierToRecord(c));
        carrierOfRecord.set(r, c);
    }
    return r;
}

function triple(v: unknown): Triple | null {
    if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
    return [v[0], v[1], v[2]];
}

/**
 * Read a table saved by {@link carrierTableToJSON}. A record it cannot
 * read is left out; a document saved before carriers loads with none
 * (the next edit's sync gives every flat face one).
 * @internal
 */
export function carrierTableFromJSON(data: { carriers?: unknown; carrierOfFace?: unknown; carrierOfHalfEdge?: unknown }): CarrierTable {
    const carriers = new Map<string, Carrier>();
    for (const r of Array.isArray(data.carriers) ? data.carriers : []) {
        const c = carrierFromRecord(r);
        if (c) carriers.set(c.id, c);
    }
    const assignments = (v: unknown): Map<string, string> => {
        const out = new Map<string, string>();
        for (const r of Array.isArray(v) ? v : []) {
            if (r && typeof r.id === 'string' && typeof r.carrier === 'string' && carriers.has(r.carrier)) out.set(r.id, r.carrier);
        }
        return out;
    };
    return new CarrierTable(carriers, assignments(data.carrierOfFace), assignments(data.carrierOfHalfEdge));
}

/** The carrier a saved record holds (the one built it, when known), or `null` when it cannot be read. */
function carrierFromRecord(r: unknown): Carrier | null {
    if (!r || typeof r !== 'object') return null;
    const known = carrierOfRecord.get(r);
    if (known !== undefined) return known;
    const x = r as Record<string, unknown>;
    if (typeof x.id !== 'string') return null;
    if (x.kind === 'plane') {
        const normal = triple(x.normal);
        if (!normal || typeof x.offset !== 'number') return null;
        return {
            kind: 'plane', id: x.id, normal, offset: x.offset,
            ...(x.ghost === true ? { ghost: true as const } : {}),
            ...(typeof x.into === 'string' ? { into: x.into } : {}),
            ...(x.flip === true ? { flip: true as const } : {}),
            ...(typeof x.alias === 'string' ? { alias: x.alias } : {}),
        };
    }
    if (x.kind === 'line') {
        const point = triple(x.point), direction = triple(x.direction);
        if (!point || !direction || typeof x.host !== 'string') return null;
        return { kind: 'line', id: x.id, host: x.host, point, direction, ...(x.ghost === true ? { ghost: true as const } : {}) };
    }
    if (x.kind === 'patch') {
        const surface = patchSurfaceFromJSON(x.surface);
        if (!surface) return null;
        return {
            kind: 'patch', id: x.id, surface,
            ...(x.ghost === true ? { ghost: true as const } : {}),
            ...(typeof x.into === 'string' ? { into: x.into } : {}),
        };
    }
    if (x.kind === 'trace') {
        const a = pair(x.a), b = pair(x.b);
        if (!a || !b || typeof x.host !== 'string') return null;
        return { kind: 'trace', id: x.id, host: x.host, a, b, ...(x.ghost === true ? { ghost: true as const } : {}) };
    }
    return null;
}

/**
 * Each saved carrier record a table built, and the carrier it was built
 * from, so a state read back (an undo or redo written into the mesh,
 * {@link carrierTableInPlace}) finds the carrier again rather than build
 * a new one.
 */
const carrierOfRecord = new WeakMap<object, Carrier>();

/**
 * The table `data` saves, read back during an undo or redo written into
 * the mesh, whose table now is `now`. Its saved form is `data`'s own
 * arrays and records (checkpoint records are never written to), and each
 * carrier whose record is unchanged is the carrier it was, so the next
 * checkpoint, diff and check compare by reference what the step did not
 * touch. `now` itself when it already saves as `data`.
 * @internal
 */
export function carrierTableInPlace(
    now: CarrierTable,
    data: { carriers?: unknown; carrierOfFace?: unknown; carrierOfHalfEdge?: unknown },
    changes?: { readonly [K in 'carriers' | 'carrierOfFace' | 'carrierOfHalfEdge']?: SavedChanges },
): CarrierTable {
    const was = savedForms.get(now);
    if (was && was.carriers === data.carriers && was.carrierOfFace === data.carrierOfFace && was.carrierOfHalfEdge === data.carrierOfHalfEdge) return now;
    const t = (was && changes ? patched(now, changes) : null) ?? (() => {
        const read = carrierTableFromJSON(data);
        return new CarrierTable(read.carriers, read.ofFace, read.ofHalfEdge, now);
    })();
    const whole = (v: unknown, n: number): boolean => Array.isArray(v) && v.length === n;
    if (whole(data.carriers, t.carriers.size) && whole(data.carrierOfFace, t.ofFace.size) && whole(data.carrierOfHalfEdge, t.ofHalfEdge.size)) {
        // Only the records that changed need entering: the others are the
        // ones `now` saved as, already entered.
        const fresh = (key: 'carriers' | 'carrierOfFace' | 'carrierOfHalfEdge', all: unknown): Iterable<unknown> =>
            changes?.[key] && was ? changes[key]!.set.values() : all as unknown[];
        for (const r of fresh('carriers', data.carriers)) {
            const c = t.carriers.get((r as { id: string }).id);
            if (!c) continue;
            savedRecords.set(c, r as Record<string, unknown>);
            carrierOfRecord.set(r as object, c);
        }
        for (const key of ['carrierOfFace', 'carrierOfHalfEdge'] as const) {
            for (const r of fresh(key, data[key])) t.records.set((r as { id: string }).id, r as { id: string; carrier: string });
        }
        // Numbered, and indexed if the step did not keep an index, so the next table's arrays are built from these.
        for (const a of [data.carriers, data.carrierOfFace, data.carrierOfHalfEdge] as { id: string }[][]) {
            if ((a as { [CHECKPOINT_ID]?: number })[CHECKPOINT_ID] !== undefined) continue;
            if ((a as { [RECORD_INDEX]?: IdIndex })[RECORD_INDEX] === undefined) indexed(a);
            else Object.defineProperty(a, CHECKPOINT_ID, { value: nextArrayId-- });
        }
        savedForms.set(t, { carriers: data.carriers, carrierOfFace: data.carrierOfFace, carrierOfHalfEdge: data.carrierOfHalfEdge });
    }
    return t;
}

/** What changed in one saved collection, as an undo step writes it (`MeshDeltaReplay.RecordChanges`). */
interface SavedChanges {
    readonly set: ReadonlyMap<string, unknown>;
    readonly removed: ReadonlySet<string>;
    readonly reorder: boolean;
}

/**
 * `now` with `changes` written in, or `null` when they add or reorder
 * records (the saved order then has to be read whole) or hold one that
 * cannot be read.
 */
function patched(now: CarrierTable, changes: { readonly [K in 'carriers' | 'carrierOfFace' | 'carrierOfHalfEdge']?: SavedChanges }): CarrierTable | null {
    for (const c of Object.values(changes)) if (c?.reorder) return null;
    const carriers = changes.carriers ? new Map(now.carriers) : now.carriers;
    if (changes.carriers) {
        for (const id of changes.carriers.removed) (carriers as Map<string, Carrier>).delete(id);
        for (const [id, r] of changes.carriers.set) {
            if (!(carriers as Map<string, Carrier>).has(id)) return null;
            const c = carrierFromRecord(r);
            if (!c || c.id !== id) return null;
            (carriers as Map<string, Carrier>).set(id, c);
        }
    }
    const assign = (from: ReadonlyMap<string, string>, ch: SavedChanges | undefined): ReadonlyMap<string, string> | null => {
        if (!ch) return from;
        const out = new Map(from);
        for (const id of ch.removed) out.delete(id);
        for (const [id, r] of ch.set) {
            const carrier = (r as { carrier?: unknown }).carrier;
            if (!out.has(id) || typeof carrier !== 'string' || !carriers.has(carrier)) return null;
            out.set(id, carrier);
        }
        return out;
    };
    const ofFace = assign(now.ofFace, changes.carrierOfFace);
    const ofHalfEdge = assign(now.ofHalfEdge, changes.carrierOfHalfEdge);
    if (!ofFace || !ofHalfEdge) return null;
    return new CarrierTable(carriers, ofFace, ofHalfEdge, now);
}

/**
 * The table without the ghosts `ids` (every ghost when `ids` is left
 * out): the host says no name it keeps refers to them. A name that does
 * then resolves to nothing. Live carriers are never released.
 * @internal
 */
export function releaseGhostCarriers(t: CarrierTable, ids?: Iterable<string>): CarrierTable {
    const wanted = ids ? new Set(ids) : null;
    const carriers = new Map<string, Carrier>();
    let released = 0;
    for (const [id, c] of t.carriers) {
        if (c.ghost && (!wanted || wanted.has(id))) { released++; continue; }
        carriers.set(id, c);
    }
    return released === 0 ? t : new CarrierTable(carriers, t.ofFace, t.ofHalfEdge, t);
}

/**
 * The table a copy of part of a mesh carries: the assignments of the faces
 * and half-edges in `keep`, and the carriers they lie on (with the plane a
 * kept line lies in). Ghosts stay with the source, and a class whose root
 * the part leaves behind is not the part's (ADR-310 D6).
 * @internal
 */
export function carriersOfPart(t: CarrierTable, keep: ReadonlySet<string>): CarrierTable {
    if (t.empty) return t;
    const ofFace = new Map<string, string>();
    const ofHalfEdge = new Map<string, string>();
    const used = new Set<string>();
    for (const [id, c] of t.ofFace) if (keep.has(id)) { ofFace.set(id, c); used.add(c); }
    for (const [id, c] of t.ofHalfEdge) {
        if (!keep.has(id)) continue;
        ofHalfEdge.set(id, c);
        used.add(c);
        const host = t.line(c)?.host ?? t.trace(c)?.host;
        if (host !== undefined) used.add(host);
    }
    const carriers = new Map<string, Carrier>();
    for (const [id, c] of t.carriers) {
        if (!used.has(id)) continue;
        if (c.kind === 'plane' && c.alias !== undefined && !used.has(c.alias)) {
            const { alias: _gone, ...rest } = c;
            void _gone;
            carriers.set(id, rest);
        } else carriers.set(id, c);
    }
    return new CarrierTable(carriers, ofFace, ofHalfEdge);
}
