/**
 * ADR-122 D4 — ids for new kernel entities (vertices, half-edges, faces).
 *
 * An id is a tag drawn once per process, eight base-36 characters, then
 * `_` and a counter: `z0h4k9qa_b1z`, about a third of a UUID's 36
 * characters. Ids are kept as strings, because every
 * id lookup is a `Map` keyed by them; what P3 saves is length, in the heap
 * and above all in `toJSON` (the save format and every undo snapshot),
 * where a box face carries about 31 id references.
 *
 * Ids sort by when they were drawn (plan: the model behind a handle, D3).
 * The tag is `z`, the hour its process started, and three random
 * characters; the counter is written with its digit count first. So, by
 * plain string order, an id sorts after every id drawn before it in its
 * session, and after the ids of earlier sessions (and of nearly every
 * older document, whose tags were random). An edge is named by its
 * smallest half-edge id (`edgeOf`), so a face added to an edge later
 * leaves the edge's id as it was.
 *
 * Unique within a process by the counter, and across processes by the tag:
 * two documents made in different sessions and merged collide only if
 * their sessions drew the same tag (one chance in 46,656 for two
 * sessions started in the same hour). Ids loaded from a document are kept as
 * they were, UUIDs included (ADR-122 Q2).
 *
 * A document reopened in a later session carries the ids its earlier
 * sessions drew; were this session's tag one of theirs, the counter would
 * draw ids the document already holds. A load therefore reserves the ids
 * it reads ({@link reserveEntityIds}): one with this process's tag moves
 * the counter past it, so an id drawn after a load is never one the mesh
 * holds, whatever the tag's width. Meshes merged from different documents are given fresh
 * ids by the merge, so the tag only separates sessions whose ids meet
 * nowhere else.
 *
 * The tag is letters and digits and the separator is `_`, so an id is one
 * word to a `\w` pattern and never splits on the `#`, `/`, `|` or `:` that
 * composite keys use.
 * @internal
 */

const TAG_LENGTH = 8;

/** Where the tag's hour count starts: 2026-01-01T00:00Z. */
const EPOCH_MS = Date.UTC(2026, 0, 1);

/**
 * `z`, the hours since 2026 in four base-36 digits (enough for 190
 * years), then three random characters. Every tag drawn this way begins
 * with `z` and sorts by the hour its process started, so a later
 * session's ids sort after an earlier one's (and after nearly every id an
 * older document holds, whose tags were all random). Each random
 * character is uniform over the 36 letters and digits: a byte at or above
 * 252 (7 × 36) is drawn again, as `b % 36` over every byte would give 0–3
 * one chance in 32 and the rest one in 36.6.
 */
function drawTag(): string {
    const hours = Math.max(0, Math.floor((Date.now() - EPOCH_MS) / 3_600_000));
    let tag = 'z' + (hours % 36 ** 4).toString(36).padStart(4, '0');
    const bytes = new Uint8Array(TAG_LENGTH * 2);
    while (tag.length < TAG_LENGTH) {
        globalThis.crypto.getRandomValues(bytes);
        for (const b of bytes) {
            if (b < 252 && tag.length < TAG_LENGTH) tag += (b % 36).toString(36);
        }
    }
    return tag;
}

/**
 * A count in base 36 after one letter giving its number of digits (`a`
 * for one, `b` for two, …), so ids of one tag sort as they were drawn:
 * `_az` before `_b10`, where `_z` came after `_10`.
 */
function counterText(n: number): string {
    const digits = n.toString(36);
    return String.fromCharCode(96 + digits.length) + digits;
}

let TAG = drawTag();
let OWN_PREFIX = `${TAG}_`;
let count = 0;

/**
 * Where each writer's counter stood when the process last drew under
 * another tag, or the highest counter a load read under that writer, plus
 * one: so a return to a writer named before, or a writer whose ids a
 * load read while another was writing, goes on past every id it drew and
 * never issues one again (kernel issue 1796). Only writers' names are
 * kept ({@link WRITER_PATTERN}): a drawn tag is never returned to.
 */
const writerCounts = new Map<string, number>();

/**
 * A writer's name, as a host gives it ({@link setEntityWriter}): a
 * lowercase letter other than `z`, then up to 23 lowercase letters and
 * digits. A drawn tag always begins with `z` and is eight characters, so
 * a writer's ids never meet a drawn tag's.
 * @internal
 */
export const WRITER_PATTERN = /^[a-y][0-9a-z]{0,23}$/;

/**
 * Name the ids this process draws from now on after `writer`:
 * `${writer}_` and a counter, in place of a drawn tag. Ids are then unique
 * by construction, not by chance, as long as no two sessions write under
 * one writer at once: a load still moves the counter past every id the
 * writer drew before ({@link reserveEntityIds}). Returns whether `writer`
 * is a writer's name ({@link WRITER_PATTERN}); when it is not, nothing
 * changes.
 * @internal
 */
export function setEntityWriter(writer: string): boolean {
    if (!WRITER_PATTERN.test(writer)) return false;
    if (TAG === writer) return true;
    if (WRITER_PATTERN.test(TAG)) writerCounts.set(TAG, count);
    TAG = writer;
    OWN_PREFIX = `${TAG}_`;
    count = writerCounts.get(writer) ?? 0;
    return true;
}

/**
 * A new kernel entity id.
 * @internal
 */
export function newEntityId(): string {
    return `${TAG}_${counterText(count++)}`;
}

/**
 * Reserve the ids a load read: an id this process's tag drew (in an
 * earlier session that drew the same tag) moves the counter past it, so
 * {@link newEntityId} never draws an id the loaded mesh holds. Other ids
 * (other tags, UUIDs) cannot meet one this process draws, unless the
 * host names their writer later: a writer's id moves that writer's
 * counter too, for when it is named ({@link setEntityWriter}). O(ids).
 * @internal
 */
export function reserveEntityIds(ids: Iterable<string>): void {
    for (const id of ids) {
        if (!id.startsWith(OWN_PREFIX)) {
            reserveOtherWriter(id);
            continue;
        }
        const digits = id.slice(OWN_PREFIX.length);
        // Only an id this tag's counter could draw: its own digits, short
        // enough to count exactly (36^10 < 2^53). Any other id with this
        // prefix (a suffix added by hand) is never one the counter draws.
        const counted = LENGTH_LETTER.test(digits) && digits.length - 1 === digits.charCodeAt(0) - 96 ? digits.slice(1) : digits;
        if (counted.length === 0 || counted.length > 10 || !COUNTER_DIGITS.test(counted)) continue;
        const n = parseInt(counted, 36);
        if (n >= count) count = n + 1;
    }
}

/** Move the stored counter of the writer that drew `id`, if a writer did, past it. */
function reserveOtherWriter(id: string): void {
    const parts = entityIdParts(id);
    if (parts === null || !WRITER_PATTERN.test(parts.tag)) return;
    if (parts.counter >= (writerCounts.get(parts.tag) ?? 0)) writerCounts.set(parts.tag, parts.counter + 1);
}

const COUNTER_DIGITS = /^(?:0|[1-9a-z][0-9a-z]*)$/;
const LENGTH_LETTER = /^[a-j]/;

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
 * Draw ids as another session did: tag `tag`, counter from `start`, until
 * the returned function puts this process's own tag and counter back. For
 * running a session's recorded edits again so they draw the same ids it
 * drew; nothing else may draw an id in between.
 * @internal
 */
export function drawEntityIdsAs(tag: string, start: number): () => void {
    const was = { tag: TAG, prefix: OWN_PREFIX, count };
    TAG = tag;
    OWN_PREFIX = `${tag}_`;
    count = start;
    return () => {
        TAG = was.tag;
        OWN_PREFIX = was.prefix;
        count = was.count;
    };
}

/**
 * The id {@link newEntityId} draws under `tag` at counter `counter`.
 * @internal
 */
export function entityIdOf(tag: string, counter: number): string {
    return `${tag}_${counterText(counter)}`;
}

/**
 * The tag and counter of an id {@link newEntityId} drew, or `null` for
 * any other id.
 * @internal
 */
export function entityIdParts(id: string): { tag: string; counter: number } | null {
    const cut = id.lastIndexOf('_');
    if (cut <= 0) return null;
    const digits = id.slice(cut + 1);
    if (!LENGTH_LETTER.test(digits) || digits.length - 1 !== digits.charCodeAt(0) - 96) return null;
    const counted = digits.slice(1);
    if (counted.length === 0 || counted.length > 10 || !COUNTER_DIGITS.test(counted)) return null;
    return { tag: id.slice(0, cut), counter: parseInt(counted, 36) };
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
