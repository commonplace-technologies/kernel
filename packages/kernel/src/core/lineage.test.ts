/**
 * Unit tests for the entity-lineage data model
 * (`packages/kernel/src/core/lineage.ts`): parse forward-compat + clone independence.
 */
import { describe, expect, it } from 'vitest';
import { cloneEntityLineage, parseEntityLineage } from './lineage';

describe('parseEntityLineage', () => {
    it('round-trips a full record', () => {
        const parsed = parseEntityLineage({
            authoringCamera: 'cam-1',
            operationId: 'op-1',
            tracedFrom: ['a', 'b'],
        });
        expect(parsed).toEqual({
            authoringCamera: 'cam-1',
            operationId: 'op-1',
            tracedFrom: ['a', 'b'],
        });
    });

    it('omits tracedFrom when absent or empty', () => {
        expect(parseEntityLineage({ authoringCamera: 'c', operationId: 'o' }))
            .toEqual({ authoringCamera: 'c', operationId: 'o' });
        expect(parseEntityLineage({ authoringCamera: 'c', operationId: 'o', tracedFrom: [] }))
            .toEqual({ authoringCamera: 'c', operationId: 'o' });
    });

    it('drops non-string tracedFrom members, keeps the rest', () => {
        const parsed = parseEntityLineage({
            authoringCamera: 'c',
            operationId: 'o',
            tracedFrom: ['keep', 42, null, '', 'also'],
        });
        expect(parsed?.tracedFrom).toEqual(['keep', 'also']);
    });

    it('rejects malformed envelopes (missing keys, wrong types, non-objects)', () => {
        expect(parseEntityLineage(undefined)).toBeUndefined();
        expect(parseEntityLineage(null)).toBeUndefined();
        expect(parseEntityLineage('nope')).toBeUndefined();
        expect(parseEntityLineage([])).toBeUndefined();
        expect(parseEntityLineage({})).toBeUndefined();
        expect(parseEntityLineage({ authoringCamera: 'c' })).toBeUndefined();
        expect(parseEntityLineage({ operationId: 'o' })).toBeUndefined();
        expect(parseEntityLineage({ authoringCamera: '', operationId: 'o' })).toBeUndefined();
        expect(parseEntityLineage({ authoringCamera: 7, operationId: 'o' })).toBeUndefined();
    });

    it('drops unknown extra keys (forward-compat)', () => {
        const parsed = parseEntityLineage({
            authoringCamera: 'c',
            operationId: 'o',
            futureKey: { anything: true },
        });
        expect(parsed).toEqual({ authoringCamera: 'c', operationId: 'o' });
    });
});

describe('cloneEntityLineage', () => {
    it('produces an independent deep copy', () => {
        const src = { authoringCamera: 'c', operationId: 'o', tracedFrom: ['x'] };
        const copy = cloneEntityLineage(src);
        expect(copy).toEqual(src);
        expect(copy).not.toBe(src);
        expect(copy.tracedFrom).not.toBe(src.tracedFrom);
        copy.tracedFrom!.push('y');
        expect(src.tracedFrom).toEqual(['x']);
    });

    it('omits an empty tracedFrom', () => {
        expect(cloneEntityLineage({ authoringCamera: 'c', operationId: 'o' }))
            .toEqual({ authoringCamera: 'c', operationId: 'o' });
    });
});
