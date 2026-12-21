/**
 * `PointMemo` keeps what a `Map` of tuples kept: the same keys (`-0` as
 * `0`, `NaN` as `NaN`), the same points, nothing new past its cap.
 */
import { describe, expect, it } from 'vitest';
import { PointMemo } from './PointMemo';

describe('PointMemo', () => {
    it('agrees with a Map of tuples through growth, repeats, -0, NaN and the cap', () => {
        let seed = 5;
        const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        const cap = 3000;
        const memo = new PointMemo(cap), map = new Map<number, [number, number]>();
        const keyOf = (): number => {
            const k = rnd();
            if (k < 0.02) return [0, -0, NaN, 1, -1][Math.floor(rnd() * 5)];
            if (k < 0.5) return Math.floor(rnd() * 4096) / 4096; // dyadic repeats
            return rnd();
        };
        for (let t = 0; t < 20_000; t++) {
            const s = keyOf();
            const want = map.get(s), got = memo.get(s);
            expect(got).toEqual(want);
            if (!want) {
                const x = rnd(), y = -rnd();
                const kept = memo.set(s, x, y);
                expect(kept).toBe(map.size < cap);
                if (map.size < cap) map.set(s, [x, y]);
            }
            expect(memo.size).toBe(map.size);
        }
        expect(memo.size).toBe(cap);
    });
});
