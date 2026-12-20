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
 * Two kinds of carrier:
 * - a **plane**, the carrier of one or more flat faces;
 * - a **line**, the carrier of an edge that has the same plane on both
 *   sides (a line drawn across a face) or a face on one side only (the
 *   edge of a sheet). It lies in its host plane, and its sign is the side
 *   of it within that plane.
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
 * A plane or a line carrier.
 * @internal
 */
export type Carrier = PlaneCarrier | LineCarrier;

/**
 * The carriers of one mesh, and which carrier each flat face and each
 * line edge lies on.
 * @internal
 */
export class CarrierTable {
    /** Every carrier, live and ghost, by id. */
    readonly carriers: ReadonlyMap<string, Carrier>;
    /** The plane carrier of each flat face, by face id. */
    readonly ofFace: ReadonlyMap<string, string>;
    /** The line carrier of each half-edge on one, by half-edge id (both halves of an edge). */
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
    return c.kind === 'plane'
        ? { id: c.id, kind: 'plane', normal: [...c.normal], offset: c.offset, ...(c.ghost ? { ghost: true } : {}), ...(c.into ? { into: c.into } : {}), ...(c.flip ? { flip: true } : {}), ...(c.alias ? { alias: c.alias } : {}) }
        : { id: c.id, kind: 'line', host: c.host, point: [...c.point], direction: [...c.direction], ...(c.ghost ? { ghost: true } : {}) };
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
    const cache = t.records;
    const assignment = (id: string, carrier: string): { id: string; carrier: string } => {
        let r = cache.get(id);
        if (!r || r.carrier !== carrier) cache.set(id, r = { id, carrier });
        return r;
    };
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
    json = { carriers, carrierOfFace: ofFace, carrierOfHalfEdge: ofHalfEdge };
    savedForms.set(t, json);
    return json;
}

/** Each table's saved form, built once. */
const savedForms = new WeakMap<CarrierTable, Record<string, unknown>>();
/** Each carrier's saved record, built once (carriers are values). */
const savedRecords = new WeakMap<Carrier, Record<string, unknown>>();

function recordOf(c: Carrier): Record<string, unknown> {
    let r = savedRecords.get(c);
    if (!r) savedRecords.set(c, r = carrierToRecord(c));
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
        if (!r || typeof r !== 'object' || typeof r.id !== 'string') continue;
        if (r.kind === 'plane') {
            const normal = triple(r.normal);
            if (!normal || typeof r.offset !== 'number') continue;
            carriers.set(r.id, {
                kind: 'plane', id: r.id, normal, offset: r.offset,
                ...(r.ghost === true ? { ghost: true as const } : {}),
                ...(typeof r.into === 'string' ? { into: r.into } : {}),
                ...(r.flip === true ? { flip: true as const } : {}),
                ...(typeof r.alias === 'string' ? { alias: r.alias } : {}),
            });
        } else if (r.kind === 'line') {
            const point = triple(r.point), direction = triple(r.direction);
            if (!point || !direction || typeof r.host !== 'string') continue;
            carriers.set(r.id, { kind: 'line', id: r.id, host: r.host, point, direction, ...(r.ghost === true ? { ghost: true as const } : {}) });
        }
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
        const host = t.line(c)?.host;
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
