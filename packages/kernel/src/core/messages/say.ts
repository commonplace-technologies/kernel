/**
 * Raising a refusal or notice by its code and values instead of a
 * sentence (`say`), and writing the sentence from a catalog when a person
 * is about to read it (`renderSaid`). The sentence is written at the
 * public boundary, where the host's locale and length writer are known,
 * so code deep in the kernel holds numbers, not text.
 * @internal
 */
import { kernelPart } from '../kernelPart';
import { formatMessage, type FormatOptions, type MessageValue } from './MessageFormat';
import type { MESSAGES_EN } from './messagesEn';

/**
 * The kind of a value a message reads: `text` (a name or word, written as
 * it is), `id` (an entity id), `number`, `distance` (a length, written by
 * the host's `formatDistance`), `list` (strings, joined as the language
 * joins a list) or `term` (the key of a phrase entry, `term.…`, or a list
 * of such keys, written in the same language).
 * @internal
 */
export type ParamKind = 'text' | 'id' | 'number' | 'distance' | 'list' | 'term';

/**
 * One catalog entry.
 * @internal
 */
export interface MessageEntry {
    /** One sentence: what was refused and why. */
    readonly message: string;
    /** What would work instead, when there is something to say. */
    readonly detail?: string;
    /** For translators: where the text shows and what each value is. Never shown. */
    readonly note?: string;
    /** The values the text reads, by name, with their kinds. */
    readonly params?: Readonly<Record<string, ParamKind>>;
}

/**
 * A catalog: entries by code, or by `verb/code` for one verb's own
 * sentence for a shared code.
 * @internal
 */
export type MessageCatalog = Readonly<Record<string, MessageEntry>>;

type English = typeof MESSAGES_EN;

/**
 * A key of the English catalog.
 * @internal
 */
export type MessageKey = keyof English & string;

type ValueOf<K> = K extends 'number' | 'distance' ? number : K extends 'list' ? readonly string[] : K extends 'term' ? string | readonly string[] : string;

/**
 * The values the entry `K` reads, typed by their kinds.
 * @internal
 */
export type MessageParams<K extends MessageKey> = English[K] extends { readonly params: infer P }
    ? { readonly [N in keyof P]: ValueOf<P[N]> }
    : Record<string, never>;

/**
 * A refusal or notice as raised: its code, the catalog key it reads, and
 * its values. Its sentence is written by {@link renderSaid}.
 * @internal
 */
export interface Said<C extends string = string> {
    readonly code: C;
    readonly key: string;
    readonly params: Readonly<Record<string, MessageValue>>;
}

type Unvaried<K extends string> = K extends `${infer C}#${string}` ? C : K;
type CodeOf<K extends string> = Unvaried<K extends `${string}/${infer C}` ? C : K>;

/**
 * Raise `key` with its values: `say('offset.face-too-far', { limit })`.
 * The key is a code, `verb/code` for one verb's own sentence (the code
 * is then the part after the slash), or `code#variant` for one of a code's
 * sentences that no value chooses between (the code is the part before
 * the `#`). TypeScript holds the values to the
 * entry: a missing, extra or misnamed one does not compile.
 * @internal
 */
export function say<K extends MessageKey>(
    key: K,
    ...params: English[K] extends { readonly params: object } ? [MessageParams<K>] : []
): Said<CodeOf<K>> {
    const code = key.slice(key.lastIndexOf('/') + 1).split('#')[0] as CodeOf<K>;
    return { code, key, params: (params[0] ?? {}) as Readonly<Record<string, MessageValue>> };
}

/**
 * Where a sentence is written: the locale, the host's length writer, and
 * a catalog to read before English (a code it lacks falls back to
 * English, one entry at a time).
 * @internal
 */
export interface RenderOptions extends FormatOptions {
    readonly catalog?: MessageCatalog;
}

// The English catalog (about 120 KB) is not imported here: `say` is on a
// host's first paint (`HalfEdgeMesh` reaches it), the catalog is not. It
// loads with the edit lane (`EditLane.ts`), which everything that can
// refuse awaits; the kernel entry registers it statically
// (`registerEditLane.ts`); and text computed when a module evaluates
// reads it through `sayAtLoad.ts`, which imports it.
let english: MessageCatalog | null = null;

/**
 * Make the English catalog readable by {@link renderSaid}.
 * @internal
 */
export function registerEnglishCatalog(catalog: MessageCatalog): void {
    english = catalog;
}

/**
 * Whether the English catalog has loaded.
 * @internal
 */
export function englishCatalogLoaded(): boolean {
    return english !== null;
}

/**
 * Load and register the English catalog (once; the edit lane loads it).
 * @internal
 */
export const loadEnglishCatalog = kernelPart(
    'messages-en',
    () => import('./messagesEn').then((m) => { registerEnglishCatalog(m.MESSAGES_EN); }),
    englishCatalogLoaded,
);

function entryFor(said: Said, catalog: MessageCatalog | undefined): MessageEntry | null {
    // Before the catalog has loaded (only text written before the edit
    // lane, which nothing that refuses does), start its load and read the code.
    if (english === null) loadEnglishCatalog().catch(() => undefined);
    return catalog?.[said.key] ?? catalog?.[said.code] ?? english?.[said.key] ?? english?.[said.code] ?? null;
}

/**
 * The sentences of `said`: its `message`, and its `detail` when the entry
 * has one. A key no catalog holds (which the catalog's tests rule out)
 * reads as its code.
 * @internal
 */
export function renderSaid(said: Said, given: RenderOptions = {}): { message: string; detail?: string } {
    const entry = entryFor(said, given.catalog);
    if (!entry) return { message: said.code };
    const opts: RenderOptions = { ...given, term: (key, params) => {
        const phrase = entryFor({ code: key, key, params }, given.catalog);
        return phrase ? formatMessage(phrase.message, params, opts) : null;
    } };
    const message = formatMessage(entry.message, said.params, opts);
    return entry.detail ? { message, detail: formatMessage(entry.detail, said.params, opts) } : { message };
}

/**
 * The whole text of `said` as one string: its `message`, then its
 * `detail`. Results and notices carry this until `detail` is a field of
 * their own (phase 3 of the strings plan, with 0.2.0).
 * @internal
 */
export function sentences(said: Said, opts: RenderOptions = {}): string {
    const { message, detail } = renderSaid(said, opts);
    return detail ? `${message} ${detail}` : message;
}

/**
 * Whether `x` is a {@link Said}.
 * @internal
 */
export function isSaid(x: unknown): x is Said {
    return typeof x === 'object' && x !== null && typeof (x as Said).code === 'string' && typeof (x as Said).key === 'string' && typeof (x as Said).params === 'object';
}
