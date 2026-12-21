/**
 * ADR-128 D1, D3 — the tag table: names unique among siblings, nesting,
 * any hidden or locked ancestor hides or locks, and save/load that drops
 * what it cannot read.
 */
import { describe, expect, it } from 'vitest';
import {
    EMPTY_TAG_TABLE, TagEditError, addTag, anyTagHidden, anyTagLocked, removeTag, tagHidden, tagPath,
    tagTableFromJSON, tagTableToJSON, updateTag, type TagTable,
} from './TagTable';
import { editTagSet, internTagSet, parseTagSet } from './TagSet';

const tag = (id: string, name: string, parent?: string) =>
    ({ id, name, ...(parent ? { parent } : {}), visible: true, locked: false });

function tree(): TagTable {
    let t = addTag(EMPTY_TAG_TABLE, tag('site', 'Site scan'));
    t = addTag(t, tag('trees', 'Trees', 'site'));
    t = addTag(t, tag('furn', 'Furniture'));
    return t;
}

describe('TagSet', () => {
    it('interns: the same tags in any order are one frozen array', () => {
        const a = internTagSet(['b', 'a', 'a']);
        const b = internTagSet(['a', 'b']);
        expect(a).toBe(b);
        expect(a).toEqual(['a', 'b']);
        expect(Object.isFrozen(a)).toBe(true);
        expect(internTagSet([])).toBeUndefined();
    });
    it('edits and parses', () => {
        expect(editTagSet(undefined, ['x'])).toEqual(['x']);
        expect(editTagSet(internTagSet(['x']), [], ['x'])).toBeUndefined();
        expect(parseTagSet(['x', 3, ''])).toEqual(['x']);
        expect(parseTagSet('x')).toBeUndefined();
    });
});

describe('TagTable', () => {
    it('refuses a duplicate sibling name, an empty name and an unknown parent', () => {
        const t = tree();
        expect(() => addTag(t, tag('x', ' furniture '))).toThrow(TagEditError);
        expect(() => addTag(t, tag('x', '   '))).toThrow(TagEditError);
        expect(() => addTag(t, tag('x', 'X', 'nope'))).toThrow(TagEditError);
        // The same name under another parent is fine.
        expect(addTag(t, tag('x', 'Trees')).size).toBe(4);
    });

    it('refuses moving a tag inside itself', () => {
        const t = tree();
        expect(() => updateTag(t, 'site', { parent: 'trees' })).toThrow(/inside itself/);
        expect(updateTag(t, 'trees', { parent: null }).get('trees')!.parent).toBeUndefined();
    });

    it('hides and locks through ancestors; any hidden tag hides', () => {
        let t = updateTag(tree(), 'site', { visible: false });
        expect(tagHidden(t, 'trees')).toBe(true);
        expect(tagHidden(t, 'furn')).toBe(false);
        expect(anyTagHidden(t, ['furn', 'trees'])).toBe(true);
        expect(anyTagHidden(t, ['furn'])).toBe(false);
        expect(anyTagHidden(t, undefined)).toBe(false);
        // An id the table lacks (a deleted tag) is inert.
        expect(anyTagHidden(t, ['gone'])).toBe(false);
        t = updateTag(t, 'furn', { locked: true });
        expect(anyTagLocked(t, ['furn'])).toBe(true);
        expect(tagPath(t, 'trees')).toBe('Site scan › Trees');
    });

    it('deletes a subtree', () => {
        const { table, removed } = removeTag(tree(), 'site');
        expect([...removed].sort()).toEqual(['site', 'trees']);
        expect([...table.keys()]).toEqual(['furn']);
    });

    it('round-trips, omits an empty table, and clears a dangling or cyclic parent', () => {
        const t = updateTag(tree(), 'furn', { visible: false, color: '#c00' });
        expect(tagTableFromJSON(tagTableToJSON(t))).toEqual(t);
        expect(tagTableToJSON(EMPTY_TAG_TABLE)).toBeUndefined();
        const loaded = tagTableFromJSON([
            { id: 'a', name: 'A', parent: 'b' },
            { id: 'b', name: 'B', parent: 'a' },
            { id: 'c', name: 'C', parent: 'missing' },
            { id: 'c', name: 'dup id' },
            { name: 'no id' },
            'junk',
        ]);
        expect(loaded.size).toBe(3);
        expect(loaded.get('c')!.parent).toBeUndefined();
        // The cycle is broken: at least one of a, b is top level.
        expect(loaded.get('a')!.parent === undefined || loaded.get('b')!.parent === undefined).toBe(true);
    });
});
