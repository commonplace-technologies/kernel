/**
 * A face's key folded into a digest: a long array is read once per write
 * and folded in by its own digest, so the arrays the edges round a face
 * share (`GridSurfaceTwins.ts`) are not written out at every mention
 * (ABC 00068663: 20 million values for 5 surfaces).
 */
import { describe, expect, it } from 'vitest';
import { ContentDigest } from './FaceContentKey';

/** The digest of `values`, and how many entries of `watched` were read for it. */
function digestOf(values: readonly unknown[], watched?: number[]): { key: number | null; reads: number } {
    let reads = 0;
    const seen = watched && new Proxy(watched, {
        get: (t, k, r) => { if (typeof k === 'string' && /^\d+$/.test(k)) reads++; return Reflect.get(t, k, r) as unknown; },
    });
    const w = new ContentDigest().begin();
    for (const v of values) w.value(v === watched ? seen : v);
    return { key: w.result(), reads };
}

const long = (n = 40): number[] => Array.from({ length: n }, (_, i) => Math.sqrt(i + 2));

describe('ContentDigest', () => {
    it('reads a long array once however often it comes up', () => {
        const a = long();
        expect(digestOf([a, a, a, a], a).reads).toBe(a.length);
    });

    it('is the same whether equal arrays are shared or copies', () => {
        const a = long();
        expect(digestOf([a, 1, a]).key).toBe(digestOf([a, 1, [...a]]).key);
    });

    it('tells any changed value, and which array comes first', () => {
        const a = long(), b = long(); b[17] += Number.EPSILON * 8;
        const keys = [[a, a], [a, b], [b, a], [b, b], [a], [a, a, a]].map((v) => digestOf(v).key);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('reads an array afresh in the next write', () => {
        const a = long(), w = new ContentDigest();
        const write = (): number | null => { w.begin().value(a); return w.result(); };
        const before = write();
        a[3] = -1;
        expect(write()).not.toBe(before);
    });
});
