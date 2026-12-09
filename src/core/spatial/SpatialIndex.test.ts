/**
 * SpatialIndex regression tests — pins the bounded-iteration contract
 * of `SpatialIndex.raycast` under hostile inputs.
 *
 * Background. An earlier change (ambient selection handler)
 * called `spatialIndex.raycast(origin, dir, 0, Infinity)` to test whether
 * the cursor was over any `+1` instance under the active root. The
 * inherited DDA loop computed:
 *
 *     const dist = far - near;                                // Infinity
 *     const MAX_STEPS = Math.ceil(dist / cellSize) * 3 + 100; // Infinity
 *     while (tCurrent < dist && steps < MAX_STEPS) { ... }    // unbounded
 *
 * With both loop terminators saturated at Infinity, the loop iterated
 * across millions of empty cells until JavaScript Number precision gave
 * way. User-visible symptom: a single Cuboid in the scene, click empty
 * space to deselect → 168ms-per-click in the best case, full-page
 * "freeze" once accumulated state pushed the loop into truly pathological
 * territory. The freeze reproduced before any
 * ADR-060 code landed, proving the bug pre-dates ADR-060 and traces
 * back to an earlier introduction of the `far = Infinity` caller.
 *
 * Fix. Cap the effective ray length inside `SpatialIndex.raycast` so the
 * DDA loop terminates in a bounded number of steps regardless of caller
 * input. 100K world units is far beyond any realistic scene; finite-`far`
 * callers (e.g., the host's snapping, at 1000) see the original behavior
 * unchanged. The follow-up cleanup would tighten the offending
 * callers (the ambient selection handler; `HalfEdgeMesh.raycast` was
 * deleted by plan 122 H1) to pass scene-bound `far` distances, but the SpatialIndex cap is the
 * definitive defense — it cannot be bypassed by a future caller's typo.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { SpatialIndex } from './SpatialIndex';

describe('SpatialIndex.raycast — bounded-iteration contract', () => {
    it('returns quickly when `far = Infinity` (regression: the ambient selection handler freeze)', () => {
        // A tiny scene: one vertex item. The bug was NOT about finding
        // the item — it was about the DDA loop continuing to step
        // through empty space forever after the relevant cells were
        // visited. Pre-fix this test would never return.
        const idx = new SpatialIndex(1.0);
        idx.insert({
            id: 'v1',
            position: new Vector3(0, 0, 0),
            type: 'vertex',
        });

        const start = performance.now();
        const hits = idx.raycast(
            new Vector3(0, 0, -10),
            new Vector3(0, 0, 1),
            0,
            Infinity,
        );
        const elapsed = performance.now() - start;

        // The hit is still found (correctness preserved).
        expect(hits.some((h) => h.id === 'v1')).toBe(true);

        // The call returns in bounded time. 100ms is a generous ceiling
        // — on a modern dev machine the call completes in <5ms — but
        // it's tight enough that a regression to the unbounded loop
        // (which iterated for billions of steps) would fail
        // unambiguously rather than just slowing the suite.
        expect(elapsed).toBeLessThan(100);
    });

    it('returns quickly on a ray that hits nothing (worst case for the loop)', () => {
        // No items inserted. The DDA loop has no early-out from hits;
        // it must rely purely on the step / dist terminators. Pre-fix
        // this was the cleanest reproducer of the infinite loop.
        const idx = new SpatialIndex(1.0);

        const start = performance.now();
        const hits = idx.raycast(
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            0,
            Infinity,
        );
        const elapsed = performance.now() - start;

        expect(hits).toHaveLength(0);
        expect(elapsed).toBeLessThan(100);
    });

    it('still respects finite `far` bounds (no behavior change for bounded callers)', () => {
        // Inserted item is past the `far` cutoff — must NOT be returned.
        // Pre-fix this case worked fine because the bounded MAX_STEPS
        // tracked dist correctly; the test pins that the cap-at-100K
        // patch didn't change semantics for callers that already pass
        // finite `far`.
        const idx = new SpatialIndex(1.0);
        idx.insert({
            id: 'v-far',
            position: new Vector3(500, 0, 0),
            type: 'vertex',
        });

        const hits = idx.raycast(
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            0,
            100, // far = 100, item is at x=500 → out of range
        );

        expect(hits.some((h) => h.id === 'v-far')).toBe(false);
    });
});

/**
 * insertEdge bounded-work contract (ADR-056 gizmo hardening).
 *
 * `insertEdge`'s DDA rasterizes every grid cell a segment crosses. A
 * vertex moved/scaled to a huge magnitude (the gizmo prompt makes ~1e9
 * trivially typeable) produced an edge spanning ~1e9 cells — ~1e9 `Map`
 * inserts — which froze the app for ~5s and ballooned memory. The fix
 * caps the cell count: an edge longer than `MAX_EDGE_CELLS` (100K) falls
 * back to bounded waypoint sampling instead of an exhaustive walk.
 */
describe('SpatialIndex.insertEdge — bounded-work contract', () => {
    it('a huge-span edge inserts in bounded time (no ~1e9-cell rasterization)', () => {
        const idx = new SpatialIndex(1.0);

        const start = performance.now();
        idx.insert({
            id: 'huge-edge',
            position: new Vector3(0, 0, 0),
            type: 'edge',
            start: new Vector3(0, 0, 0),
            end: new Vector3(1e9, 0, 0), // ~1e9 cells at cellSize 1
        });
        const elapsed = performance.now() - start;

        // Pre-fix this took ~5s (1e9 Map inserts). The bounded fallback
        // touches at most a few hundred cells; 200ms is a generous ceiling
        // that a regression to the unbounded walk would blow past.
        expect(elapsed).toBeLessThan(200);
    });

    it('the huge edge is still queryable near BOTH endpoints', () => {
        const idx = new SpatialIndex(1.0);
        idx.insert({
            id: 'huge-edge',
            position: new Vector3(0, 0, 0),
            type: 'edge',
            start: new Vector3(0, 0, 0),
            end: new Vector3(1e9, 0, 0),
        });

        // Near the start endpoint.
        const nearStart = idx.query(new Vector3(0, 0, 0), 2);
        expect(nearStart.some((h) => h.id === 'huge-edge')).toBe(true);

        // Near the far endpoint — the bounded fallback always indexes the
        // terminal sample, so the edge is findable there too.
        const nearEnd = idx.query(new Vector3(1e9, 0, 0), 2);
        expect(nearEnd.some((h) => h.id === 'huge-edge')).toBe(true);
    });

    it('a normal edge still rasterizes exactly (every crossed cell indexed)', () => {
        // A 3-unit edge along X from (0,0,0) crosses cells x=0..3. The
        // exact DDA path is unchanged for spans ≤ MAX_EDGE_CELLS, so a
        // mid-segment query must still hit it.
        const idx = new SpatialIndex(1.0);
        idx.insert({
            id: 'short-edge',
            position: new Vector3(0, 0, 0),
            type: 'edge',
            start: new Vector3(0, 0, 0),
            end: new Vector3(3, 0, 0),
        });

        const mid = idx.query(new Vector3(1.5, 0, 0), 0.1);
        expect(mid.some((h) => h.id === 'short-edge')).toBe(true);
    });

    it('removing a huge edge clears all its cells (no leaked keys)', () => {
        const idx = new SpatialIndex(1.0);
        idx.insert({
            id: 'huge-edge',
            position: new Vector3(0, 0, 0),
            type: 'edge',
            start: new Vector3(0, 0, 0),
            end: new Vector3(1e9, 0, 0),
        });
        idx.remove('huge-edge');

        // After removal the edge is gone from both endpoints.
        expect(idx.query(new Vector3(0, 0, 0), 2).some((h) => h.id === 'huge-edge')).toBe(false);
        expect(idx.query(new Vector3(1e9, 0, 0), 2).some((h) => h.id === 'huge-edge')).toBe(false);
    });
});

/**
 * The same cap, for a curved edge's whole path. A circle of radius
 * 5e5 at unit cells has segments each under `MAX_EDGE_CELLS` but millions
 * of cells in all: one `makeCircleEdge` there took ~7 s.
 */
describe('SpatialIndex — a curved edge\'s path is capped as a whole', () => {
    const R = 5e5;
    const circle = (n: number) => Array.from({ length: n + 1 }, (_, i) => {
        const a = (i / n) * 2 * Math.PI;
        return new Vector3(R * Math.cos(a), R * Math.sin(a), 0);
    });

    it('a huge circle inserts in bounded time and is found at every vertex of its path', () => {
        const path = circle(64);
        const idx = new SpatialIndex(1.0);
        idx.edgeShape = (id) => (id === 'circle' ? { path } : null);
        const start = performance.now();
        idx.insert({ id: 'circle', position: path[0], type: 'edge', start: path[0], end: path[0] });
        // Pre-fix ~7 s (millions of cells); the cap is ~0.1 s of work.
        expect(performance.now() - start).toBeLessThan(2000);
        for (const p of path) expect(idx.query(p, 2).some((h) => h.id === 'circle')).toBe(true);
    });

    it('a curve under the cap is still walked exactly', () => {
        const idx = new SpatialIndex(1.0);
        const path = [new Vector3(0, 0, 0), new Vector3(10, 0, 0), new Vector3(10, 10, 0)];
        idx.edgeShape = () => ({ path });
        idx.insert({ id: 'bend', position: path[0], type: 'edge', start: path[0], end: path[2] });
        for (const p of [new Vector3(3.5, 0.2, 0), new Vector3(10.2, 6.5, 0)]) {
            expect(idx.query(p, 0.1).some((h) => h.id === 'bend')).toBe(true);
        }
    });
});

/**
 * 2026-09-14 perf pass — the raycast clips the walk to the occupied-cell
 * bounding box and collects only the leading (2r+1)² slab per step
 * instead of the full (2r+1)³ block. These pin the contract that made
 * that safe: every item within `radius` of the ray segment is still
 * returned (superset of the brute-force answer), a ray that misses the
 * occupied box returns nothing, a ray that starts far outside the box
 * still reaches it, and `clear()` resets the box.
 */
describe('SpatialIndex.raycast — bounding-box clip + slab collection', () => {
    function bruteForce(items: { id: string; position: Vector3 }[], origin: Vector3, dir: Vector3, near: number, far: number, radius: number): Set<string> {
        const d = dir.clone().normalize();
        const out = new Set<string>();
        for (const it of items) {
            const oc = it.position.clone().sub(origin);
            const t = Math.min(Math.max(oc.dot(d), near), far);
            const closest = origin.clone().addScaledVector(d, t);
            if (closest.distanceTo(it.position) <= radius) out.add(it.id);
        }
        return out;
    }

    it('returns every item within the search radius of the ray (superset of brute force), for random rays', () => {
        const idx = new SpatialIndex(1.0);
        const items: { id: string; position: Vector3 }[] = [];
        let seed = 20260914;
        const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        for (let i = 0; i < 400; i++) {
            const p = new Vector3(rnd() * 40 - 20, rnd() * 40 - 20, rnd() * 10 - 5);
            items.push({ id: `v${i}`, position: p });
            idx.insert({ id: `v${i}`, position: p, type: 'vertex' });
        }
        for (let k = 0; k < 40; k++) {
            const origin = new Vector3(rnd() * 200 - 100, rnd() * 200 - 100, rnd() * 100 + 20);
            const target = new Vector3(rnd() * 40 - 20, rnd() * 40 - 20, rnd() * 10 - 5);
            const dir = target.clone().sub(origin).normalize();
            const radius = 2.0;
            const expected = bruteForce(items, origin, dir, 0, 1000, radius);
            const got = new Set(idx.raycast(origin, dir, 0, 1000, radius).map((h) => h.id));
            for (const id of expected) expect(got.has(id), `missing ${id} on ray ${k}`).toBe(true);
        }
    });

    it('returns nothing, without walking, for a ray that misses the occupied box', () => {
        const idx = new SpatialIndex(1.0);
        for (let i = 0; i < 100; i++) idx.insert({ id: `v${i}`, position: new Vector3(i, 0, 0), type: 'vertex' });
        const start = performance.now();
        const hits = idx.raycast(new Vector3(0, 50, 0), new Vector3(1, 0, 0), 0, 100_000, 2.0);
        expect(hits).toHaveLength(0);
        expect(performance.now() - start).toBeLessThan(20);
    });

    it('reaches items when the ray starts far outside the occupied box', () => {
        const idx = new SpatialIndex(1.0);
        idx.insert({ id: 'v', position: new Vector3(3.5, 3.5, 0.5), type: 'vertex' });
        const hits = idx.raycast(new Vector3(-5000, 3.5, 0.5), new Vector3(1, 0, 0), 0, 100_000, 0.5);
        expect(hits.some((h) => h.id === 'v')).toBe(true);
    });

    it('clear() resets the occupied box so a later insert is found again', () => {
        const idx = new SpatialIndex(1.0);
        idx.insert({ id: 'a', position: new Vector3(100, 0, 0), type: 'vertex' });
        idx.clear();
        idx.insert({ id: 'b', position: new Vector3(-100, 0, 0), type: 'vertex' });
        const hits = idx.raycast(new Vector3(-200, 0, 0), new Vector3(1, 0, 0), 0, 1000, 0.5);
        expect(hits.map((h) => h.id)).toEqual(['b']);
    });
});

describe('SpatialIndex.raycast — wide radius: occupied-box clamp + probe budget', () => {
    function scatter(n: number, span: Vector3, seed0: number) {
        const idx = new SpatialIndex(1.0);
        const items: { id: string; position: Vector3 }[] = [];
        let seed = seed0;
        const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        for (let i = 0; i < n; i++) {
            const p = new Vector3(rnd() * span.x, rnd() * span.y, rnd() * span.z);
            items.push({ id: `v${i}`, position: p });
            idx.insert({ id: `v${i}`, position: p, type: 'vertex' });
        }
        return { idx, items, rnd };
    }
    function withinRadius(items: { id: string; position: Vector3 }[], origin: Vector3, dir: Vector3, radius: number): Set<string> {
        const d = dir.clone().normalize();
        const out = new Set<string>();
        for (const it of items) {
            const oc = it.position.clone().sub(origin);
            const t = Math.max(oc.dot(d), 0);
            if (origin.clone().addScaledVector(d, t).distanceTo(it.position) <= radius) out.add(it.id);
        }
        return out;
    }

    it('a WIDE radius is still a superset of brute force (the box clamp drops only empty cells)', () => {
        const { idx, items, rnd } = scatter(600, new Vector3(60, 60, 12), 20260920);
        for (let k = 0; k < 30; k++) {
            const origin = new Vector3(rnd() * 300 - 120, rnd() * 300 - 120, 80 + rnd() * 100);
            const target = new Vector3(rnd() * 60, rnd() * 60, rnd() * 12);
            const dir = target.clone().sub(origin).normalize();
            const radius = 9.5;
            const got = new Set(idx.raycast(origin, dir, 0, Infinity, radius).map(h => h.id));
            for (const id of withinRadius(items, origin, dir, radius)) {
                expect(got.has(id), `missing ${id} on ray ${k}`).toBe(true);
            }
        }
    });

    it('a flat model pays for its own depth, not for (2r+1)² of thin air', () => {
        const { idx } = scatter(800, new Vector3(100, 100, 0.5), 7);
        idx.raycast(new Vector3(50, 50, 200), new Vector3(0.2, 0.1, -1).normalize(), 0, Infinity, 10);
        const stats = idx.lastRaycastStats;
        expect(stats.cellRadius).toBe(10);
        // One cell deep: the seed block is ≤ 21×21×1 and each slab ≤ 21 (or
        // 21×21 for the single z-step that enters the layer).
        expect(stats.cellProbes).toBeLessThan(21 * 21 * 3);
    });

    it('a budget cuts the radius to fit, never below minRadius, and the probes respect it', () => {
        const { idx } = scatter(3000, new Vector3(100, 100, 40), 11);
        const origin = new Vector3(150, -120, 140);
        const dir = new Vector3(50, 50, 20).sub(origin).normalize();

        idx.raycast(origin, dir, 0, Infinity, 40);
        const unbudgeted = idx.lastRaycastStats.cellProbes;

        const budget = { maxCellProbes: 20_000, minRadius: 2 };
        idx.raycast(origin, dir, 0, Infinity, 40, budget);
        const stats = idx.lastRaycastStats;
        expect(stats.requestedCellRadius).toBe(40);
        expect(stats.cellRadius).toBeLessThan(40);
        expect(stats.cellRadius).toBeGreaterThanOrEqual(2);
        expect(stats.cellProbes).toBeLessThanOrEqual(budget.maxCellProbes);
        expect(unbudgeted).toBeGreaterThan(budget.maxCellProbes);
    });

    it('a budgeted query returns at least the minRadius query and at most the full one', () => {
        const { idx } = scatter(3000, new Vector3(100, 100, 40), 13);
        const origin = new Vector3(150, -120, 140);
        const dir = new Vector3(50, 50, 20).sub(origin).normalize();
        const ids = (hits: { id: string }[]) => new Set(hits.map(h => h.id));

        const floor = ids(idx.raycast(origin, dir, 0, Infinity, 2));
        const full = ids(idx.raycast(origin, dir, 0, Infinity, 40));
        const budgeted = ids(idx.raycast(origin, dir, 0, Infinity, 40, { maxCellProbes: 20_000, minRadius: 2 }));

        for (const id of floor) expect(budgeted.has(id)).toBe(true);
        for (const id of budgeted) expect(full.has(id)).toBe(true);
        expect(budgeted.size).toBeGreaterThan(floor.size);
    });

    it('a budget too small for even minRadius leaves the query AT minRadius (never narrower than before)', () => {
        const { idx } = scatter(3000, new Vector3(100, 100, 40), 17);
        const origin = new Vector3(150, -120, 140);
        const dir = new Vector3(50, 50, 20).sub(origin).normalize();
        idx.raycast(origin, dir, 0, Infinity, 40, { maxCellProbes: 10, minRadius: 2 });
        expect(idx.lastRaycastStats.cellRadius).toBe(2);
    });

    it('a budget that already fits changes nothing', () => {
        const { idx } = scatter(200, new Vector3(10, 10, 4), 19);
        const origin = new Vector3(5, 5, 50);
        const dir = new Vector3(0.01, 0.02, -1).normalize();
        const a = idx.raycast(origin, dir, 0, Infinity, 3).map(h => h.id).sort();
        const b = idx.raycast(origin, dir, 0, Infinity, 3, { maxCellProbes: 1e9, minRadius: 2 }).map(h => h.id).sort();
        expect(b).toEqual(a);
        expect(idx.lastRaycastStats.cellRadius).toBe(3);
    });

    it('getOccupiedBounds covers every inserted item; null when empty', () => {
        const empty = new SpatialIndex(1.0);
        expect(empty.getOccupiedBounds()).toBeNull();
        const { idx, items } = scatter(100, new Vector3(30, 20, 10), 23);
        const b = idx.getOccupiedBounds()!;
        for (const it of items) {
            expect(it.position.x).toBeGreaterThanOrEqual(b.min.x);
            expect(it.position.x).toBeLessThanOrEqual(b.max.x);
            expect(it.position.z).toBeGreaterThanOrEqual(b.min.z);
            expect(it.position.z).toBeLessThanOrEqual(b.max.z);
        }
    });
});

describe('SpatialIndex.raycast — a floor of many fine cells gives way', () => {
    // A part 0.5 wide indexed at 1/32 cells, then a site drawn round it
    // without indexing again: honoring a 2-unit floor would walk a slab
    // 129 cells wide along 3,200 cells of the site.
    function grown(): SpatialIndex {
        const idx = new SpatialIndex(1 / 32);
        let n = 0;
        for (let x = 0; x <= 0.5; x += 0.05) {
            for (let y = 0; y <= 0.5; y += 0.05) idx.insert({ id: `p${n++}`, position: new Vector3(x, y, 0.1), type: 'vertex' });
        }
        for (const [a, b] of [[[-50, -50, 0], [50, -50, 0]], [[50, -50, 0], [50, 50, 0]], [[50, 50, 0], [-50, 50, 0]], [[-50, 50, 0], [-50, -50, 0]], [[-50, -50, 0], [-50, -50, 4]]]) {
            idx.insert({ id: `e${n++}`, position: new Vector3(...a), type: 'edge', start: new Vector3(...a), end: new Vector3(...b) } as never);
        }
        return idx;
    }

    it('stays within FLOOR_PROBE_CAP budgets, and keeps at least the unit-cell floor', () => {
        const idx = grown();
        const budget = { maxCellProbes: 20_000, minRadius: 2 };
        idx.raycast(new Vector3(-60, -40, 1), new Vector3(1, 0.7, 0).normalize(), 0, 500, 2, budget);
        const s = idx.lastRaycastStats;
        expect(s.requestedCellRadius).toBe(64);
        expect(s.cellRadius).toBeLessThan(64);
        expect(s.cellRadius).toBeGreaterThanOrEqual(2);
        expect(s.cellProbes).toBeLessThanOrEqual(8 * budget.maxCellProbes);
    });

    it('at unit cells the floor holds whatever the walk costs', () => {
        const idx = new SpatialIndex(1);
        for (let i = 0; i < 400; i++) idx.insert({ id: `v${i}`, position: new Vector3(i % 20 * 10, Math.floor(i / 20) * 10, (i % 7) * 10), type: 'vertex' });
        const budget = { maxCellProbes: 10, minRadius: 3 };
        idx.raycast(new Vector3(-5, -5, 30), new Vector3(1, 1, 0).normalize(), 0, 500, 3, budget);
        expect(idx.lastRaycastStats.cellRadius).toBe(3);
    });
});
