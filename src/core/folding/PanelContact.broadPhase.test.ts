/**
 * The contact check's broad phase (`PanelContact.nearPairs`): sorting the
 * panels' boxes along one axis and sweeping finds every pair whose boxes
 * meet, in the order the pairs are listed, so the check tests the same
 * pairs in the same order as testing every pair would.
 */
import { describe, expect, it } from 'vitest';
import { miuraSheet } from './FoldSheet.testutil';
import { PanelContact } from './PanelContact';

/** The private parts the test reads. */
interface Inside {
    pairs: Uint32Array;
    box: Float64Array;
    place(positions: Float64Array): void;
    accept(): void;
    nearPairs(swept: boolean): Int32Array;
    boxesMeet(a: number, other: Float64Array, o: number, swept: boolean): boolean;
}

/** mulberry32. */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Every pair whose boxes meet, tested one by one as the check did before its broad phase. */
function everyPair(c: Inside, swept: boolean): number[] {
    const out: number[] = [];
    const bb = new Float64Array(6);
    for (let k = 0; k < c.pairs.length / 2; k++) {
        const a = c.pairs[k * 2], b = c.pairs[k * 2 + 1];
        if (!swept) {
            if (c.boxesMeet(a, c.box, b * 6, false)) out.push(k);
            continue;
        }
        const last = (c as unknown as { lastBox: Float64Array }).lastBox;
        for (let d = 0; d < 3; d++) {
            bb[d] = Math.min(c.box[b * 6 + d], last[b * 6 + d]);
            bb[3 + d] = Math.max(c.box[b * 6 + 3 + d], last[b * 6 + 3 + d]);
        }
        if (c.boxesMeet(a, bb, 0, true)) out.push(k);
    }
    return out;
}

describe('PanelContact broad phase', () => {
    it('finds exactly the pairs whose boxes meet, rising, at rest, crumpled and swept', () => {
        const f = miuraSheet(6, 6);
        const contact = new PanelContact(f.sheet);
        const c = contact as unknown as Inside;
        const rest = f.sheet.positions;
        const random = rng(17);
        let checked = 0;
        for (let trial = 0; trial < 40; trial++) {
            // Squeeze the sheet towards a ball by a random amount and jitter it, so boxes cross in every way.
            const squeeze = random();
            const x = Float64Array.from(rest, (v) => v * (1 - 0.9 * squeeze) + (random() - 0.5) * 0.6 * squeeze);
            c.place(x);
            const flat = [...c.nearPairs(false)];
            expect(flat).toEqual(everyPair(c, false));
            c.accept();
            const y = Float64Array.from(x, (v) => v + (random() - 0.5) * 0.2);
            c.place(y);
            const swept = [...c.nearPairs(true)];
            expect(swept).toEqual(everyPair(c, true));
            checked += flat.length + swept.length;
        }
        // The trials are not all trivially empty or full.
        expect(checked).toBeGreaterThan(0);
        expect(checked).toBeLessThan(80 * (c.pairs.length / 2));
    });

    it('agrees with testing every pair when positions are not numbers', () => {
        const f = miuraSheet(3, 3);
        const c = new PanelContact(f.sheet) as unknown as Inside;
        const x = Float64Array.from(f.sheet.positions);
        x[4] = NaN;
        c.place(x);
        expect([...c.nearPairs(false)]).toEqual(everyPair(c, false));
        x.fill(NaN);
        c.place(x);
        expect([...c.nearPairs(false)]).toEqual(everyPair(c, false));
    });
});
