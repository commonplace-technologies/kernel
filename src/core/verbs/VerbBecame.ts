/**
 * What became of each face an edit touched: the verb result's `became`.
 *
 * The places that cut, merge or build a face note it as they act
 * (`half-edge/FaceLineage.ts`); this reads those notes, with the ids the
 * edit made and removed, into one line per face. Nothing is matched
 * after the fact.
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { FaceLineageLog } from '../half-edge/FaceLineage';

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
 * What became of the faces an edit touched: one line per face, not saved
 * in the model. A face the edit left alone, or only moved, has no line.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VerbBecame {
    /** One line per face the edit cut, merged, made or removed. */
    readonly faces: readonly FaceBecame[];
}

/**
 * Nothing became of anything.
 * @internal
 */
export function becameNothing(): VerbBecame {
    return { faces: [] };
}

/**
 * Read `log` into lines, for an edit of `mesh` that made the face ids
 * `created` and removed `removed`. `operandFaces` are the ids of faces the
 * edit took in from another mesh (a Boolean's other solid): they count as
 * faces from before, so one that arrives whole has no line, and a piece
 * of one is `split` from it.
 *
 * An id in the log that is neither in the model before the edit nor after
 * it belonged to a face on a scratch mesh (a Boolean's piece, a re-minted
 * id): the chain is followed through it to a face the model had.
 * @internal
 */
export function readBecame(
    mesh: HalfEdgeMesh,
    log: FaceLineageLog,
    created: readonly string[],
    removed: readonly string[],
    operandFaces: ReadonlySet<string> = new Set(),
): VerbBecame {
    const made = new Set(created.filter((id) => !operandFaces.has(id)));
    const gone = new Set(removed);
    const hadBefore = (id: string): boolean => gone.has(id) || operandFaces.has(id) || (mesh.faces.has(id) && !made.has(id));
    // The face the model had that `id` was cut from (`id` itself when the model had it), or null.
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
    // Who absorbed whom, by the face that holds them now.
    const absorbedBy = new Map<string, string[]>();
    for (const [absorbed, into] of log.mergedInto) {
        let at = into;
        // A face that absorbed others and was then absorbed itself passes them on.
        for (let i = 0; i <= log.mergedInto.size && !mesh.faces.has(at); i++) {
            const next = log.mergedInto.get(at);
            if (next === undefined) break;
            at = next;
        }
        if (!mesh.faces.has(at)) continue;
        const list = absorbedBy.get(at) ?? [];
        list.push(absorbed);
        absorbedBy.set(at, list);
    }
    const lines: FaceBecame[] = [];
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
    // Only the faces the edit made and those that absorbed others can have
    // a line: the rest of the model is not read.
    const candidates = new Set([...absorbedBy.keys(), ...created]);
    for (const id of candidates) {
        if (!mesh.faces.has(id)) continue;
        const isNew = made.has(id);
        const own = isNew ? rootOf(id) : id;
        const absorbed = roots(absorbedBy.get(id) ?? []).filter((r) => r !== own);
        if (absorbed.length > 0) {
            const from = own === null ? absorbed : [own, ...absorbed];
            lines.push({ face: id, kind: 'merged', from });
            for (const r of from) accounted.add(r);
            if (isNew && own !== null) cutFrom.add(own);
            continue;
        }
        if (!isNew) continue;
        if (own !== null) {
            lines.push({ face: id, kind: 'split', from: [own] });
            cutFrom.add(own);
            accounted.add(own);
            continue;
        }
        const from = roots(log.madeFrom.get(id) ?? []);
        for (const r of from) accounted.add(r);
        lines.push({ face: id, kind: 'made', from });
    }
    // A face the model still has, with pieces cut from it, kept its id.
    const kept: FaceBecame[] = [];
    const hasLine = new Set(lines.map((l) => l.face));
    for (const id of cutFrom) {
        if (mesh.faces.has(id) && !made.has(id) && !hasLine.has(id)) kept.push({ face: id, kind: 'kept', from: [id] });
    }
    for (const id of removed) {
        if (!mesh.faces.has(id) && !accounted.has(id)) lines.push({ face: id, kind: 'removed', from: [] });
    }
    return { faces: [...kept, ...lines] };
}
