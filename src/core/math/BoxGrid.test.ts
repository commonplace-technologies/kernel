/**
 * The box grid hands a point every box (padded) that holds it, ascending,
 * as a scan of every box finds: boxes of many sizes, points inside, on
 * padded faces, and outside the union.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { boxGrid, type GridBox } from './BoxGrid';

let seed = 5;
const rnd = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + ((b - a) * seed) / 2147483647; };

describe('boxGrid', () => {
    it('400 boxes: the boxes holding a point are among its candidates, in order', () => {
        const boxes: GridBox[] = [];
        for (let i = 0; i < 400; i++) {
            const c = [rnd(0, 10), rnd(0, 10), rnd(0, 1)], h = [rnd(0, i % 7 === 0 ? 5 : 0.3), rnd(0, 0.3), rnd(0, 0.5)];
            boxes.push({ lo: c.map((x, k) => x - h[k]), hi: c.map((x, k) => x + h[k]) });
        }
        const pad = (i: number) => (i % 3) * 0.01;
        const near = boxGrid(boxes, pad);
        const holds = (i: number, p: Vector3) => [p.x, p.y, p.z].every((x, k) => x >= boxes[i].lo[k] - pad(i) && x <= boxes[i].hi[k] + pad(i));
        for (let n = 0; n < 4000; n++) {
            let p = new Vector3(rnd(-1, 11), rnd(-1, 11), rnd(-1, 2));
            if (n % 5 === 0) { const b = boxes[n % 400]; p = new Vector3(b.hi[0] + pad(n % 400), p.y, p.z); }
            const got = near(p);
            const want = boxes.map((_, i) => i).filter((i) => holds(i, p));
            expect(want.every((i) => got.includes(i))).toBe(true);
            expect([...got].sort((a, b) => a - b)).toEqual(got);
        }
    });
});
