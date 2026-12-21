/**
 * The fold fuzzer (`FoldFuzzer.ts`): random sequences of `markCrease`
 * and `fold` on multi-crease patterns (Miura-ori, waterbomb grids,
 * flat-foldable vertices of four and six creases, random line
 * arrangements), each step checked: validator with the postcondition gate on, the
 * fold an isometry of the sheet, a reached crease at its angle, refusals
 * that change nothing, undo and redo byte for byte, the model saved and
 * loaded back.
 *
 *   - A fixed-seed property runs on every PR (`FUZZ_FOLD_NUM_RUNS`,
 *     default 24 sequences; `FUZZ_FOLD_SEED` overrides the seed).
 *   - `FUZZ_FOLD_SOAK=<n>` (`npm run fuzz:fold`) adds a sweep over `n`
 *     sequences that reports every failure class it meets.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { arbFoldSequence } from './arbFoldSequence';
import { runFoldSequence, type FoldFailure, type FoldSequence } from './FoldFuzzer';

const NUM_RUNS = process.env.FUZZ_FOLD_NUM_RUNS ? Math.max(1, Number.parseInt(process.env.FUZZ_FOLD_NUM_RUNS, 10)) : 24;
const SEED = process.env.FUZZ_FOLD_SEED ? Number.parseInt(process.env.FUZZ_FOLD_SEED, 10) : 0xF01D;
const SOAK_RUNS = process.env.FUZZ_FOLD_SOAK ? Math.max(0, Number.parseInt(process.env.FUZZ_FOLD_SOAK, 10)) : 0;

const describeFailure = (f: FoldFailure) =>
    `${f.signature}\n  step ${f.index}: ${JSON.stringify(f.step)}\n  ${f.messages.slice(0, 4).join('\n  ').slice(0, 800)}`;

beforeAll(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterAll(() => { _resetMeshPostconditionGate(); });

describe('fold fuzzer — multi-crease patterns', () => {
    it(`folds random multi-crease patterns with no failure (numRuns=${NUM_RUNS})`, async () => {
        const outcomes = new Map<string, number>();
        let drawn = 0;
        await fc.assert(
            fc.asyncProperty(arbFoldSequence, async (sequence) => {
                const run = await runFoldSequence(sequence);
                if (run.drawn) drawn++;
                for (const o of run.outcomes) outcomes.set(o, (outcomes.get(o) ?? 0) + 1);
                if (run.failure) throw new Error(`fold fuzz failure on ${JSON.stringify(sequence.pattern)}: ${describeFailure(run.failure)}`);
            }),
            { numRuns: NUM_RUNS, seed: SEED },
        );
        if (process.env.FUZZ_PRINT_TELEMETRY) process.stderr.write(`fold fuzz: ${NUM_RUNS} sequences, ${drawn} drawn ${JSON.stringify(Object.fromEntries(outcomes))}\n`);
        // Most draws make a pattern: the generators are not silently empty.
        expect(drawn).toBeGreaterThan(NUM_RUNS / 2);
    }, Math.max(120_000, NUM_RUNS * 10_000));

    it('folds a Miura sheet by its marks, a waterbomb grid by a crease, and a flat-foldable vertex shut, each clean', async () => {
        for (const sequence of [
            { pattern: { kind: 'miura', nx: 3, ny: 3, shift: 0.4 }, steps: [{ op: 'mark', creases: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], kinds: [0, 1], degrees: 90 }, { op: 'progress', progress: 0.5, contact: 'stop', bend: false }, { op: 'file' }] },
            { pattern: { kind: 'waterbomb', nx: 2, ny: 1 }, steps: [{ op: 'fold', crease: 3, degrees: 60, followMarks: true, contact: 'stop', bend: true }, { op: 'fold', crease: 5, degrees: -40, followMarks: false, contact: 'stop', bend: true }] },
            { pattern: { kind: 'vertex', odd: [2, 3], even: [3, 2] }, steps: [{ op: 'fold', crease: 0, degrees: 180, followMarks: true, contact: 'stop', bend: false }, { op: 'undo' }, { op: 'file' }] },
            { pattern: { kind: 'lines', w: 3, d: 2, lines: [[1 / 64, 40 / 64], [10 / 64, 50 / 64]] }, steps: [{ op: 'fold', crease: 1, degrees: 90, followMarks: true, contact: 'stop', bend: false }] },
        ] as FoldSequence[]) {
            const run = await runFoldSequence(sequence);
            expect(run.drawn, JSON.stringify(sequence.pattern)).toBe(true);
            expect(run.failure && describeFailure(run.failure)).toBeNull();
        }
    }, 120_000);

    it.runIf(SOAK_RUNS > 0)(`soak: ${SOAK_RUNS} sequences, every failure class reported`, async () => {
        const classes = new Map<string, { count: number; example: string }>();
        const samples = fc.sample(arbFoldSequence, { numRuns: SOAK_RUNS, seed: SEED + 7 });
        for (const sequence of samples) {
            const run = await runFoldSequence(sequence);
            if (!run.failure) continue;
            const c = classes.get(run.failure.signature) ?? { count: 0, example: `${JSON.stringify(sequence)}\n${describeFailure(run.failure)}` };
            c.count++;
            classes.set(run.failure.signature, c);
        }
        for (const [sig, c] of classes) {
            console.log(`fold fuzz class (${c.count}): ${sig}\n  ${c.example}`);
            console.log(`FUZZ_CLASS ${JSON.stringify({ fuzzer: 'fold', seed: SEED, signature: sig, count: c.count, sequence: JSON.parse(c.example.slice(0, c.example.indexOf('\n'))) })}`);
        }
        expect([...classes.keys()]).toEqual([]);
    }, Math.max(600_000, SOAK_RUNS * 10_000));
});
