/**
 * ADR-128 D1 — the document's tags.
 *
 * A tag is a record of the document, not of a Context: one table per
 * scene graph, saved with it and omitted when empty. Tags nest; a
 * parent's visibility and lock apply to its whole subtree (D1, D3).
 * A tag carries no pen, linetype or plot settings (those belong to the drawing app).
 *
 * This module is plain data and pure functions. Edits go through
 * the tag table command so they undo (D6).
 *
 * @module
 */
import { say, sentences } from '../messages/say';
import { internTagSet, type TagSet } from './TagSet';

/**
 * One tag.
 * @internal
 */
export interface Tag {
    readonly id: string;
    /** Unique among its siblings. */
    readonly name: string;
    /** Its parent tag's id; absent at the top level. */
    readonly parent?: string;
    readonly visible: boolean;
    readonly locked: boolean;
    /**
     * D4 — new objects take this tag. An active tag is always shown and
     * unlocked: hiding or locking it makes it inactive, and making it
     * active shows and unlocks it, so what the user draws never vanishes
     * or refuses the click that made it. A reference's tag is never active.
     */
    readonly active?: boolean;
    /** A CSS color, used by "color by tag" (D4). */
    readonly color?: string;
    /** For a tag that came from a file (D7). */
    readonly source?: { readonly reference?: string; readonly name: string };
    /**
     * D7 — a classification. On the topmost such tag, its system (Uniclass,
     * OmniClass); below it, a reference in that system, with the code the
     * source gave it. Every tag under a system tag is written back to IFC
     * as a classification reference, whether or not it carries this.
     */
    readonly classification?: { readonly identification?: string };
}

/**
 * The document's tags, keyed by id, in panel order.
 * @internal
 */
export type TagTable = ReadonlyMap<string, Tag>;

/** @internal */
export const EMPTY_TAG_TABLE: TagTable = new Map();

/**
 * Why a tag edit was refused.
 * @internal
 */
export type TagEditRefusal =
    | 'unknown-tag'
    | 'empty-name'
    | 'name-taken'
    | 'unknown-parent'
    | 'cycle';

/**
 * A refused tag edit, with its reason.
 * @internal
 */
export class TagEditError extends Error {
    readonly code: TagEditRefusal;
    constructor(message: string, code: TagEditRefusal) {
        super(message);
        this.name = 'TagEditError';
        this.code = code;
    }
}

function siblingNameTaken(table: TagTable, name: string, parent: string | undefined, except?: string): boolean {
    const key = name.trim().toLocaleLowerCase();
    for (const t of table.values()) {
        if (t.id !== except && t.parent === parent && t.name.trim().toLocaleLowerCase() === key) return true;
    }
    return false;
}

function checkName(table: TagTable, name: string, parent: string | undefined, except?: string): string {
    const trimmed = name.trim();
    if (trimmed.length === 0) throw new TagEditError(sentences(say('tag.empty-name')), 'empty-name');
    if (siblingNameTaken(table, trimmed, parent, except)) {
        throw new TagEditError(sentences(say('tag.name-taken', { name: trimmed })), 'name-taken');
    }
    return trimmed;
}

/**
 * `table` with `tag` added at the end. The name is trimmed and must be
 * unique among its siblings; the parent must exist.
 * @internal
 */
export function addTag(table: TagTable, tag: Tag): TagTable {
    if (tag.parent !== undefined && !table.has(tag.parent)) {
        throw new TagEditError(sentences(say('tag.unknown-parent')), 'unknown-parent');
    }
    const name = checkName(table, tag.name, tag.parent);
    const out = new Map(table);
    out.set(tag.id, { ...tag, name });
    return out;
}

/**
 * The ids of `id` and every tag under it.
 * @internal
 */
export function tagSubtree(table: TagTable, id: string): Set<string> {
    const out = new Set<string>([id]);
    let grew = true;
    while (grew) {
        grew = false;
        for (const t of table.values()) {
            if (t.parent !== undefined && out.has(t.parent) && !out.has(t.id)) {
                out.add(t.id);
                grew = true;
            }
        }
    }
    return out;
}

/**
 * `table` with tag `id` changed. A rename must stay unique among its
 * siblings; a new parent must exist and must not be the tag or one of
 * its descendants.
 * @internal
 */
export function updateTag(
    table: TagTable,
    id: string,
    patch: Partial<Pick<Tag, 'name' | 'visible' | 'locked' | 'color' | 'active'>> & { parent?: string | null },
): TagTable {
    const old = table.get(id);
    if (!old) throw new TagEditError(sentences(say('tag.unknown-tag')), 'unknown-tag');
    const parent = patch.parent === undefined ? old.parent : patch.parent ?? undefined;
    if (parent !== undefined) {
        if (!table.has(parent)) throw new TagEditError(sentences(say('tag.unknown-parent')), 'unknown-parent');
        if (tagSubtree(table, id).has(parent)) {
            throw new TagEditError(sentences(say('tag.cycle')), 'cycle');
        }
    }
    const name = patch.name !== undefined || parent !== old.parent
        ? checkName(table, patch.name ?? old.name, parent, id)
        : old.name;
    const next: Tag = {
        id,
        name,
        ...(parent !== undefined ? { parent } : {}),
        ...activeState(old, patch),
        ...((patch.color ?? old.color) !== undefined ? { color: patch.color ?? old.color } : {}),
        ...(old.source ? { source: old.source } : {}),
        ...(old.classification ? { classification: old.classification } : {}),
    };
    const out = new Map(table);
    out.set(id, next);
    return out;
}

/** D4 — visible, locked and active together, under the rule on {@link Tag.active}. */
function activeState(old: Tag, patch: Partial<Pick<Tag, 'visible' | 'locked' | 'active'>>): Pick<Tag, 'visible' | 'locked'> & { active?: true } {
    const activate = patch.active === true && old.source === undefined;
    const visible = activate ? true : patch.visible ?? old.visible;
    const locked = activate ? false : patch.locked ?? old.locked;
    const active = activate || (patch.active !== false && old.active === true && visible && !locked);
    return { visible, locked, ...(active ? { active: true as const } : {}) };
}

/**
 * The tags new objects take (D4), interned; `undefined` when none is active.
 * @internal
 */
export function activeTagSet(table: TagTable): TagSet | undefined {
    let ids: string[] | undefined;
    for (const t of table.values()) if (t.active) (ids ??= []).push(t.id);
    return ids ? internTagSet(ids) : undefined;
}

/**
 * `table` without tag `id` and its subtree. Returns the removed ids too,
 * so the caller can take them off every entity.
 * @internal
 */
export function removeTag(table: TagTable, id: string): { table: TagTable; removed: Set<string> } {
    if (!table.has(id)) throw new TagEditError(sentences(say('tag.unknown-tag')), 'unknown-tag');
    const removed = tagSubtree(table, id);
    const out = new Map(table);
    for (const r of removed) out.delete(r);
    return { table: out, removed };
}

/**
 * Whether tag `id` is in effect hidden: it or an ancestor is hidden. An
 * id the table does not hold (a tag deleted under a stale reference) is
 * not hidden.
 * @internal
 */
export function tagHidden(table: TagTable, id: string): boolean {
    return walkUp(table, id, (t) => !t.visible);
}

/**
 * Whether tag `id` is in effect locked: it or an ancestor is locked.
 * @internal
 */
export function tagLocked(table: TagTable, id: string): boolean {
    return walkUp(table, id, (t) => t.locked);
}

function walkUp(table: TagTable, id: string, hit: (t: Tag) => boolean): boolean {
    const seen = new Set<string>();
    let t = table.get(id);
    while (t && !seen.has(t.id)) {
        if (hit(t)) return true;
        seen.add(t.id);
        t = t.parent !== undefined ? table.get(t.parent) : undefined;
    }
    return false;
}

/**
 * D3 — an entity carrying `tags` is hidden when any of them is hidden.
 * @internal
 */
export function anyTagHidden(table: TagTable, tags: readonly string[] | undefined): boolean {
    if (!tags) return false;
    for (const id of tags) if (tagHidden(table, id)) return true;
    return false;
}

/**
 * D3 — an entity carrying `tags` is locked when any of them is locked.
 * @internal
 */
export function anyTagLocked(table: TagTable, tags: readonly string[] | undefined): boolean {
    if (!tags) return false;
    for (const id of tags) if (tagLocked(table, id)) return true;
    return false;
}

/**
 * A tag's full name, `Parent › Child`.
 * @internal
 */
export function tagPath(table: TagTable, id: string): string {
    const names: string[] = [];
    const seen = new Set<string>();
    let t = table.get(id);
    while (t && !seen.has(t.id)) {
        names.unshift(t.name);
        seen.add(t.id);
        t = t.parent !== undefined ? table.get(t.parent) : undefined;
    }
    return names.join(' › ');
}

// ─── Save and load ───────────────────────────────────────────────────

/**
 * The saved form: an array in panel order, or `undefined` when empty
 * (omit-when-absent, so a document with no tags saves as it did before).
 * @internal
 */
export function tagTableToJSON(table: TagTable): Record<string, unknown>[] | undefined {
    if (table.size === 0) return undefined;
    return [...table.values()].map((t) => ({
        id: t.id,
        name: t.name,
        ...(t.parent !== undefined ? { parent: t.parent } : {}),
        ...(t.visible ? {} : { visible: false }),
        ...(t.locked ? { locked: true } : {}),
        ...(t.active ? { active: true } : {}),
        ...(t.color !== undefined ? { color: t.color } : {}),
        ...(t.source ? { source: { ...t.source } } : {}),
        ...(t.classification ? { classification: { ...t.classification } } : {}),
    }));
}

/**
 * The table a saved value names. Malformed rows are dropped, a parent
 * that is missing or would make a cycle is cleared, and a duplicate
 * sibling name is kept (a hand-edited file loads; the panel shows both).
 * @internal
 */
export function tagTableFromJSON(value: unknown): TagTable {
    if (!Array.isArray(value)) return EMPTY_TAG_TABLE;
    const rows: Tag[] = [];
    const ids = new Set<string>();
    for (const raw of value) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        if (typeof r.id !== 'string' || r.id.length === 0 || ids.has(r.id)) continue;
        if (typeof r.name !== 'string' || r.name.trim().length === 0) continue;
        const src = r.source as Record<string, unknown> | undefined;
        const cls = r.classification as Record<string, unknown> | undefined;
        rows.push({
            id: r.id,
            name: r.name.trim(),
            ...(typeof r.parent === 'string' ? { parent: r.parent } : {}),
            visible: r.visible !== false,
            locked: r.locked === true,
            ...(r.active === true && r.visible !== false && r.locked !== true && r.source === undefined ? { active: true } : {}),
            ...(typeof r.color === 'string' ? { color: r.color } : {}),
            ...(src && typeof src === 'object' && typeof src.name === 'string'
                ? { source: { name: src.name, ...(typeof src.reference === 'string' ? { reference: src.reference } : {}) } }
                : {}),
            ...(cls && typeof cls === 'object'
                ? { classification: typeof cls.identification === 'string' ? { identification: cls.identification } : {} }
                : {}),
        });
        ids.add(r.id);
    }
    const out = new Map<string, Tag>(rows.map((t) => [t.id, t]));
    for (const t of rows) {
        if (t.parent === undefined) continue;
        let bad = !out.has(t.parent);
        // A cycle: walk up from the parent; reaching `t` again is one.
        const seen = new Set<string>([t.id]);
        let p = out.get(t.parent);
        while (!bad && p) {
            if (seen.has(p.id)) bad = true;
            seen.add(p.id);
            p = p.parent !== undefined ? out.get(p.parent) : undefined;
        }
        if (bad) {
            const { parent: _drop, ...rest } = out.get(t.id)!;
            void _drop;
            out.set(t.id, rest);
        }
    }
    return out;
}

/**
 * `set` without the ids `table` lacks: the same set when it has none,
 * absent when none is left. Load prunes with it (D1: a deleted tag's ids
 * stay inert on entities until then).
 * @internal
 */
export function pruneTagSet(set: TagSet | undefined, table: TagTable): TagSet | undefined {
    if (!set) return undefined;
    if (set.every((id) => table.has(id))) return set;
    return internTagSet(set.filter((id) => table.has(id)));
}
