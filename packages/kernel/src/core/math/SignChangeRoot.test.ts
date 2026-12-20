import { describe, expect, it } from 'vitest';
import { narrowSignChange } from './SignChangeRoot';

/** Bisection to rounding, as the readers did before: the reference. */
function bisect(f: (s: number) => number, lo: number, hi: number): { lo: number; hi: number; reads: number } {
    const loClass = f(lo) >= 0;
    let reads = 0;
    for (;;) {
        const m = (lo + hi) / 2;
        if (m <= lo || m >= hi) return { lo, hi, reads };
        reads++;
        if ((f(m) >= 0) === loClass) lo = m; else hi = m;
    }
}

function narrow(f: (s: number) => number, lo: number, hi: number) {
    let reads = 0;
    const at = (s: number) => { reads++; return s; };
    const r = narrowSignChange(at, f, { lo, hi, pLo: lo, pHi: hi });
    return { ...r, reads };
}

describe('narrowSignChange', () => {
    const cases: Array<[string, (s: number) => number, number, number]> = [
        ['a line', (s) => 3 * s - 1, 0, 1],
        ['a cubic, falling', (s) => 0.2 - s * s * s, 0, 1],
        ['a flat-ended curve (Illinois rule)', (s) => Math.exp(8 * s) - 20, 0, 1],
        ['a narrow bracket', (s) => Math.sin(40 * s) - 0.3, 0.0, 1 / 32],
        ['a root at a double-precision boundary', (s) => s - 0.1, 0.0625, 0.125],
    ];
    it.each(cases)('%s: the same adjacent pair as bisection, in fewer reads', (_, f, lo, hi) => {
        const b = bisect(f, lo, hi);
        const r = narrow(f, lo, hi);
        expect([r.lo, r.hi]).toEqual([b.lo, b.hi]);
        expect((r.lo + r.hi) / 2 === r.lo || (r.lo + r.hi) / 2 === r.hi).toBe(true);
        expect(r.reads).toBeLessThan(b.reads / 2);
    });

    it('keeps the class of each end, and hands back the points it read there', () => {
        const f = (s: number) => 0.7 - s;
        const r = narrowSignChange((s) => [s, f(s)] as const, (p) => p[1], { lo: 0, hi: 1, pLo: [0, 0.7] as const, pHi: [1, -0.3] as const });
        expect(r.pLo[1]).toBeGreaterThanOrEqual(0);
        expect(r.pHi[1]).toBeLessThan(0);
        expect(r.pLo[0]).toBe(r.lo);
        expect(r.pHi[0]).toBe(r.hi);
    });

    it('is never worse than bisection by more than a factor of two on a step function', () => {
        const f = (s: number) => (s < 0.3 ? 1 : -1);
        const b = bisect(f, 0, 1);
        const r = narrow(f, 0, 1);
        expect([r.lo, r.hi]).toEqual([b.lo, b.hi]);
        expect(r.reads).toBeLessThanOrEqual(2 * b.reads + 2);
    });

    it('reads a non-finite value as the class it has, and bisects', () => {
        const f = (s: number) => (s < 0.4 ? 1 : Number.NaN);
        const r = narrow(f, 0, 1);
        expect(f(r.lo) >= 0).toBe(true);
        expect(f(r.hi) >= 0).toBe(false);
    });

    it('stops once `enough` holds of the bracket, on the way to the same pair', () => {
        const f = (s: number) => 0.2 - s * s * s;
        const full = narrow(f, 0, 1);
        let reads = 0;
        const read: number[] = [];
        const at = (s: number) => { reads++; read.push(s); return s; };
        // Enough once the bracket is under 1e-3 wide.
        const r = narrowSignChange(at, f, { lo: 0, hi: 1, pLo: 0, pHi: 1 }, (lo, hi) => hi - lo < 1e-3);
        expect(r.hi - r.lo).toBeLessThan(1e-3);
        expect(reads).toBeLessThan(full.reads);
        expect(r.lo <= full.lo && full.hi <= r.hi).toBe(true);
        // The reads are the first ones of the full narrowing: `enough` only stops it.
        const again: number[] = [];
        narrowSignChange((s) => { again.push(s); return s; }, f, { lo: 0, hi: 1, pLo: 0, pHi: 1 });
        expect(again.slice(0, read.length)).toEqual(read);
    });

    it('narrows to rounding as before when `enough` never holds', () => {
        const f = (s: number) => Math.exp(8 * s) - 20;
        const r = narrowSignChange((s) => s, f, { lo: 0, hi: 1, pLo: 0, pHi: 1 }, () => false);
        const b = bisect(f, 0, 1);
        expect([r.lo, r.hi]).toEqual([b.lo, b.hi]);
    });
});
