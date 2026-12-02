/**
 * ADR-122 D4 — ids for new kernel entities (vertices, half-edges, faces).
 *
 * An id is a tag drawn once per process, eight base-36 characters (41
 * random bits), then `_` and a counter in base 36: `k3j9x2qa_1z`, about a
 * third of a UUID's 36 characters. Ids are kept as strings, because every
 * id lookup is a `Map` keyed by them; what P3 saves is length, in the heap
 * and above all in `toJSON` (the save format and every undo snapshot),
 * where a box face carries about 31 id references.
 *
 * Unique within a process by the counter, and across processes by the tag:
 * two documents made in different sessions and merged collide only if
 * their sessions drew the same tag. Ids loaded from a document are kept as
 * they were, UUIDs included (ADR-122 Q2).
 *
 * A document reopened in a later session carries the ids its earlier
 * sessions drew; were this session's tag one of theirs, the counter would
 * draw ids the document already holds. A load therefore reserves the ids
 * it reads ({@link reserveEntityIds}): one with this process's tag moves
 * the counter past it, so an id drawn after a load is never one the mesh
 * holds, whatever the tag's width. Meshes merged from different documents are given fresh
 * ids by the merge, so the tag's 41 bits only separate sessions whose
 * ids meet nowhere else.
 *
 * The tag is letters and digits and the separator is `_`, so an id is one
 * word to a `\w` pattern and never splits on the `#`, `/`, `|` or `:` that
 * composite keys use.
 * @internal
 */

const TAG_LENGTH = 8;

/**
 * Eight characters, each uniform over the 36 letters and digits. A byte
 * at or above 252 (7 × 36) is drawn again: `b % 36` over every byte would
 * give 0–3 one chance in 32 and the rest one in 36.6.
 */
function drawTag(): string {
    let tag = '';
    const bytes = new Uint8Array(TAG_LENGTH * 2);
    while (tag.length < TAG_LENGTH) {
        globalThis.crypto.getRandomValues(bytes);
        for (const b of bytes) {
            if (b < 252 && tag.length < TAG_LENGTH) tag += (b % 36).toString(36);
        }
    }
    return tag;
}

const TAG = drawTag();
const OWN_PREFIX = `${TAG}_`;
let count = 0;

/**
 * A new kernel entity id.
 * @internal
 */
export function newEntityId(): string {
    return `${TAG}_${(count++).toString(36)}`;
}

/**
 * Reserve the ids a load read: an id this process's tag drew (in an
 * earlier session that drew the same tag) moves the counter past it, so
 * {@link newEntityId} never draws an id the loaded mesh holds. Other ids
 * (other tags, UUIDs) cannot meet one this process draws. O(ids).
 * @internal
 */
export function reserveEntityIds(ids: Iterable<string>): void {
    for (const id of ids) {
        if (!id.startsWith(OWN_PREFIX)) continue;
        const digits = id.slice(OWN_PREFIX.length);
        // Only an id this tag's counter could draw: its own digits, short
        // enough to count exactly (36^10 < 2^53). Any other id with this
        // prefix (a suffix added by hand) is never one the counter draws.
        if (digits.length === 0 || digits.length > 10 || !COUNTER_DIGITS.test(digits)) continue;
        const n = parseInt(digits, 36);
        if (n >= count) count = n + 1;
    }
}

const COUNTER_DIGITS = /^(?:0|[1-9a-z][0-9a-z]*)$/;

/**
 * This process's tag, for tests.
 * @internal
 */
export function entityIdTag(): string {
    return TAG;
}

/**
 * Where the id counter stands, for {@link rewindEntityIds}.
 * @internal
 */
export function entityIdMark(): number {
    return count;
}

/**
 * Put the id counter back to `mark`: a dry run,
 * which builds on a copy of the model and keeps nothing, leaves the ids
 * the next edit draws as they were. Only safe when every id drawn since
 * `mark` belongs to something discarded, and nothing else drew one
 * meanwhile (the dry run is synchronous between the two).
 * @internal
 */
export function rewindEntityIds(mark: number): void {
    if (mark > count) throw new Error('rewindEntityIds: the mark is ahead of the counter');
    count = mark;
}

/**
 * Matches an id {@link newEntityId} makes, for normalizing messages.
 * @internal
 */
export const ENTITY_ID_PATTERN = /\b[0-9a-z]{8}_[0-9a-z]+\b/g;

/**
 * A random RFC 4122 version-4 UUID, for the ids that are not entity ids:
 * a mesh's own id and an operation stamp. Drawn from
 * `crypto.getRandomValues`, which every host the kernel runs in has
 * (`crypto.randomUUID` is missing from a page served over plain http), so
 * the kernel needs no `uuid` package.
 * @internal
 */
export function randomUuid(): string {
    const b = new Uint8Array(16);
    globalThis.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
