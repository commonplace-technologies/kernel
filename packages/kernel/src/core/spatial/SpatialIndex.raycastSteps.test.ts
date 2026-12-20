/**
 * `raycastSteps` (the perspective broadphase's stepped cone) and the
 * per-slot gather stamps behind every query: an item is returned once per
 * gather however many cells or pieces hold it, an id with several slots
 * is deduped by id, and a piece misses nothing its own `raycast` finds.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { SpatialIndex } from './SpatialIndex';

function field(): SpatialIndex {
    const idx = new SpatialIndex(1);
    for (let i = 0; i < 40; i++) {
        for (let j = 0; j < 6; j++) {
            idx.insert({ id: `v${i}_${j}`, position: new Vector3(i * 0.7, j - 3, 0.2 * (j % 3)), type: 'vertex' });
        }
        const a = new Vector3(i * 0.7, -4, 0), b = new Vector3(i * 0.7 + 3, 4, 1);
        idx.insert({ id: `e${i}`, position: a, type: 'edge', start: a, end: b } as never);
    }
    return idx;
}

const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('SpatialIndex.raycastSteps', () => {
    const o = new Vector3(-5, 0.3, 0.4), d = new Vector3(1, 0.02, 0).normalize();

    it('returns the union of its pieces, each item once', () => {
        const idx = field();
        const pieces = [
            { near: 0, far: 8, radius: 0.5 },
            { near: 8, far: 16, radius: 1.5 },
            { near: 16, far: Infinity, radius: 2.5 },
        ];
        const steps = ids(idx.raycastSteps(o, d, pieces));
        expect(new Set(steps).size).toBe(steps.length);
        const union = new Set<string>();
        for (const p of pieces) for (const id of ids(idx.raycast(o, d, p.near, p.far, p.radius))) union.add(id);
        expect(new Set(steps)).toEqual(union);
    });

    it('a stepped cone finds no less than one cylinder as wide as each piece', () => {
        const idx = field();
        const wide = new Set(ids(idx.raycast(o, d, 0, Infinity, 0.5)));
        const steps = new Set(ids(idx.raycastSteps(o, d, [{ near: 0, far: 10, radius: 0.5 }, { near: 10, far: Infinity, radius: 1 }])));
        for (const id of wide) expect(steps.has(id)).toBe(true);
    });

    it('an id held in several slots is returned once, by any query', () => {
        const idx = field();
        const p = new Vector3(2, 0.3, 0.4);
        idx.insert({ id: 'twice', position: p, type: 'vertex' });
        idx.insert({ id: 'twice', position: p.clone().add(new Vector3(0.6, 0, 0)), type: 'vertex' });
        const count = (xs: { id: string }[]) => xs.filter((x) => x.id === 'twice').length;
        expect(count(idx.raycast(o, d, 0, Infinity, 1))).toBe(1);
        expect(count(idx.raycastSteps(o, d, [{ near: 0, far: 7, radius: 1 }, { near: 7, far: Infinity, radius: 1 }]))).toBe(1);
        expect(count(idx.query(p, 2))).toBe(1);
        idx.remove('twice');
        expect(count(idx.query(p, 2))).toBe(0);
    });

    it('a stamp from one query does not hide an item from the next', () => {
        const idx = field();
        const first = ids(idx.raycast(o, d, 0, Infinity, 1));
        expect(ids(idx.raycast(o, d, 0, Infinity, 1))).toEqual(first);
        expect(ids(idx.query(new Vector3(3, 0, 0), 2)).length).toBeGreaterThan(0);
        expect(ids(idx.raycast(o, d, 0, Infinity, 1))).toEqual(first);
    });
});
