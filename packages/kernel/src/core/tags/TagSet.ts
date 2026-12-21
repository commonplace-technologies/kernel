/**
 * ADR-128 D2 — the tags an entity carries: a set of tag ids.
 *
 * A `TagSet` is a frozen, sorted, duplicate-free array of tag ids,
 * interned: every entity that carries the same tags holds the same array,
 * so ten thousand faces on one tag share one object, and an untagged
 * entity holds nothing (the field is absent). Saved omit-when-absent as a
 * plain array, beside `color` on a face and `crease` on a half-edge, so
 * undo, redo and save carry it the way they carry those. Both halves of
 * an edge carry the same set.
 *
 * The kernel never reads a tag set to decide geometry: hidden geometry
 * still composes (ADR-128 D3).
 *
 * @module
 */

/**
 * The tags one entity carries. Never empty: an untagged entity has none.
 * @internal
 */
export type TagSet = readonly string[];

/**
 * The live sets by their key, held weakly: a set no entity carries any
 * more is collected and its entry goes, so a long-lived process that loads
 * many documents with their own tags does not keep every set it has seen.
 * A set is interned while anything holds it, so identity still means
 * equality.
 */
const interned = new Map<string, WeakRef<TagSet>>();
const forget = new FinalizationRegistry<string>((key) => {
    if (interned.get(key)?.deref() === undefined) interned.delete(key);
});

/**
 * The interned set holding `ids`, or `undefined` when `ids` is empty.
 * Order and duplicates in `ids` do not matter.
 * @internal
 */
export function internTagSet(ids: Iterable<string>): TagSet | undefined {
    const sorted = [...new Set(ids)].filter((id) => id.length > 0).sort();
    if (sorted.length === 0) return undefined;
    // JSON, not a joined string: no separator a tag id may itself hold.
    const key = JSON.stringify(sorted);
    let set = interned.get(key)?.deref();
    if (!set) {
        set = Object.freeze(sorted);
        interned.set(key, new WeakRef(set));
        forget.register(set, key);
    }
    return set;
}

/**
 * The set a saved value names: an array of non-empty strings. Anything
 * else (an older or foreign file) loads as untagged.
 * @internal
 */
export function parseTagSet(value: unknown): TagSet | undefined {
    if (!Array.isArray(value)) return undefined;
    return internTagSet(value.filter((v): v is string => typeof v === 'string'));
}

/**
 * The saved form of a set: a fresh array, so a payload never aliases the
 * interned one.
 * @internal
 */
export function tagSetToJSON(set: TagSet): string[] {
    return [...set];
}

/**
 * `set` with `add` added and `remove` removed.
 * @internal
 */
export function editTagSet(
    set: TagSet | undefined,
    add: Iterable<string> = [],
    remove: Iterable<string> = [],
): TagSet | undefined {
    const out = new Set(set ?? []);
    for (const id of add) out.add(id);
    for (const id of remove) out.delete(id);
    return internTagSet(out);
}

/**
 * Whether two sets hold the same tags (interned, so this is identity).
 * @internal
 */
export function sameTagSet(a: TagSet | undefined, b: TagSet | undefined): boolean {
    return a === b;
}
