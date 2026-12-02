/**
 * ADR-004 Phase 3 — the binary labeling solver against brute force:
 * random energies (submodular, balanced, frustrated, with fixed nodes),
 * the bound, and the tractability report.
 */
import { describe, it, expect } from 'vitest';
import {
    analyseSubmodularity,
    evaluateBinaryEnergy,
    solveBinaryLabelling,
    type BinaryEnergy,
} from './BinaryLabelling';

function seeded(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

type Kind = 'any' | 'submodular' | 'balanced';

/** A random energy on `n` nodes with about `degree · n / 2` pairs. */
function randomEnergy(n: number, degree: number, seed: number, kind: Kind, fixedCount = 0): BinaryEnergy {
    const random = seeded(seed);
    const pi: number[] = [], pj: number[] = [];
    const e = [[], [], [], []] as number[][];
    const gauge = Array.from({ length: n }, () => (random() < 0.5 ? 1 : 0));
    // A path first so the graph is connected, then random chords.
    const pairs: [number, number][] = [];
    for (let p = 1; p < n; p++) pairs.push([p - 1, p]);
    for (let r = 0; r < (degree * n) / 2 - (n - 1); r++) {
        const i = Math.floor(random() * n), j = Math.floor(random() * n);
        if (i !== j) pairs.push([i, j]);
    }
    for (const [i, j] of pairs) {
        let A = random(), B = random(), C = random(), D = random();
        if (kind !== 'any' && A + D > B + C) { [A, B] = [B, A]; [C, D] = [D, C]; }
        if (kind === 'balanced') {
            // Relabel by the gauge: flipping a node swaps its rows/columns.
            const t = [[A, B], [C, D]];
            const at = (a: number, b: number): number => t[a ^ gauge[i]][b ^ gauge[j]];
            [A, B, C, D] = [at(0, 0), at(0, 1), at(1, 0), at(1, 1)];
        }
        pi.push(i); pj.push(j);
        e[0].push(A); e[1].push(B); e[2].push(C); e[3].push(D);
    }
    const fixed = new Int8Array(n).fill(-1);
    for (let f = 0; f < fixedCount; f++) fixed[Math.floor(random() * n)] = random() < 0.5 ? 1 : 0;
    return {
        nodeCount: n,
        unary0: Float64Array.from({ length: n }, () => random() * 0.5),
        unary1: Float64Array.from({ length: n }, () => random() * 0.5),
        pairI: Int32Array.from(pi),
        pairJ: Int32Array.from(pj),
        e00: Float64Array.from(e[0]),
        e01: Float64Array.from(e[1]),
        e10: Float64Array.from(e[2]),
        e11: Float64Array.from(e[3]),
        fixed,
    };
}

function bruteForce(energy: BinaryEnergy): number {
    const free: number[] = [];
    const labels = new Uint8Array(energy.nodeCount);
    for (let p = 0; p < energy.nodeCount; p++) {
        const f = energy.fixed ? energy.fixed[p] : -1;
        if (f >= 0) labels[p] = f; else free.push(p);
    }
    let best = evaluateBinaryEnergy(energy, labels);
    for (let s = 1; s < 1 << free.length; s++) {
        labels[free[31 - Math.clz32(s & -s)]] ^= 1;
        best = Math.min(best, evaluateBinaryEnergy(energy, labels));
    }
    return best;
}

const EPS = 1e-9;

describe('solveBinaryLabelling — against brute force', () => {
    it('a submodular energy is solved by one min cut, exactly', () => {
        for (let seed = 1; seed <= 30; seed++) {
            const energy = randomEnergy(12, 3, seed, 'submodular');
            const result = solveBinaryLabelling(energy);
            expect(result.method).toBe('min-cut');
            expect(result.optimal).toBe(true);
            expect(result.energy).toBeCloseTo(bruteForce(energy), 9);
            expect(result.lowerBound).toBeCloseTo(result.energy, 9);
        }
    });

    it('a balanced energy (submodular after relabeling) is solved by min cut too', () => {
        for (let seed = 1; seed <= 30; seed++) {
            const energy = randomEnergy(12, 3, seed, 'balanced');
            expect(analyseSubmodularity(energy).balanced).toBe(true);
            const result = solveBinaryLabelling(energy);
            expect(result.method).toBe('min-cut');
            expect(result.unlabelledCount).toBe(0);
            expect(result.energy).toBeCloseTo(bruteForce(energy), 9);
        }
    });

    it('a frustrated energy is solved exactly when the remainder is small, with a valid bound', () => {
        let sawFallback = false;
        for (let seed = 1; seed <= 40; seed++) {
            const energy = randomEnergy(14, 4, seed, 'any', 2);
            const result = solveBinaryLabelling(energy);
            const best = bruteForce(energy);
            expect(result.lowerBound).toBeLessThanOrEqual(best + EPS);
            expect(result.energy).toBeCloseTo(best, 9);
            expect(result.optimal).toBe(true);
            if (result.method !== 'min-cut') sawFallback = true;
        }
        expect(sawFallback).toBe(true);
    });

    it('fixed nodes keep their labels', () => {
        const energy = randomEnergy(10, 3, 5, 'any', 4);
        const result = solveBinaryLabelling(energy);
        for (let p = 0; p < 10; p++) if (energy.fixed![p] >= 0) expect(result.labels[p]).toBe(energy.fixed![p]);
    });
});

describe('solveBinaryLabelling — a large frustrated component', () => {
    it('falls back to block min-cut moves, below the greedy start and above its bound', () => {
        // Every pair prefers different labels and nothing breaks the
        // symmetry: roof duality labels nothing (all copies at ½).
        const base = randomEnergy(60, 4, 99, 'any');
        const w = Float64Array.from(base.e00, (_, k) => 0.2 + base.e00[k]);
        const energy: BinaryEnergy = {
            ...base,
            unary0: new Float64Array(60), unary1: new Float64Array(60),
            e00: w, e11: w, e01: new Float64Array(w.length), e10: new Float64Array(w.length),
            fixed: undefined,
        };
        expect(analyseSubmodularity(energy).balanced).toBe(false);
        const result = solveBinaryLabelling(energy);
        expect(result.method).toBe('qpbo+block-cut');
        expect(result.optimal).toBe(false);
        expect(result.energy).toBeGreaterThanOrEqual(result.lowerBound - EPS);
        expect(result.energy).toBeCloseTo(evaluateBinaryEnergy(energy, result.labels), 12);
        // No single flip improves it (ICM ran last).
        for (let p = 0; p < 60; p++) {
            const flipped = Uint8Array.from(result.labels);
            flipped[p] ^= 1;
            expect(evaluateBinaryEnergy(energy, flipped)).toBeGreaterThanOrEqual(result.energy - EPS);
        }
        // Deterministic for a seed.
        expect(Array.from(solveBinaryLabelling(energy).labels)).toEqual(Array.from(result.labels));
    });
});

describe('analyseSubmodularity', () => {
    it('a triangle of "prefer different" terms is frustrated; a square is balanced', () => {
        const ring = (n: number): BinaryEnergy => ({
            nodeCount: n,
            unary0: new Float64Array(n),
            unary1: new Float64Array(n),
            pairI: Int32Array.from({ length: n }, (_, k) => k),
            pairJ: Int32Array.from({ length: n }, (_, k) => (k + 1) % n),
            e00: new Float64Array(n).fill(1),
            e01: new Float64Array(n),
            e10: new Float64Array(n),
            e11: new Float64Array(n).fill(1),
        });
        const triangle = analyseSubmodularity(ring(3));
        expect(triangle.submodularAsLabelled).toBe(0);
        expect(triangle.balanced).toBe(false);
        expect(triangle.conflictingPairs).toBe(1);
        const square = analyseSubmodularity(ring(4));
        expect(square.balanced).toBe(true);
        expect(solveBinaryLabelling(ring(4)).energy).toBe(0);
        // The triangle's best leaves one pair unsatisfied, and the bound knows it.
        const t = solveBinaryLabelling(ring(3));
        expect(t.energy).toBe(1);
        expect(t.lowerBound).toBeLessThanOrEqual(1 + EPS);
    });
});
