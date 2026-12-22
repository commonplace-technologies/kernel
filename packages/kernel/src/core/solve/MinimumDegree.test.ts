import { describe, expect, it } from 'vitest';
import { approximateMinimumDegree } from './MinimumDegree';

/** A seeded generator (mulberry32). */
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

/** The order for a `J` given as each column's rows. */
function orderOf(rows: number, columns: readonly (readonly number[])[]): Int32Array {
    const start = new Int32Array(columns.length + 1);
    columns.forEach((c, k) => { start[k + 1] = start[k] + c.length; });
    return approximateMinimumDegree(rows, columns.length, start, Int32Array.from(columns.flat()));
}

/** Which rows of `J` meet in a column. */
function graphOf(rows: number, columns: readonly (readonly number[])[]): Set<number>[] {
    const graph = Array.from({ length: rows }, () => new Set<number>());
    for (const c of columns) for (const a of c) for (const b of c) if (a !== b) graph[a].add(b);
    return graph;
}

/** Eliminate row `v` from the graph: the rows it met then meet each other. Returns how many. */
function eliminate(graph: Set<number>[], v: number): number {
    for (const a of graph[v]) {
        graph[a].delete(v);
        for (const b of graph[v]) if (b !== a) graph[a].add(b);
    }
    return graph[v].size;
}

/** The numbers in the Cholesky factor of `J Jᵀ` under an order, its diagonal too. */
function fillOf(rows: number, columns: readonly (readonly number[])[], order: ArrayLike<number>): number {
    const graph = graphOf(rows, columns);
    return Array.from(order).reduce((sum, v) => sum + 1 + eliminate(graph, v), 0);
}

/** The same under minimum degree with each degree exact, ties to the lowest row. */
function greedyFill(rows: number, columns: readonly (readonly number[])[]): number {
    const graph = graphOf(rows, columns);
    const left = new Set(graph.keys());
    let sum = 0;
    while (left.size > 0) {
        let least = -1;
        for (const v of left) if (least < 0 || graph[v].size < graph[least].size) least = v;
        left.delete(least);
        sum += 1 + eliminate(graph, least);
    }
    return sum;
}

function expectPermutation(order: Int32Array, rows: number): void {
    expect(Array.from(order).sort((a, b) => a - b)).toEqual(Array.from({ length: rows }, (_, i) => i));
}

/** `count` columns, each with entries in two to `most` random rows, some of them repeated. */
function randomColumns(rows: number, count: number, most: number, rand: () => number): number[][] {
    return Array.from({ length: count }, () => Array.from({ length: 2 + Math.floor(rand() * (most - 1)) }, () => Math.floor(rand() * rows)));
}

describe('approximateMinimumDegree', () => {
    it('orders every row once, the same way each time', () => {
        const rand = rng(5);
        for (let trial = 0; trial < 200; trial++) {
            const rows = 1 + Math.floor(rand() * 60);
            const columns = randomColumns(rows, Math.floor(rand() * 90), 5, rand);
            const order = orderOf(rows, columns);
            expectPermutation(order, rows);
            expect(orderOf(rows, columns)).toEqual(order);
        }
    });

    it('orders patterns with nothing in them', () => {
        expect(orderOf(0, [])).toEqual(new Int32Array(0));
        expectPermutation(orderOf(4, []), 4);
        expectPermutation(orderOf(4, [[], [], []]), 4);
        // Rows 0, 2 and 4 are empty.
        expectPermutation(orderOf(5, [[1, 3], [], [3]]), 5);
    });

    it('reads a repeated entry, and a repeated column, once', () => {
        const columns = [[0, 1], [1, 2], [2, 3], [3, 0], [3, 4]];
        const repeated = columns.flatMap((c) => [[...c, ...c], c, [c[1], c[0]]]);
        expectPermutation(orderOf(5, repeated), 5);
        expect(fillOf(5, repeated, orderOf(5, repeated))).toBe(fillOf(5, columns, orderOf(5, columns)));
    });

    it('leaves a tree without fill, and separate trees too', () => {
        // Each row but the first of its tree meets one row before it.
        const rand = rng(9);
        const columns: number[][] = [];
        for (let i = 0; i < 300; i++) if (i % 100 !== 0) columns.push([i, i - 1 - Math.floor(rand() * (i % 100))]);
        const order = orderOf(300, columns);
        expectPermutation(order, 300);
        expect(fillOf(300, columns, order)).toBe(300 + columns.length);
    });

    it('puts a dense row last', () => {
        // A chain of 1,000 rows, and row 500 in every column besides.
        const columns = Array.from({ length: 999 }, (_, i) => [i, i + 1, 500]);
        const order = orderOf(1000, columns);
        expectPermutation(order, 1000);
        expect(order[999]).toBe(500);
        // The chain on either side has no fill: each row meets one other and the dense one.
        expect(fillOf(1000, columns, order)).toBeLessThanOrEqual(3 * 1000);
    });

    it('orders a pattern where every row meets every other', () => {
        const all = Array.from({ length: 50 }, (_, i) => i);
        expectPermutation(orderOf(50, [all, all, all.slice(10)]), 50);
    });

    it('fills about as little as minimum degree with exact degrees', () => {
        const rand = rng(21);
        let ours = 0;
        let exact = 0;
        for (let trial = 0; trial < 300; trial++) {
            const rows = 10 + Math.floor(rand() * 50);
            const columns = randomColumns(rows, Math.floor(rows * (0.5 + rand() * 1.5)), 4, rand);
            const order = orderOf(rows, columns);
            expectPermutation(order, rows);
            const fill = fillOf(rows, columns, order);
            const greedy = greedyFill(rows, columns);
            // One pattern may go either way with its ties; all of them together may not.
            expect(fill).toBeLessThanOrEqual(1.25 * greedy);
            ours += fill;
            exact += greedy;
        }
        expect(ours).toBeLessThanOrEqual(1.02 * exact);
    });

    it('fills a grid less than a band would', () => {
        // A 30 × 30 grid of points, a row for each edge: the pattern of a sheet's network.
        const k = 30;
        const columns: number[][] = Array.from({ length: k * k }, () => []);
        let rows = 0;
        for (let i = 0; i < k; i++) {
            for (let j = 0; j < k; j++) {
                if (i + 1 < k) { columns[i * k + j].push(rows); columns[(i + 1) * k + j].push(rows++); }
                if (j + 1 < k) { columns[i * k + j].push(rows); columns[i * k + j + 1].push(rows++); }
            }
        }
        const order = orderOf(rows, columns);
        expectPermutation(order, rows);
        expect(fillOf(rows, columns, order)).toBeLessThanOrEqual(1.02 * greedyFill(rows, columns));
    });
});
