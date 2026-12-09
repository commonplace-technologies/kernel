/**
 * ADR-122 P1 — the flat spatial index answers exactly as the `Map`-of-`Set`s
 * index it replaced (`SpatialIndex.reference.testutil.ts`).
 *
 * Both indexes see the same random sequence of inserts, updates and
 * removes: vertices, faces, straight edges, curved edges with a center
 * point (`edgeShape`), an item inserted twice, two items under one id,
 * edges long enough to span hundreds of cells, the occasional `clear`,
 * and now and then the flat index's `trim`. After every step each query
 * (`query`, `queryBox`, `raycast` with and without a radius and a budget,
 * `getOccupiedBounds`) must return the same item objects in the same
 * order, with the same work counters. Wide boxes and radii (more cells
 * than the cell table holds) take the occupied-cell path of `collectBox`. With an `itemSource` (ADR-122 P1 slice 2) the index keeps
 * the items it can make again as ids, and must still answer the same.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { SpatialIndex, type SpatialItem } from './SpatialIndex';
import { ReferenceSpatialIndex } from './SpatialIndex.reference.testutil';

function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function run(seed: number, steps: number, cellSize: number, withSource = false): void {
    const r = rng(seed);
    const flat = new SpatialIndex(cellSize);
    const ref = new ReferenceSpatialIndex(cellSize);
    const span = 12;
    const point = () => new Vector3((r() - 0.5) * span, (r() - 0.5) * span, (r() - 0.5) * span * 0.5);

    // Curved edges: a polyline bowed off the chord, and its center.
    const shapes = new Map<string, { path: Vector3[]; also?: Vector3[] }>();
    const edgeShape = (id: string) => shapes.get(id) ?? null;
    flat.edgeShape = edgeShape;
    (ref as unknown as { edgeShape: typeof edgeShape }).edgeShape = edgeShape;

    const live = new Map<string, SpatialItem>();
    // ADR-122 P1 slice 2: the items an owner can make again are kept as
    // ids. Here the owner is `live`, so an item is made again exactly
    // while it is the live one under its id.
    if (withSource) {
        flat.itemSource = {
            holds: (item) => live.get(item.id) === item,
            make: (id, type) => {
                const item = live.get(id);
                return item?.type === type ? item : undefined;
            },
        };
    }
    let next = 0;
    const makeItem = (id: string): SpatialItem => {
        const k = r();
        if (k < 0.3) return { id, position: point(), type: 'vertex' };
        if (k < 0.45) return { id, position: point(), type: 'face' };
        const start = point();
        const end = r() < 0.05 ? start.clone().add(new Vector3(400 * (r() - 0.5), 3, 1)) : point();
        if (r() < 0.25) {
            const mid = start.clone().lerp(end, 0.5).add(new Vector3(r() * 3, r() * 3, r()));
            const path = [start, start.clone().lerp(mid, 0.5), mid, mid.clone().lerp(end, 0.5), end];
            shapes.set(id, r() < 0.5 ? { path, also: [mid.clone().add(new Vector3(0, 0, 2))] } : { path });
        } else {
            shapes.delete(id);
        }
        return { id, position: start, type: 'edge', start, end };
    };

    const both = (f: (i: SpatialIndex | ReferenceSpatialIndex) => void) => { f(flat); f(ref); };

    for (let step = 0; step < steps; step++) {
        const k = r();
        if (k < 0.45 || live.size === 0) {
            const id = `i${next++}`;
            const item = makeItem(id);
            live.set(id, item);
            both((i) => i.insert(item as never));
        } else if (k < 0.65) {
            const ids = [...live.keys()];
            const id = ids[Math.floor(r() * ids.length)];
            const item = makeItem(id);
            live.set(id, item);
            both((i) => i.update(item as never));
        } else if (k < 0.85) {
            const ids = [...live.keys()];
            const id = ids[Math.floor(r() * ids.length)];
            live.delete(id);
            both((i) => i.remove(id));
        } else if (k < 0.92) {
            // The same object inserted again, without a remove.
            const ids = [...live.keys()];
            const item = live.get(ids[Math.floor(r() * ids.length)])!;
            both((i) => i.insert(item as never));
        } else if (k < 0.99) {
            // A second object under an id already indexed.
            const ids = [...live.keys()];
            const id = ids[Math.floor(r() * ids.length)];
            const item = makeItem(id);
            both((i) => i.insert(item as never));
        } else {
            live.clear();
            both((i) => i.clear());
        }

        // The bulk-build trim, at random: the columns grow again after it.
        if (r() < 0.03) flat.trim();

        const c = point();
        const rad = r() * 3;
        expect(flat.query(c, rad), `query, step ${step}`).toEqual(ref.query(c, rad));
        const lo = point(), hi = lo.clone().add(new Vector3(r() * 6, r() * 6, r() * 6));
        expect(flat.queryBox(lo, hi), `queryBox, step ${step}`).toEqual(ref.queryBox(lo, hi));
        // A box with more cells than the cell table: read off the occupied cells.
        const wideLo = point().multiplyScalar(2), wideHi = wideLo.clone().add(new Vector3(r() * 30, r() * 30, r() * 30));
        expect(flat.queryBox(wideLo, wideHi), `wide queryBox, step ${step}`).toEqual(ref.queryBox(wideLo, wideHi));
        const wide = r() * 20;
        expect(flat.query(c, wide), `wide query, step ${step}`).toEqual(ref.query(c, wide));
        const o = point().multiplyScalar(3), d = point().normalize();
        const radius = r() < 0.3 ? 0 : r() * 4;
        const budget = r() < 0.5 ? { maxCellProbes: 40 + Math.floor(r() * 400), minRadius: r() } : undefined;
        const far = r() < 0.2 ? Infinity : 60;
        expect(flat.raycast(o, d, 0, far, radius, budget), `raycast, step ${step}`)
            .toEqual(ref.raycast(o, d, 0, far, radius, budget));
        expect(flat.lastRaycastStats).toEqual(ref.lastRaycastStats);
        expect(flat.getOccupiedBounds()).toEqual(ref.getOccupiedBounds());
    }
}

describe('ADR-122 P1: the flat spatial index answers as the old one did', () => {
    it.each([1, 2, 3, 4, 5, 6])('random edits and queries, seed %i', (seed) => {
        run(seed, 600, seed % 2 === 0 ? 1.0 : 0.5);
    });

    it.each([1, 2, 3])('the same, with vertex and edge items kept as ids, seed %i', (seed) => {
        run(seed, 600, seed % 2 === 0 ? 1.0 : 0.5, true);
    });

    it('returns the same item objects, in insertion order within a cell', () => {
        const flat = new SpatialIndex(1);
        const a: SpatialItem = { id: 'a', position: new Vector3(0.5, 0.5, 0.5), type: 'vertex' };
        const b: SpatialItem = { id: 'b', position: new Vector3(0.6, 0.5, 0.5), type: 'vertex' };
        flat.insert(a);
        flat.insert(b);
        flat.update(a);
        const hits = flat.query(new Vector3(0.5, 0.5, 0.5), 0.1);
        expect(hits[0]).toBe(b);
        expect(hits[1]).toBe(a);
    });
});
