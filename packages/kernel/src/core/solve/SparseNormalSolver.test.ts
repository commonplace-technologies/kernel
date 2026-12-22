import { describe, expect, it } from 'vitest';
import { SparseNormalSolver } from './SparseNormalSolver';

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

/** `(J Jᵀ + μI) y` with `J` dense from the entries, skipped columns left out. */
function applyNormal(rows: number, er: Int32Array, ec: Int32Array, v: Float64Array, skip: Uint8Array | null, mu: number, y: Float64Array): Float64Array {
    const t = new Map<number, number>();
    for (let e = 0; e < er.length; e++) if (!skip?.[ec[e]]) t.set(ec[e], (t.get(ec[e]) ?? 0) + v[e] * y[er[e]]);
    const out = new Float64Array(rows);
    for (let e = 0; e < er.length; e++) if (!skip?.[ec[e]]) out[er[e]] += v[e] * (t.get(ec[e]) ?? 0);
    for (let i = 0; i < rows; i++) out[i] += mu * y[i];
    return out;
}

/** A sheet-like pattern: each column touches two blocks of three rows, as a crease touches the rings at its two ends. */
function pattern(blocks: number, columns: number, rand: () => number) {
    const er: number[] = [];
    const ec: number[] = [];
    for (let c = 0; c < columns; c++) {
        const a = Math.floor(rand() * blocks);
        const b = (a + 1 + Math.floor(rand() * 3)) % blocks;
        for (const blk of a === b ? [a] : [a, b]) for (let d = 0; d < 3; d++) { er.push(blk * 3 + d); ec.push(c); }
    }
    return { rows: blocks * 3, er: Int32Array.from(er), ec: Int32Array.from(ec) };
}

describe('SparseNormalSolver', () => {
    it('solves (J Jᵀ + μI) y = b to rounding, with columns left out', () => {
        const rand = rng(3);
        const { rows, er, ec } = pattern(40, 110, rand);
        const solver = new SparseNormalSolver(rows, 110, er, ec);
        for (let trial = 0; trial < 4; trial++) {
            const v = Float64Array.from(er, () => rand() * 2 - 1);
            const skip = trial % 2 ? Uint8Array.from({ length: 110 }, () => (rand() < 0.2 ? 1 : 0)) : null;
            const b = Float64Array.from({ length: rows }, () => rand() * 2 - 1);
            const y = solver.solve(v, skip, 1e-3, b);
            const back = applyNormal(rows, er, ec, v, skip, 1e-3, y);
            for (let i = 0; i < rows; i++) expect(Math.abs(back[i] - b[i])).toBeLessThan(1e-10);
        }
    });

    it('stays exact where rows vanish (a vertex laid flat): μ alone holds them', () => {
        // Every third row (the out-of-plane turn of a flat vertex) is zero,
        // so the system's condition is about 1/μ.
        const rand = rng(11);
        const { rows, er, ec } = pattern(60, 170, rand);
        const v = Float64Array.from(er, (r) => (r % 3 === 2 ? 0 : rand() * 2 - 1));
        const b = Float64Array.from({ length: rows }, () => rand() * 2 - 1);
        const mu = 1e-11;
        const y = new SparseNormalSolver(rows, 170, er, ec).solve(v, null, mu, b);
        for (let i = 2; i < rows; i += 3) expect(y[i] * mu).toBeCloseTo(b[i], 12);
        const back = applyNormal(rows, er, ec, v, null, mu, y);
        // Backward stable: the residual is rounding on the size of y,
        // which is b/μ where rows vanish.
        let worst = 0;
        let size = 0;
        for (let i = 0; i < rows; i++) {
            worst = Math.max(worst, Math.abs(back[i] - b[i]));
            size = Math.max(size, Math.abs(y[i]));
        }
        expect(worst).toBeLessThan(1e-14 * size);
    });

    it('solves patterns of every shape to rounding: repeats, empty rows, a dense row, separate pieces, one full block', () => {
        const rand = rng(17);
        const pick = (n: number) => Math.floor(rand() * n);
        const shapes: { rows: number; columns: number; at: [number, number][] }[] = [];
        // Entries anywhere, some of them repeated, some rows and columns empty.
        for (let trial = 0; trial < 60; trial++) {
            const rows = 1 + pick(50);
            const columns = 1 + pick(80);
            const at = Array.from({ length: pick(200) }, (): [number, number] => [pick(rows), pick(columns)]);
            shapes.push({ rows, columns, at: [...at, ...at.slice(0, pick(5))] });
        }
        // A chain, and one row across all of it.
        shapes.push({ rows: 400, columns: 400, at: Array.from({ length: 400 }, (_, c): [number, number][] => [[c, c], [Math.max(c - 1, 0), c], [200, c]]).flat() });
        // Two pieces that share nothing.
        shapes.push({ rows: 40, columns: 60, at: Array.from({ length: 150 }, (_, e): [number, number] => (e % 2 ? [pick(20), pick(30)] : [20 + pick(20), 30 + pick(30)])) });
        // Every row meets every other: one block wider than a supernode may be.
        shapes.push({ rows: 90, columns: 120, at: Array.from({ length: 90 * 120 }, (_, e): [number, number] => [e % 90, Math.floor(e / 90)]) });
        for (const { rows, columns, at } of shapes) {
            const er = Int32Array.from(at, (e) => e[0]);
            const ec = Int32Array.from(at, (e) => e[1]);
            const v = Float64Array.from(er, () => rand() * 2 - 1);
            const solver = new SparseNormalSolver(rows, columns, er, ec);
            for (const first of [true, false]) {
                const b = Float64Array.from({ length: rows }, () => rand() * 2 - 1);
                // The factor serves another right side as it did the first.
                const y = first ? solver.solve(v, null, 1e-2, b) : solver.resolve(b);
                const back = applyNormal(rows, er, ec, v, null, 1e-2, y);
                for (let i = 0; i < rows; i++) expect(Math.abs(back[i] - b[i])).toBeLessThan(1e-10);
            }
        }
    });

    it('solves an empty system', () => {
        const y = new SparseNormalSolver(0, 0, new Int32Array(0), new Int32Array(0)).solve(new Float64Array(0), null, 1e-11, new Float64Array(0));
        expect(y.length).toBe(0);
    });
});

describe('SparseNormalSolver.dependentRows', () => {
    it('names the rows that repeat others, and only those', () => {
        // Six random rows over ten columns, then row 6 = row 1 + 2·row 4 and
        // row 7 = −row 2: rank 6, two rows dependent.
        const rand = rng(7);
        const dense: number[][] = Array.from({ length: 6 }, () => Array.from({ length: 10 }, () => rand() - 0.5));
        dense.push(dense[1].map((v, c) => v + 2 * dense[4][c]));
        dense.push(dense[2].map((v) => -v));
        const er: number[] = [], ec: number[] = [], v: number[] = [];
        dense.forEach((row, r) => row.forEach((x, c) => { er.push(r); ec.push(c); v.push(x); }));
        const solver = new SparseNormalSolver(8, 10, Int32Array.from(er), Int32Array.from(ec));
        solver.solve(Float64Array.from(v), null, 1e-12, new Float64Array(8));
        const dependent = solver.dependentRows(1e-8);
        expect(dependent).toHaveLength(2);
        // Which of a dependent pair is named depends on the order; each named
        // row is one of a dependent set.
        for (const r of dependent) expect([1, 2, 4, 6, 7]).toContain(r);
    });

    it('counts them across a block wider than a supernode', () => {
        // Sixty random rows over eighty columns, and twenty that each add two of them.
        const rand = rng(29);
        const dense: number[][] = Array.from({ length: 60 }, () => Array.from({ length: 80 }, () => rand() - 0.5));
        for (let i = 0; i < 20; i++) dense.push(dense[i].map((v, c) => v - dense[i + 20][c]));
        const er: number[] = [], ec: number[] = [], v: number[] = [];
        dense.forEach((row, r) => row.forEach((x, c) => { er.push(r); ec.push(c); v.push(x); }));
        const solver = new SparseNormalSolver(80, 80, Int32Array.from(er), Int32Array.from(ec));
        solver.solve(Float64Array.from(v), null, 1e-11, new Float64Array(80));
        const dependent = solver.dependentRows(1e-8);
        expect(dependent).toHaveLength(20);
        // Rows 40 to 59 are in no sum.
        for (const r of dependent) expect(r < 40 || r >= 60).toBe(true);
    });

    it('finds none in rows that are independent', () => {
        const rand = rng(11);
        const er: number[] = [], ec: number[] = [], v: number[] = [];
        for (let r = 0; r < 5; r++) for (let c = 0; c < 9; c++) { er.push(r); ec.push(c); v.push(rand() - 0.5); }
        const solver = new SparseNormalSolver(5, 9, Int32Array.from(er), Int32Array.from(ec));
        solver.solve(Float64Array.from(v), null, 0, new Float64Array(5));
        expect(solver.dependentRows(1e-8)).toEqual([]);
    });
});
