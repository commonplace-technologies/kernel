/**
 * What became of each face an edit touched: the verb result's `became`.
 *
 * The places that cut, merge or build a face note it as they act
 * (`half-edge/FaceLineage.ts`); this reads those notes, with the ids the
 * edit made and removed, into one line per face. Nothing is matched
 * after the fact.
 */
import type { MeshDelta } from '../commands/MeshDelta';
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { FaceLineageLog, LineageRecords } from '../half-edge/FaceLineage';
import type { BodyChanges } from '../half-edge/BodyIndex';

/**
 * What happened to a face in one edit.
 *
 * - `kept`: the same face under the same id, with a new shape or place: pieces were cut from it, a corner of it moved, or the curve of an edge it kept whole changed.
 * - `split`: a new face, a piece cut from the face in `from`.
 * - `merged`: a face that absorbed the faces in `from` (its own id first, when it had one before).
 * - `made`: a new face built by the edit, a piece of no face; `from` names the faces it was built from, when there were any.
 * - `removed`: a face gone, with nothing that came from it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FaceBecameKind = 'kept' | 'split' | 'merged' | 'made' | 'removed';

/**
 * One face an edit touched.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceBecame {
    /** The face's id after the edit; for `removed`, the id it had. */
    readonly face: string;
    /** What happened to it. */
    readonly kind: FaceBecameKind;
    /** The ids, from before the edit, of the faces it came from. */
    readonly from: readonly string[];
    /**
     * The ids in `from` that name faces of the other solid, on the lines
     * of a Boolean (`unite`, `subtract`, `intersect`); absent otherwise.
     * An id in `from` and not here names a face of the model.
     */
    readonly fromOther?: readonly string[];
}

/**
 * One half-edge an edit touched. An edge is two half-edges, so an edge
 * cut in two has a line for each half's new piece; a host that names an
 * edge by either half finds that half here.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface HalfEdgeBecame {
    /** The half-edge's id after the edit; for `removed`, the id it had. */
    readonly halfEdge: string;
    /** What happened to it. */
    readonly kind: FaceBecameKind;
    /** The ids, from before the edit, of the half-edges it came from. */
    readonly from: readonly string[];
    /**
     * The ids in `from` that name half-edges of the other solid, on the
     * lines of a Boolean; absent otherwise.
     */
    readonly fromOther?: readonly string[];
}

/**
 * One vertex an edit touched: a corner of the model. The kinds read as
 * for a face: `kept` is a corner the edit moved, `split` a corner parted
 * from the one in `from` (where two sheets shared it), `merged` a corner
 * that two or more were welded into, `made` a new corner and `removed` one
 * gone, such as a corner that heals when the line that made it is erased.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VertexBecame {
    /** The vertex's id after the edit; for `removed`, the id it had. */
    readonly vertex: string;
    /** What happened to it. */
    readonly kind: FaceBecameKind;
    /** The ids, from before the edit, of the vertices it came from. */
    readonly from: readonly string[];
    /**
     * The ids in `from` that name vertices of the other solid, on the
     * lines of a Boolean; absent otherwise.
     */
    readonly fromOther?: readonly string[];
}

/**
 * One body an edit touched. A body is a connected piece of the model
 * (`KernelQuery.bodies()`), named by its oldest face's id (`BodyRecord.id`).
 * The kinds read as for a face:
 *
 * - `kept`: the same body, now under `body`: pieces were cut from it, or
 *   the edit removed the face that named it, and `from` holds its id
 *   before.
 * - `split`: a piece cut from the body in `from`.
 * - `merged`: a body that joined the bodies in `from` (its own id first,
 *   when it had one before).
 * - `made`: a new body, a piece of no body; `from` names the bodies its
 *   faces were built from, when there were any.
 * - `removed`: a body gone, with nothing that came from it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface BodyBecame {
    /** The body's id after the edit; for `removed`, the id it had. */
    readonly body: string;
    /** What happened to it. */
    readonly kind: FaceBecameKind;
    /** The ids, from before the edit, of the bodies it came from. */
    readonly from: readonly string[];
}

/**
 * What became of the faces, half-edges and vertices an edit touched: one
 * line each, not saved in the model. One the edit left alone has no line;
 * one it only moved or reshaped is `kept`.
 *
 * It is one edit's answer. A host that wants ancestry over many edits
 * chains the lines. The ids they name are kept: a save and a load keep
 * every id, undo gives each id back to the entity that had it, redo gives
 * back the ids the edit made, and an undone edit's ids are not drawn
 * again. A Boolean's `from` holds ids of both operands, and `fromOther`
 * says which were the other solid's. When the other solid was loaded from
 * a save of the model the two share ids, and `fromOther` is what tells
 * them apart.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VerbBecame {
    /** One line per face the edit cut, merged, made, removed, moved or reshaped. */
    readonly faces: readonly FaceBecame[];
    /** One line per half-edge the edit cut, joined, made, removed, moved or reshaped. */
    readonly halfEdges: readonly HalfEdgeBecame[];
    /** One line per vertex the edit parted, welded, made, removed or moved. */
    readonly vertices: readonly VertexBecame[];
    /**
     * One line per body the edit cut, joined, made or removed, or whose
     * id it changed. A body the edit only changed in place has no line.
     */
    readonly bodies: readonly BodyBecame[];
}

/**
 * Nothing became of anything.
 * @internal
 */
export function becameNothing(): VerbBecame {
    return { faces: [], halfEdges: [], vertices: [], bodies: [] };
}

/** Ids, by kind of entity. */
interface IdsByKind {
    readonly faces: readonly string[];
    readonly halfEdges: readonly string[];
    readonly vertices: readonly string[];
}

/**
 * The ids of the faces and half-edges an edit took in from another mesh
 * (a Boolean's other solid), as the edit saw them. `original` maps an id
 * the edit gave an entity of the other mesh, because the model held the
 * same id (a copy loaded from a save of the model), back to its own.
 * @internal
 */
export interface VerbOperandIds {
    readonly faces: ReadonlySet<string>;
    readonly halfEdges: ReadonlySet<string>;
    readonly vertices: ReadonlySet<string>;
    readonly original?: ReadonlyMap<string, string>;
    /** The entities came from the model itself (a mirrored copy): `from` names them, and no line has `fromOther`. */
    readonly sameModel?: true;
}

/**
 * What an edit wrote of the model's shape, read off its undo step's delta
 * ({@link geometryWritesOf}): the vertices it moved, and the half-edges
 * whose curve it changed. A face's surface record alone is not read: an
 * edit may describe the same surface anew (a flat side's ruled record
 * dropped when a rail is cut).
 * @internal
 */
export interface GeometryWrites {
    readonly vertices: ReadonlySet<string>;
    readonly halfEdges: ReadonlySet<string>;
}

/** Whether a record's change writes `key`. */
function writes(inner: MeshDelta, key: string): boolean {
    return key in inner.values || key in (inner.objects ?? {}) || key in inner.collections;
}

/**
 * The shape an edit wrote, read off `delta`, its undo step's change to
 * the model's saved form; `null` without one.
 * @internal
 */
export function geometryWritesOf(delta: MeshDelta | null | undefined): GeometryWrites | null {
    if (!delta) return null;
    const changed = (collection: string, keys: readonly string[]): Set<string> => {
        const out = new Set<string>();
        for (const c of delta.collections[collection]?.changes ?? []) {
            if (c.inner && keys.some((k) => writes(c.inner!, k))) out.add(c.id);
        }
        return out;
    };
    return {
        vertices: changed('vertices', ['position']),
        halfEdges: changed('halfEdges', ['curve']),
    };
}

/**
 * Read `log` into lines, for an edit of `mesh` that made the ids
 * `created` and removed `removed`. `operands` are the ids of faces and
 * half-edges the edit took in from another mesh (a Boolean's other
 * solid): they count as entities from before, so one that arrives whole
 * has no line, and a piece of one is `split` from it. Given, every line
 * says which of its sources were the other mesh's (`fromOther`).
 * `shape`, what the edit wrote of the model's shape, gives a line to each
 * face and half-edge it moved or reshaped and gave no other line: `kept`.
 *
 * An id in the log that is neither in the model before the edit nor after
 * it belonged to an entity on a scratch mesh (a Boolean's piece, a
 * re-minted id): the chain is followed through it to one the model had.
 * @internal
 */
export function readBecame(
    mesh: HalfEdgeMesh,
    log: FaceLineageLog,
    created: IdsByKind,
    removed: IdsByKind,
    operands: VerbOperandIds | null = null,
    shape: GeometryWrites | null = null,
): Omit<VerbBecame, 'bodies'> {
    // A half-edge is reshaped when an end of it moved or its curve
    // changed, and the edit gave it no other line (a cut trims the curve
    // of the half it keeps); a face, when one of its half-edges is.
    const movedHalves = new Set<string>(shape?.halfEdges ?? []);
    for (const id of shape?.vertices ?? []) {
        const v = mesh.vertices.get(id);
        if (!v) continue;
        for (const h of outgoing(v.halfEdge, mesh.halfEdges.size)) {
            movedHalves.add(h.id);
            if (h.twin) movedHalves.add(h.twin.id);
        }
    }
    const halfEdges = linesOf(log.halfEdges, (id) => mesh.halfEdges.has(id), created.halfEdges, removed.halfEdges, operands?.halfEdges, operands?.original, movedHalves, operands !== null);
    const reshapedFaces = new Set<string>();
    for (const l of halfEdges) {
        const face = l.shaped ? mesh.halfEdges.get(l.id)?.face : null;
        if (face) reshapedFaces.add(face.id);
    }
    return {
        faces: linesOf(log, (id) => mesh.faces.has(id), created.faces, removed.faces, operands?.faces, operands?.original, reshapedFaces, operands !== null)
            .map(({ id, kind, from, fromOther }): FaceBecame => (fromOther && !operands?.sameModel ? { face: id, kind, from, fromOther } : { face: id, kind, from })),
        halfEdges: halfEdges.map(({ id, kind, from, fromOther }) => (fromOther && !operands?.sameModel ? { halfEdge: id, kind, from, fromOther } : { halfEdge: id, kind, from })),
        vertices: linesOf(log.vertices, (id) => mesh.vertices.has(id), created.vertices, removed.vertices, operands?.vertices, operands?.original, new Set(shape?.vertices ?? []), operands !== null)
            .map(({ id, kind, from, fromOther }): VertexBecame => (fromOther && !operands?.sameModel ? { vertex: id, kind, from, fromOther } : { vertex: id, kind, from })),
    };
}

/** The half-edges out of the vertex `first` leaves, round its ring (at most `bound`). */
function outgoing(first: HalfEdge | null, bound: number): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (let h = first; h !== null && out.length <= bound; h = h.rotationNext) {
        out.push(h);
        if (h.rotationNext === first) break;
    }
    return out;
}

/**
 * {@link readLines}, then the reshaped entities without another line, and
 * the other mesh's ids: an entity of the other mesh the edit renamed
 * (`original`) is named by its own id in `from`, and its pieces by the new
 * ids they have in the model.
 */
function linesOf(
    log: LineageRecords,
    has: (id: string) => boolean,
    created: readonly string[],
    removed: readonly string[],
    operandIds: ReadonlySet<string> = new Set(),
    original: ReadonlyMap<string, string> = new Map(),
    reshaped: ReadonlySet<string>,
    tellOther: boolean,
): Line[] {
    const lines = readLines(log, has, created, removed, operandIds);
    const hasLine = new Set(lines.map((l) => l.id));
    const createdSet = new Set(created);
    for (const id of reshaped) {
        if (has(id) && !hasLine.has(id) && !createdSet.has(id)) lines.push({ id, kind: 'kept', from: [id], shaped: true });
    }
    for (const id of created) {
        // An entity of the other mesh that arrived whole under a new id.
        if (original.has(id) && has(id) && !hasLine.has(id)) lines.push({ id, kind: 'made', from: [id] });
    }
    if (!tellOther) return lines;
    return lines.map((l) => {
        const own = original.has(l.id) && l.kind === 'kept' ? { ...l, kind: 'split' as const } : l;
        return {
            ...own,
            from: own.from.map((f) => original.get(f) ?? f),
            fromOther: own.from.filter((f) => operandIds.has(f)).map((f) => original.get(f) ?? f),
        };
    });
}

/** `shaped`: the line is only for a move or a new shape (no cut, join or birth); internal, never in the result. */
type Line = { id: string; kind: FaceBecameKind; from: readonly string[]; fromOther?: readonly string[]; shaped?: true };

/** The lines of one kind of entity: `has` says whether the model holds an id after the edit. */
function readLines(
    log: LineageRecords,
    has: (id: string) => boolean,
    created: readonly string[],
    removed: readonly string[],
    operandIds: ReadonlySet<string>,
): Line[] {
    const made = new Set(created.filter((id) => !operandIds.has(id)));
    const gone = new Set(removed);
    const hadBefore = (id: string): boolean => gone.has(id) || operandIds.has(id) || (has(id) && !made.has(id));
    // What the model had that `id` was cut from (`id` itself when the model had it), or null.
    const rootOf = (id: string): string | null => {
        let at = id;
        for (let i = 0; i <= log.splitFrom.size; i++) {
            if (hadBefore(at)) return at;
            const up = log.splitFrom.get(at);
            if (up === undefined) return null;
            at = up;
        }
        return null;
    };
    // Who absorbed whom, by the entity that holds them now.
    const absorbedBy = new Map<string, string[]>();
    for (const [absorbed, into] of log.mergedInto) {
        let at = into;
        // One that absorbed others and was then absorbed itself passes them on.
        for (let i = 0; i <= log.mergedInto.size && !has(at); i++) {
            const next = log.mergedInto.get(at);
            if (next === undefined) break;
            at = next;
        }
        if (!has(at)) continue;
        const list = absorbedBy.get(at) ?? [];
        list.push(absorbed);
        absorbedBy.set(at, list);
    }
    const lines: Line[] = [];
    const cutFrom = new Set<string>();
    const accounted = new Set<string>();
    const roots = (ids: Iterable<string>): string[] => {
        const out: string[] = [];
        for (const id of ids) {
            const r = rootOf(id);
            if (r !== null && !out.includes(r)) out.push(r);
        }
        return out;
    };
    // Only what the edit made and what absorbed others can have a line:
    // the rest of the model is not read.
    const candidates = new Set([...absorbedBy.keys(), ...created]);
    for (const id of candidates) {
        if (!has(id)) continue;
        const isNew = made.has(id);
        const own = isNew ? rootOf(id) : id;
        const absorbed = roots(absorbedBy.get(id) ?? []).filter((r) => r !== own);
        if (absorbed.length > 0) {
            const from = own === null ? absorbed : [own, ...absorbed];
            lines.push({ id, kind: 'merged', from });
            for (const r of from) accounted.add(r);
            if (isNew && own !== null) cutFrom.add(own);
            continue;
        }
        if (!isNew) continue;
        if (own !== null) {
            lines.push({ id, kind: 'split', from: [own] });
            cutFrom.add(own);
            accounted.add(own);
            continue;
        }
        const from = roots(log.madeFrom.get(id) ?? []);
        for (const r of from) accounted.add(r);
        lines.push({ id, kind: 'made', from });
    }
    // What the model still has, with pieces cut from it, kept its id.
    const kept: Line[] = [];
    const hasLine = new Set(lines.map((l) => l.id));
    for (const id of cutFrom) {
        if (has(id) && !made.has(id) && !hasLine.has(id)) kept.push({ id, kind: 'kept', from: [id] });
    }
    for (const id of removed) {
        if (!has(id) && !accounted.has(id)) lines.push({ id, kind: 'removed', from: [] });
    }
    return [...kept, ...lines];
}

/**
 * The body lines of an edit, from what the body index saw change
 * (`BodyIndex.updateBodies`) and the edit's face lines: a body whose
 * faces were built from a face the edit removed came from that face's
 * body, so a body the edit built again under new ids is not read as one
 * removed and one made.
 * @internal
 */
export function readBodyLines(changes: BodyChanges | null, faces: readonly FaceBecame[]): BodyBecame[] {
    if (!changes) return [];
    const after = changes.after.map(({ id, from }) => ({ id, from: new Set(from) }));
    const byId = new Map(after.map((a) => [a.id, a]));
    // A body made wholly new can be the image of one that stays (a mirrored
    // copy): its faces are `made` from faces still in the model.
    const imageOf = new Map<string, Set<string>>();
    for (const line of faces) {
        const a = byId.get(changes.bodyOfFace(line.face) ?? '');
        if (!a) continue;
        for (const f of line.from) {
            // A tool's face (another solid's, or a cutter body's) does not
            // join its body to the one it cut.
            if (line.fromOther?.includes(f)) continue;
            const b = changes.removedFaces.get(f);
            if (b !== undefined) a.from.add(b);
            else if (line.kind === 'made') {
                const source = changes.bodyOfFace(f);
                if (source !== null && source !== a.id) imageOf.set(a.id, (imageOf.get(a.id) ?? new Set()).add(source));
            }
        }
    }
    const pieces = new Map<string, number>();
    for (const a of after) for (const b of a.from) pieces.set(b, (pieces.get(b) ?? 0) + 1);
    const lines: BodyBecame[] = [];
    for (const a of [...after].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))) {
        const from = [...a.from].sort();
        if (from.length === 0) {
            lines.push({ body: a.id, kind: 'made', from: [...(imageOf.get(a.id) ?? [])].sort() });
        } else if (from.length > 1) {
            lines.push({ body: a.id, kind: 'merged', from: a.from.has(a.id) ? [a.id, ...from.filter((b) => b !== a.id)] : from });
        } else {
            const [b] = from;
            if ((pieces.get(b) ?? 0) > 1) lines.push({ body: a.id, kind: a.id === b ? 'kept' : 'split', from: [b] });
            else if (a.id !== b) lines.push({ body: a.id, kind: 'kept', from: [b] });
        }
    }
    for (const b of [...changes.before].sort()) {
        if (!pieces.has(b)) lines.push({ body: b, kind: 'removed', from: [] });
    }
    return lines;
}
