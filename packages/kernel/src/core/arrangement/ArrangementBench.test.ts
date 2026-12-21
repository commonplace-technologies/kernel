/**
 * Plan 080 consolidation, slice A0 (plan 080):
 * draw and erase latency on a growing flat plane, and how many whole-mesh
 * copies (`HalfEdgeMesh.clone`) one gesture makes. Read-only: it measures
 * the routed draw (`sketchDrawSegment`, the Line tool's call) and
 * `eraseEdges` as they are.
 *
 * Off by default: `ARRANGEMENT_BENCH=1 npx vitest run
 * packages/kernel/src/core/arrangement/ArrangementBench.test.ts`. Prints one table to
 * stdout. `ARRANGEMENT_BENCH_SIZES=10,25,50` picks the grid sizes
 * (k lines each way, about 2k(k+1) edges).
 */
import { describe, it, expect, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vertex } from '../half-edge/HalfEdgeMesh';
import { eraseEdges } from '../controller/EraseController';
import { sketchDrawSegment } from './ArrangementFaceSync';

const ON = process.env.ARRANGEMENT_BENCH === '1';
const SIZES = (process.env.ARRANGEMENT_BENCH_SIZES ?? '10,25,50')
    .split(',').map((s) => Number.parseInt(s, 10)).filter((n) => n > 0);

function log(line: string): void {
    process.stdout.write(`${line}\n`);
}

function weld(mesh: HalfEdgeMesh, x: number, y: number): Vertex {
    const pos = new Vector3(x, y, 0);
    return mesh.findVertexAt(pos, 1e-6) ?? mesh.addVertex(pos);
}

function draw(mesh: HalfEdgeMesh, a: [number, number], b: [number, number]): void {
    sketchDrawSegment(mesh, weld(mesh, a[0], a[1]), weld(mesh, b[0], b[1]));
}

function edgeCount(mesh: HalfEdgeMesh): number {
    return mesh.halfEdges.size / 2;
}

function median(xs: number[]): number {
    const s = [...xs].sort((p, q) => p - q);
    return s[Math.floor(s.length / 2)] ?? NaN;
}

interface Sample { ms: number; clones: number }

function timed(fn: () => void, clone: { mock: { calls: unknown[] } }): Sample {
    const c0 = clone.mock.calls.length;
    const t0 = performance.now();
    fn();
    return { ms: performance.now() - t0, clones: clone.mock.calls.length - c0 };
}

/**
 * A k × k grid of unit squares drawn as full-length lines (each one
 * crossing the lines already there), then probes on the finished plane:
 * a chord across one cell, a diagonal across the whole grid, and erasing
 * one interior edge.
 */
function benchGrid(k: number): string {
    const clone = vi.spyOn(HalfEdgeMesh.prototype, 'clone');
    try {
        const mesh = new HalfEdgeMesh();
        const build: Sample[] = [];
        for (let i = 0; i <= k; i++) {
            build.push(timed(() => draw(mesh, [0, i], [k, i]), clone));
            build.push(timed(() => draw(mesh, [i, 0], [i, k]), clone));
        }
        const lastBuild = build.slice(-4);
        const chords: Sample[] = [];
        for (let j = 0; j < 5; j++) {
            const x = 1 + j * Math.max(1, Math.floor((k - 2) / 5));
            chords.push(timed(() => draw(mesh, [x, 1], [x + 1, 2]), clone));
        }
        const diagonal = timed(() => draw(mesh, [0.5, 0], [k, k - 0.5]), clone);
        const erases: Sample[] = [];
        for (let j = 0; j < 5; j++) {
            const y = 1 + j;
            const target = [...mesh.halfEdges.values()].find((h) =>
                h.vertex.position.y === y && h.twin!.vertex.position.y === y
                && Math.min(h.vertex.position.x, h.twin!.vertex.position.x) === Math.floor(k / 2));
            if (!target) continue;
            erases.push(timed(() => { eraseEdges(mesh, new Set([target.id])); }, clone));
        }
        const fmt = (s: Sample[]) => `${median(s.map((x) => x.ms)).toFixed(1)} ms, ${Math.max(...s.map((x) => x.clones))} clones`;
        return `| ${k} | ${edgeCount(mesh)} | ${mesh.faces.size} | ${build.reduce((a, s) => a + s.ms, 0).toFixed(0)} ms | ${fmt(lastBuild)} | ${fmt(chords)} | ${diagonal.ms.toFixed(1)} ms, ${diagonal.clones} clones | ${erases.length ? fmt(erases) : 'n/a'} |`;
    } finally {
        clone.mockRestore();
    }
}

describe('plan 080 A0: draw/erase latency and whole-mesh copies on a flat plane', () => {
    it.runIf(ON)('prints the table', () => {
        log('| k | edges | faces | build total | last full-line draw (median) | cell chord (median) | grid diagonal | erase interior edge (median) |');
        log('|---|---|---|---|---|---|---|---|');
        for (const k of SIZES) log(benchGrid(k));
        expect(true).toBe(true);
    }, 3_600_000);
});
