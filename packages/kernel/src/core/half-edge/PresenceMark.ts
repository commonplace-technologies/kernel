/**
 * Which entities were in a mesh before an edit, without copying every id
 * first. Builders and draws that need "what did this edit make" took
 * `new Set(mesh.faces.keys())` before the edit and filtered after it:
 * hashing every id of the model, about 100 ms for the faces and
 * half-edges of a 48k-face model. A mark reads instead when each entity
 * entered its map (`JournalRecord._inserted`), an id removed during the
 * edit kept with when its entity had entered (`JournalMap.graves`), so
 * an id removed and entered again still counts as there before, as the
 * copied set said.
 *
 * Release the mark when the edit is done (`release`), or the map keeps
 * recording the ids it removes. A reload since the mark (`fromJSON`,
 * which clears the maps) keeps every id it cleared the same way, so an
 * id there before the reload and loaded again counts as there before. A
 * mesh whose maps are not journaled copies the ids, as before.
 * @internal
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { JournalMap, JournalRecord, insertionSerial, type JournalEntity } from './KernelJournal';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';

/**
 * Whether an id was in the map when the mark was taken. Ids not in the
 * map now, and not removed while the mark was open, answer `false`.
 * @internal
 */
export interface PresenceMark {
    has(id: string): boolean;
    /**
     * The insertion serial the mark was taken at, on a journaled map: an
     * entity in the map whose `_inserted` is not above it was there at the
     * mark (read without a lookup by {@link addedSince}).
     */
    readonly serial?: number;
    /** The ids that were in the map at the mark and are not now, in the order the map held them then. */
    removed(): string[];
    /** Stop recording removals for this mark. */
    release(): void;
    /** On a journaled map, while open: the entities entered since the mark (some since removed or entered again). */
    entered?(): readonly unknown[] | null;
}

/**
 * What the lineage stamps and trims ask of the ids before an edit: a
 * {@link PresenceMark} or a copied `Set`.
 * @internal
 */
export interface IdsBefore {
    has(id: string): boolean;
}

type Kind = 'faces' | 'halfEdges' | 'vertices';

/**
 * A mark of which `kind` entities `mesh` holds now.
 * @internal
 */
export function markPresence(mesh: HalfEdgeMesh, kind: Kind): PresenceMark {
    const map = mesh[kind] as Map<string, JournalEntity>;
    if (!(map instanceof JournalMap)) {
        const ids = new Set(map.keys());
        return { has: (id) => ids.has(id), removed: () => [...ids].filter((id) => !map.has(id)), release: () => {} };
    }
    const serial = insertionSerial();
    if (map.marks++ === 0) { map.graves = new Map(); map.entered = []; }
    const from = map.entered!.length;
    let open = true;
    return {
        serial,
        entered(): readonly unknown[] | null {
            return open && map.entered ? map.entered.slice(from) : null;
        },
        has(id: string): boolean {
            const grave = map.graves?.get(id);
            if (grave !== undefined && grave <= serial) return true;
            const e = map.get(id);
            if (e === undefined) return false;
            return e instanceof JournalRecord ? e._inserted <= serial : true;
        },
        removed(): string[] {
            const out: Array<[string, number]> = [];
            for (const [id, entered] of map.graves ?? []) if (entered <= serial && !map.has(id)) out.push([id, entered]);
            return out.sort((a, b) => a[1] - b[1]).map(([id]) => id);
        },
        release(): void {
            if (!open) return;
            open = false;
            if (--map.marks === 0) { map.graves = null; map.entered = null; }
        },
    };
}

/**
 * The `kind` entities in `mesh` now that were not there at `mark`, in the
 * mesh's order.
 * @internal
 */
export function addedSince<K extends Kind>(mesh: HalfEdgeMesh, kind: K, mark: PresenceMark): Array<HalfEdgeMesh[K] extends Map<string, infer V> ? V : never> {
    const out: unknown[] = [];
    const serial = mark.serial;
    const map = mesh[kind] as Map<string, unknown>;
    const entered = serial !== undefined && map instanceof JournalMap ? mark.entered?.() ?? null : null;
    if (entered) {
        // Entities entered since the mark stand at the end of the map, in
        // the order entered: read them off the map's log of entries.
        const seen = new Set<unknown>();
        for (const e of entered) {
            if (seen.has(e) || !(e instanceof JournalRecord) || e._inserted <= serial!) continue;
            seen.add(e);
            const id = (e as unknown as { id: string }).id;
            if (map.get(id) === e && !mark.has(id)) out.push(e);
        }
        out.sort((a, b) => (a as JournalRecord)._inserted - (b as JournalRecord)._inserted);
        if (KERNEL_SELF_CHECKS) {
            const walked = walkAdded(map, mark);
            if (walked.length !== out.length || walked.some((e, i) => e !== out[i])) {
                throw new Error(`addedSince(${kind}): the map's log gives ${out.length} entities, a walk ${walked.length}`);
            }
        }
        return out as Array<HalfEdgeMesh[K] extends Map<string, infer V> ? V : never>;
    }
    return walkAdded(map, mark) as Array<HalfEdgeMesh[K] extends Map<string, infer V> ? V : never>;
}

/** {@link addedSince} by a walk of the map. */
function walkAdded(map: Map<string, unknown>, mark: PresenceMark): unknown[] {
    const out: unknown[] = [];
    const serial = mark.serial;
    for (const [id, e] of map) {
        if (serial !== undefined && e instanceof JournalRecord && e._inserted <= serial) continue;
        if (!mark.has(id)) out.push(e);
    }
    return out;
}
