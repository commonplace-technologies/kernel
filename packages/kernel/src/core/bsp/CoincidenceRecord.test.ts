/**
 * ADR-309 D3: the vertices a Boolean judges one point form classes, so the
 * judgment is transitive, and a class may not reach past a vertex judged
 * apart from it (Segal's near value).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { CoincidenceRecord } from './CoincidenceRecord';

function points(...xs: number[]): Vertex[] {
    const m = new HalfEdgeMesh();
    return xs.map((x) => m.addVertex(new Vector3(x, 0, 0)));
}

describe('CoincidenceRecord', () => {
    const band = (): number => 1e-6;

    it('holds a decision once: one point is the same point from either side', () => {
        const [a, b] = points(0, 5e-7);
        const r = new CoincidenceRecord(band);
        expect(r.join(a, b, 's1')).toBeNull();
        expect(r.same(a, b)).toBe(true);
        expect(r.same(b, a)).toBe(true);
        expect(r.join(b, a, 's2')).toBeNull();
        expect(r.classes()).toHaveLength(1);
    });

    it('refuses a chain whose ends stand farther apart than their band', () => {
        // a near b, b near c, a not near c: approximate coincidence is not transitive.
        const [a, b, c] = points(0, 8e-7, 1.6e-6);
        const r = new CoincidenceRecord(band);
        expect(r.join(a, b, 's1')).toBeNull();
        const no = r.join(b, c, 's2');
        expect(no).not.toBeNull();
        expect(no!.at).toBe('s2');
        expect(new Set([no!.u, no!.v])).toEqual(new Set([a, c]));
        expect(no!.gap).toBeCloseTo(1.6e-6, 15);
        // The refused decision leaves the record as it was.
        expect(r.same(b, c)).toBe(false);
        expect(r.classes()).toEqual([[a, b]]);
    });

    it('refuses a class that reaches past a vertex judged apart', () => {
        // a and b judged one point 9e-7 apart; c, outside the class, lies 4e-7 from a.
        const [a, b, c] = points(0, 9e-7, -4e-7);
        const r = new CoincidenceRecord(band);
        expect(r.join(a, b, 's1')).toBeNull();
        const no = r.nearValueContradiction([a, b, c], 1e-7);
        expect(no).not.toBeNull();
        expect(no!.u).toBe(a);
        expect(no!.v).toBe(c);
        expect(no!.at).toBe('s1');
    });

    it('leaves alone a vertex within the floor, or farther than the class is wide', () => {
        const [a, b, c, d] = points(0, 9e-7, -5e-8, 2.5e-6);
        const r = new CoincidenceRecord(band);
        r.join(a, b, 's1');
        expect(r.nearValueContradiction([a, b, c, d], 1e-7)).toBeNull();
    });

    it('reads no grid when every class is narrower than the floor', () => {
        const [a, b, c] = points(0, 1e-9, 2e-9);
        const r = new CoincidenceRecord(band);
        r.join(a, b, 's1');
        expect(r.nearValueContradiction([a, b, c], 1e-7)).toBeNull();
    });

    it('decides the same in every frame and order', () => {
        const xs = [0, 9e-7, -4e-7];
        for (const [turn, order] of [[0, [0, 1]], [1.1, [1, 0]], [2.7, [0, 1]]] as const) {
            const m = new HalfEdgeMesh();
            const off = new Vector3(1e3, -2e3, 7);
            const v = xs.map((x) => m.addVertex(new Vector3(x * Math.cos(turn), x * Math.sin(turn), 0).add(off)));
            const r = new CoincidenceRecord(band);
            r.join(v[order[0]], v[order[1]], 's1');
            const no = r.nearValueContradiction([v[2], v[1], v[0]], 1e-7);
            expect(no?.v).toBe(v[2]);
        }
    });
});
