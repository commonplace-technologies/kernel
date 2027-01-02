// scripts/corpus/bspCount.mjs: the nightly BSP engine count, the lines the scoreboard reads.
import { describe, expect, it } from 'vitest';

interface Count { calls: number; cases: number; alone: number; fallback: number; codes: Record<string, number>; refused: number }
interface BspCountModule {
    bspCount(outcomes: unknown[]): Count;
    bspCountLine(source: string, suite: string, sha: string, b: Count): string;
    bspCountTotalLine(source: string, sha: string, counts: Count[]): string;
}
const load = async (): Promise<BspCountModule> => (await import('../../scripts/corpus/bspCount.mjs')) as BspCountModule;

describe('bspCount', () => {
    it('counts a case only where the BSP engine answered, not where the exact engine only refused', async () => {
        const { bspCount } = await load();
        const b = bspCount([
            { bsp: { alone: 1, fallback: {}, refused: {} } },
            { bsp: { alone: 0, fallback: { 'imprint:x': 2 }, refused: {} } },
            { bsp: { alone: 0, fallback: {}, refused: { 'sew:y': 1 } } },
            {},
        ]);
        expect(b).toMatchObject({ calls: 3, cases: 2, alone: 1, fallback: 2, refused: 1 });
    });

    it('orders the codes most first, then by name, and sums the total line over suites', async () => {
        const { bspCount, bspCountLine, bspCountTotalLine } = await load();
        const a = bspCount([{ bsp: { alone: 0, fallback: { b: 1, a: 1, c: 3 }, refused: {} } }]);
        expect(Object.keys(a.codes)).toEqual(['c', 'a', 'b']);
        const line = bspCountLine('corpus', 'abc', 'f00', a);
        expect(line.startsWith('bsp-count ')).toBe(true);
        expect(JSON.parse(line.slice('bsp-count '.length))).toEqual({ source: 'corpus', suite: 'abc', sha: 'f00', calls: 5, cases: 1, alone: 0, fallback: 5, codes: { c: 3, a: 1, b: 1 } });
        const b = bspCount([{ bsp: { alone: 2, fallback: {}, refused: {} } }]);
        const total = bspCountTotalLine('corpus', 'f00', [a, b]);
        expect(JSON.parse(total.slice('bsp-count-total '.length))).toEqual({ source: 'corpus', sha: 'f00', suites: 2, calls: 7, cases: 2, alone: 2, fallback: 5 });
    });
});
