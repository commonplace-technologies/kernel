/**
 * `joinCollinearLines`: straight pieces on one face lying along one line
 * and overlapping become one piece from the first end to the last
 * (fuzz hunt bucket d51db0e2ea, issue 125: a cylinder's flat side lying in
 * a box's top laid one cut there, its cap crossing the top laid another
 * along part of it, and the imprint refused `imprint:unpartnered`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face } from './HalfEdgeMesh';
import type { ImprintCurve } from './Imprint';
import { LINE_CURVE } from './EdgeCurve';
import { joinCollinearLines } from './ImprintCollinearLines';

const line = (a: [number, number, number], b: [number, number, number]): ImprintCurve =>
    ({ curve: LINE_CURVE, start: new Vector3(...a), end: new Vector3(...b) });
const face = { id: 'top' } as Face;
const ends = (c: ImprintCurve) => [c.start.toArray(), c.end.toArray()];

describe('joinCollinearLines', () => {
    it('joins two straight pieces that overlap in part, running the first one\'s way', () => {
        const overlap = line([-0.5, 0.5, 2.5], [1, 0.5, 2.5]);
        const crossing = line([2.5, 0.5, 2.5], [0.5, 0.5, 2.5]);
        const m = new Map([[face, [overlap, crossing]]]);
        const edges = new Set([overlap]);
        expect(joinCollinearLines([m], 1e-6, edges)).toBe(1);
        const list = m.get(face)!;
        expect(list).toHaveLength(1);
        expect(ends(list[0])).toEqual([[-0.5, 0.5, 2.5], [2.5, 0.5, 2.5]]);
        expect(edges.has(list[0])).toBe(true);
    });

    it('makes one piece of two copies of a line', () => {
        const m = new Map([[face, [line([1, 0.5, 2.5], [1, 1, 2.5]), line([1, 1, 2.5], [1, 0.5, 2.5])]]]);
        expect(joinCollinearLines([m], 1e-6)).toBe(1);
        expect(m.get(face)).toHaveLength(1);
    });

    it('leaves lines that only meet end to end, lines side by side, and lines crossing', () => {
        const list = [
            line([0, 0, 0], [1, 0, 0]), line([1, 0, 0], [2, 0, 0]),
            line([0, 1e-3, 0], [2, 1e-3, 0]),
            line([0.5, -1, 0], [0.5, 1, 0]),
        ];
        const m = new Map([[face, [...list]]]);
        expect(joinCollinearLines([m], 1e-6)).toBe(0);
        expect(m.get(face)).toEqual(list);
    });

    it('does not change a piece another face shares', () => {
        const shared = line([2.5, 0.5, 2.5], [0.5, 0.5, 2.5]);
        const other = { id: 'cap' } as Face;
        const m = new Map([[face, [line([-0.5, 0.5, 2.5], [1, 0.5, 2.5]), shared]], [other, [shared]]]);
        joinCollinearLines([m], 1e-6);
        expect(m.get(other)).toEqual([shared]);
        expect(ends(shared)).toEqual([[2.5, 0.5, 2.5], [0.5, 0.5, 2.5]]);
    });
});
