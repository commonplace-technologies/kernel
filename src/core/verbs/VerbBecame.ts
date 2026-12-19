/**
 * What became of each face an edit touched: the verb result's `became`.
 *
 * The places that cut, merge or build a face note it as they act
 * (`half-edge/FaceLineage.ts`); this reads those notes, with the ids the
 * edit made and removed, into one line per face. Nothing is matched
 * after the fact.
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { FaceLineageLog, LineageRecords } from '../half-edge/FaceLineage';
import type { BodyChanges } from '../half-edge/BodyIndex';

/**
 * What happened to a face in one edit.
 *
 * - `kept`: the same face under the same id, now smaller: pieces were cut from it.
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
 * What became of the faces and half-edges an edit touched: one line each,
 * not saved in the model. One the edit left alone, or only moved, has no
 * line.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VerbBecame {
    /** One line per face the edit cut, merged, made or removed. */
    readonly faces: readonly FaceBecame[];
    /** One line per half-edge the edit cut, joined, made or removed. */
    readonly halfEdges: readonly HalfEdgeBecame[];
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
    return { faces: [], halfEdges: [], bodies: [] };
}

/** Ids, by kind of entity. */
interface IdsByKind {
    readonly faces: readonly string[];
    readonly halfEdges: readonly string[];
}

/**
 * Read `log` into lines, for an edit of `mesh` that made the ids
 * `created` and removed `removed`. `operands` are the ids of faces and
 * half-edges the edit took in from another mesh (a Boolean's other
 * solid): they count as entities from before, so one that arrives whole
 * has no line, and a piece of one is `split` from it.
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
    operands: { readonly faces: ReadonlySet<string>; readonly halfEdges: ReadonlySet<string> } = { faces: new Set(), halfEdges: new Set() },
): Omit<VerbBecame, 'bodies'> {
    return {
        faces: readLines(log, (id) => mesh.faces.has(id), created.faces, removed.faces, operands.faces)
            .map(({ id, kind, from }) => ({ face: id, kind, from })),
        halfEdges: readLines(log.halfEdges, (id) => mesh.halfEdges.has(id), created.halfEdges, removed.halfEdges, operands.halfEdges)
            .map(({ id, kind, from }) => ({ halfEdge: id, kind, from })),
    };
}

type Line = { id: string; kind: FaceBecameKind; from: readonly string[] };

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
    for (const line of faces) {
        const a = byId.get(changes.bodyOfFace(line.face) ?? '');
        if (!a) continue;
        for (const f of line.from) {
            const b = changes.removedFaces.get(f);
            if (b !== undefined) a.from.add(b);
        }
    }
    const pieces = new Map<string, number>();
    for (const a of after) for (const b of a.from) pieces.set(b, (pieces.get(b) ?? 0) + 1);
    const lines: BodyBecame[] = [];
    for (const a of [...after].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))) {
        const from = [...a.from].sort();
        if (from.length === 0) {
            lines.push({ body: a.id, kind: 'made', from: [] });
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
