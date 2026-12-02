/**
 * Plan 080 A3: the grid index (`IdGrid`) only narrows the weld, T-junction
 * and crossing scans; the arrangement it builds must be the one the full
 * scans build, id for id and cell for cell. Every script here is replayed
 * on an indexed and an unindexed `Arrangement2D` and the two compared
 * after each step: vertices (id and position), fragments (id, ends,
 * owners, curve), each stroke's fragments (`fragmentsOwnedBy`), the
 * structure's cycles and cells, and the near-coincidence query. The scripts are seeded and large enough that the
 * grid is built, rebuilt and full of dead entries (splits, erases).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Arrangement2D, type SegmentId } from './Arrangement2D';
import type { Curve2D } from './Curve2D';
import type { Pt } from './predicates';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

type Op =
    | { op: 'seg'; a: Pt; b: Pt }
    | { op: 'arc'; c: Curve2D }
    | { op: 'remove'; k: number }
    | { op: 'fragments'; k: number }
    | { op: 'near'; a: Pt; b: Pt; band: number };

/**
 * A street grid with braces, near-coincident re-draws, collinear
 * overlaps, T-junctions, erases of strokes and of fragments, and (with
 * `arcs`) circles and arcs across it.
 */
function script(seed: number, steps: number, arcs: boolean): Op[] {
    const rand = mulberry32(seed);
    const G = 12;
    const pt = (): Pt => {
        const r = rand();
        const x = Math.floor(rand() * (G + 1));
        const y = Math.floor(rand() * (G + 1));
        if (r < 0.6) return { x, y };
        if (r < 0.8) return { x: x + rand(), y: y + rand() };
        // A hair off a lattice point: the weld decides.
        return { x: x + (rand() - 0.5) * 1e-9, y: y + (rand() - 0.5) * 1e-9 };
    };
    const ops: Op[] = [];
    for (let i = 0; i < steps; i++) {
        const r = rand();
        if (r < 0.06) ops.push({ op: 'remove', k: Math.floor(rand() * 1e9) });
        else if (r < 0.1) ops.push({ op: 'fragments', k: Math.floor(rand() * 1e9) });
        else if (r < 0.14) ops.push({ op: 'near', a: pt(), b: pt(), band: 1e-4 });
        else if (arcs && r < 0.2) {
            const cx = rand() * G;
            const cy = rand() * G;
            const radius = 0.3 + rand() * 3;
            const full = rand() < 0.5;
            ops.push({ op: 'arc', c: { kind: 'arc', cx, cy, r: radius, a0: rand() * 6, sweep: full ? 2 * Math.PI : 0.5 + rand() * 4 } });
        } else if (r < 0.45) {
            // A long line across the lattice (crosses many fragments).
            const y = Math.floor(rand() * (G + 1));
            ops.push(rand() < 0.5 ? { op: 'seg', a: { x: 0, y }, b: { x: G, y } } : { op: 'seg', a: { x: y, y: 0 }, b: { x: y, y: G } });
        } else {
            const a = pt();
            const b = rand() < 0.5 ? { x: a.x + Math.floor(rand() * 3) - 1, y: a.y + Math.floor(rand() * 3) - 1 } : pt();
            ops.push({ op: 'seg', a, b });
        }
    }
    return ops;
}

function snapshot(arr: Arrangement2D, ids: readonly SegmentId[]): string {
    const frags = arr.allFragments().map((f) => ({
        id: f.id, a: f.a, b: f.b, owners: f.ownerCount, curve: f.curve ?? null,
        pa: arr.vertexPosition(f.a), pb: arr.vertexPosition(f.b),
    }));
    const s = arr.structure();
    const cycles = s.cycles.map((c) => c.map((d) => `${d.frag}${d.forward ? '+' : '-'}`).join(' '));
    const cells = s.cells.map((c) => ({ id: c.cell.id, area: c.cell.area, outer: c.outerCycle, holes: c.holeCycles }));
    const owned = ids.map((id) => arr.fragmentsOwnedBy(id).map((f) => f.id));
    return JSON.stringify({ frags, cycles, cells, owned, n: [arr.vertexCount, arr.fragmentCount] });
}

function replay(ops: readonly Op[], index: boolean, check: (step: number, snap: string, near: boolean | null) => void): void {
    const arr = new Arrangement2D({ index });
    const ids: SegmentId[] = [];
    ops.forEach((o, step) => {
        let near: boolean | null = null;
        switch (o.op) {
            case 'seg': ids.push(arr.insertSegment(o.a, o.b)); break;
            case 'arc': ids.push(arr.insertCurve(o.c)); break;
            case 'remove': if (ids.length) arr.removeSegment(ids.splice(o.k % ids.length, 1)[0]); break;
            case 'fragments': {
                const fr = arr.allFragments();
                if (fr.length) arr.removeFragments([fr[o.k % fr.length].id, fr[(o.k >> 3) % fr.length].id]);
                break;
            }
            case 'near': near = arr.hasUnweldedNearCoincidence(o.a, o.b, o.band); break;
        }
        check(step, step % 25 === 24 || step === ops.length - 1 ? snapshot(arr, ids) : '', near);
    });
}

function expectSame(ops: readonly Op[]): void {
    const plain: Array<[string, boolean | null]> = [];
    replay(ops, false, (_, snap, near) => plain.push([snap, near]));
    replay(ops, true, (step, snap, near) => {
        expect(near, `near-coincidence at step ${step}`).toBe(plain[step][1]);
        if (snap) expect(snap, `state after step ${step}`).toBe(plain[step][0]);
    });
}

describe('plan 080 A3: the indexed arrangement is the unindexed one', () => {
    for (const seed of [1, 2, 3, 0xC0FFEE, 20261125]) {
        it(`lines, erases and near-coincidence queries (seed ${seed})`, () => {
            expectSame(script(seed, 400, false));
        }, 120_000);
    }
    for (const seed of [7, 8]) {
        it(`with arcs and circles (seed ${seed})`, () => {
            expectSame(script(seed, 250, true));
        }, 120_000);
    }

    it('a 40 × 40 street grid with braces (the perf bench shape)', () => {
        const ops: Op[] = [];
        for (let i = 0; i <= 40; i++) {
            for (let j = 0; j < 40; j++) {
                ops.push({ op: 'seg', a: { x: i, y: j }, b: { x: i, y: j + 1 } });
                ops.push({ op: 'seg', a: { x: j, y: i }, b: { x: j + 1, y: i } });
            }
        }
        for (let k = 0; k < 30; k++) ops.push({ op: 'seg', a: { x: k + 0.3, y: 3.3 }, b: { x: k + 2.3, y: 5.3 } });
        expectSame(ops);
    }, 120_000);
});
