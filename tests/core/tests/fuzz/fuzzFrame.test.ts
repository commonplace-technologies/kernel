/**
 * Rotate-and-compare (a metamorphic check): each random sequence the
 * kernel fuzzer runs clean is read again on a copy moved by one seeded
 * rigid motion, and the two readings must agree (`frameDisagreements`:
 * the validator rules that fire, each face's surface kind, each face's
 * area and the volume within the linear tolerance band). Runs with the
 * soak's budget and seed (`FUZZ_NUM_RUNS`, `FUZZ_SEED`), so the nightly
 * reads 2,000 sequences a property on a new seed each night.
 */
import { describe, it, beforeAll, vi } from 'vitest';
import * as fc from 'fast-check';
import { loadDevelopedArcEvaluator } from '../../../../packages/kernel/src/core/half-edge/DevelopedArcCore';
import { HalfEdgeMesh } from '../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { runSequence, type FuzzSequenceItem } from './GeometricFuzzer';
import type { FuzzOp } from './FuzzOp';
import { arbOpSequence } from './generators/arbOpSequence';
import { arbMultiShellSequence } from './generators/biasedSequences';
import { DEFAULT_ALPHABET, PHASE_2_ALPHABET, L1_OPS, L2_OPS, L3_OPS } from './operations';
import { extrudeFaceOp, filletSolidEdgeOp } from './operations/L2-constructors';
import { moveVertexOp, addVertexOp, makeEdgeVertexOp } from './operations/L1-euler';
import { frameDisagreements, frameSeed } from './frameCompare.testutil';

const NUM_RUNS = process.env.FUZZ_NUM_RUNS ? Math.max(1, Number.parseInt(process.env.FUZZ_NUM_RUNS, 10)) : 50;
const SEED = process.env.FUZZ_SEED ? Number.parseInt(process.env.FUZZ_SEED, 10) : 0xC0FFEE;
if (process.env.FUZZ_NUM_RUNS) vi.setConfig({ testTimeout: 600_000 });

/**
 * Run `sequence`; when it runs clean, throw if its mesh reads differently
 * moved. A sequence that fails is the main fuzz properties' finding
 * (fuzz.test.ts), not this one's.
 */
function checkFrame(label: string, sequence: FuzzSequenceItem[], alphabet: FuzzOp[]): void {
    const mesh = new HalfEdgeMesh();
    const result = runSequence(mesh, sequence, alphabet);
    if (result.failure) return;
    const byName = new Map(alphabet.map((op) => [op.name, op]));
    const bent = sequence.some((item) => byName.get(item.opName)?.writesPositions === true);
    const seed = frameSeed(JSON.stringify(sequence));
    const found = frameDisagreements(mesh, seed, !bent);
    if (found.length === 0) return;
    throw new Error(
        `${label}: the mesh reads differently in a moved frame (motion seed ${seed}):\n` +
        found.map((s) => `  - ${s}`).join('\n') +
        `\n\nSequence:\n${JSON.stringify(sequence)}`,
    );
}

describe('ADR-018 fuzzer — rotate and compare', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); }, 60000);

    it(`L1+L2 sequences read the same in a moved frame (numRuns=${NUM_RUNS})`, () => {
        fc.assert(
            fc.property(arbOpSequence(DEFAULT_ALPHABET, { maxLength: 30 }), (sequence) => checkFrame('L1+L2', sequence, DEFAULT_ALPHABET)),
            { numRuns: NUM_RUNS, seed: SEED },
        );
    });

    it(`Phase-2 sequences read the same in a moved frame (numRuns=${NUM_RUNS})`, () => {
        fc.assert(
            fc.property(arbOpSequence(PHASE_2_ALPHABET, { maxLength: 25 }), (sequence) => checkFrame('Phase-2', sequence, PHASE_2_ALPHABET)),
            { numRuns: NUM_RUNS, seed: SEED },
        );
    });

    it(`multi-shell sequences read the same in a moved frame (numRuns=${NUM_RUNS})`, () => {
        const followUps = [extrudeFaceOp, moveVertexOp, addVertexOp, makeEdgeVertexOp, filletSolidEdgeOp];
        const alphabet = [...L1_OPS, ...L2_OPS, ...L3_OPS];
        fc.assert(
            fc.property(arbMultiShellSequence(followUps), (sequence) => checkFrame('multi-shell', sequence, alphabet)),
            { numRuns: NUM_RUNS, seed: SEED },
        );
    });
});
