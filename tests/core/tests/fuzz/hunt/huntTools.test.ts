/**
 * The fuzz hunt's buckets and shrinker, on a target of the test's own
 * that fails on purpose (no kernel target fails at today's seeds).
 */
import { describe, expect, it } from 'vitest';
import { bucketId, bucketKey, geometryTags, messageStem, refusalCodeOf, ruleOf, topKernelFrame } from './signature';
import { shrinkCase } from './shrink';
import type { HuntFailure } from './HuntTarget';
import { HUNT_TARGETS } from './targets';
import { expectCleanReplay } from './guard';
import { _resetMeshPostconditionGate, isMeshPostconditionGateEnabled } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';

const failure = (over: Partial<HuntFailure>): HuntFailure => ({
    kind: 'apply-threw', step: 0, op: 'extrudeFace', errors: ['x'], severity: 'crash', ...over,
});

describe('fuzz hunt buckets', () => {
    it('reads one check hit at two places as one bucket', () => {
        const a = failure({ kind: 'invariant-violation', errors: ['Face 1a2b3c4d_7: ruled surface railA 9z8y7x6w_2 not on boundary loop (at 1.5, 2, -3e-7)'] });
        const b = failure({ kind: 'invariant-violation', errors: ['Face 0000aaaa_1: ruled surface railA 1111bbbb_3 not on boundary loop (at 4, 5, 6)'] });
        expect(bucketId(bucketKey(a))).toBe(bucketId(bucketKey(b)));
        expect(messageStem(a.errors[0])).toBe('Face <id>: ruled surface railA <id> not on boundary loop');
    });

    it('keeps a short verdict after the colon, and drops instance detail', () => {
        expect(messageStem('a new face is not paper: ruled none')).toBe('a new face is not paper: ruled none');
        expect(messageStem('a new face is not paper: ruled measured')).toBe('a new face is not paper: ruled measured');
        expect(messageStem('kernel volume 0.12 but the surface encloses 0.13')).toBe('kernel volume <n> but the surface encloses <n>');
        expect(messageStem('outer edge crosses: at (1, 2, 3)')).toBe('outer edge crosses');
        expect(messageStem("lines 3 on 4x5: face 'a'")).toBe('lines <n> on <n>x<n>');
    });

    it('splits one message thrown from two kernel functions', () => {
        const stackIn = (fn: string, file: string) =>
            `Error: numerical-failure\n    at ${fn} (/w/kernel/src/core/bsp/${file}:12:3)\n    at apply (/w/kernel/src/core/tests/fuzz/operations/L2-constructors.ts:40:1)`;
        const weld = failure({ errors: ['numerical-failure'], stack: stackIn('weldOperands', 'OperandRepair.ts') });
        const classify = failure({ errors: ['numerical-failure'], stack: stackIn('refineCut', 'ExactBooleanRefine.ts') });
        expect(bucketKey(weld).frame).toBe('weldOperands@OperandRepair.ts');
        expect(bucketKey(classify).engine).toBe('exact');
        expect(bucketId(bucketKey(weld))).not.toBe(bucketId(bucketKey(classify)));
        // Line numbers are not in the key: an edit elsewhere in the file keeps the bucket.
        const moved = failure({ errors: ['numerical-failure'], stack: stackIn('weldOperands', 'OperandRepair.ts').replace(':12:3', ':99:7') });
        expect(bucketId(bucketKey(moved))).toBe(bucketId(bucketKey(weld)));
    });

    it('leaves the harness out of the top frame', () => {
        expect(topKernelFrame('Error\n    at apply (/w/src/core/tests/fuzz/operations/L1-euler.ts:1:1)\n    at Object.splitEdge (/w/src/core/half-edge/EulerOps.ts:5:5)'))
            .toBe('splitEdge@EulerOps.ts');
        expect(topKernelFrame(undefined)).toBe('');
    });

    it('prefers a refusal code, then a rule, then the message', () => {
        expect(refusalCodeOf(['Bake refused: bake/unsupported-input (sliver result)'])).toBe('bake/unsupported-input');
        expect(refusalCodeOf(['offset.carve-not-exact'])).toBe('offset.carve-not-exact');
        expect(refusalCodeOf(['see GeometricFuzzer.ts'])).toBeUndefined();
        expect(ruleOf(['validator rule 36b: faces overlap'])).toBe('36b');
        expect(ruleOf(['[rule36] coincident faces'])).toBe('36');
        expect(bucketKey(failure({ errors: ['rule 25: ring does not close'] })).reason).toBe('rule:25');
        expect(bucketKey(failure({ code: 'skin/figure-eight', errors: ['rule 25'] })).reason).toBe('code:skin/figure-eight');
    });

    it('tags tiny and far parameters', () => {
        const tags = geometryTags({ steps: [{ jitter: 1e-6, at: [2e4, 0, 0] }] }, failure({ errors: ['sliver face'] }));
        expect(tags).toEqual(['far-from-origin', 'near-coincident', 'sliver']);
    });
});

describe('fuzz hunt shrinker', () => {
    // Fails (in one bucket) when some step pushes by more than 2 while
    // another, later step turns by anything but 0; noise steps don't matter.
    type Step = { op: string; by: number; turn: number; flip: boolean };
    const fails = (c: { steps: Step[] }) => {
        const push = c.steps.findIndex((s) => s.op === 'push' && s.by > 2);
        return push >= 0 && c.steps.slice(push + 1).some((s) => s.op === 'turn' && s.turn !== 0);
    };

    it('drops the steps that do not matter and simplifies the numbers that do', async () => {
        const start = {
            steps: [
                { op: 'noise', by: 3.14159, turn: 0.123, flip: true },
                { op: 'push', by: 7.25390625, turn: 12.5, flip: true },
                { op: 'noise', by: -8.5, turn: 2, flip: false },
                { op: 'turn', by: 0.333, turn: -0.000731, flip: true },
                { op: 'noise', by: 1, turn: 1, flip: true },
            ],
        };
        expect(fails(start)).toBe(true);
        const r = await shrinkCase(start, fails, { budgetMs: 5000 });
        expect(fails(r.case)).toBe(true);
        expect(r.case.steps.map((s) => s.op)).toEqual(['push', 'turn']);
        expect(r.case.steps[0]).toEqual({ op: 'push', by: 3, turn: 0, flip: false });
        expect(r.case.steps[1]).toEqual({ op: 'turn', by: 0, turn: 1, flip: false });
        expect(r.outOfBudget).toBe(false);
    });

    it('keeps a case another bucket would take', async () => {
        // "Same bucket" is the test: a candidate that fails differently is refused.
        const start = { steps: [{ op: 'push', by: 5, turn: 0, flip: false }, { op: 'turn', by: 0, turn: 0.5, flip: false }] };
        const sameBucket = (c: typeof start) => fails(c) && c.steps[0].by > 4;
        const r = await shrinkCase(start, sameBucket, { budgetMs: 5000 });
        expect(r.case.steps[0].by).toBe(5);
        expect(r.case.steps[1].turn).toBe(1);
    });

    it('stops at its budget', async () => {
        const start = { steps: Array.from({ length: 40 }, (_, i) => ({ op: 'push', by: 3 + i / 7, turn: 0, flip: true })) };
        const r = await shrinkCase(start, (c) => c.steps.length >= 30, { budgetMs: 5000, maxRuns: 10 });
        expect(r.runs).toBeLessThanOrEqual(10);
        expect(r.outOfBudget).toBe(true);
    });
});

describe('fuzz hunt targets', () => {
    it('registers each target once', () => {
        const names = HUNT_TARGETS.map((t) => t.name);
        expect(new Set(names).size).toBe(names.length);
        expect(names).toContain('kernel/phase-2');
    });

    it('runs a kernel case to a clean answer', async () => {
        const t = HUNT_TARGETS.find((x) => x.name === 'kernel/L1')!;
        await t.setup?.();
        expect(await t.run({ sequence: [{ opName: 'addVertex', args: [1, 2, 3] }] })).toBeNull();
    });

    // In a shared worker (isolate: false) a test file before a guard may
    // reset the gate its target's setup turned on; the guard must turn it
    // on again, or its replay accepts what the gate would refuse.
    it('sets its target up again for every guard replay', async () => {
        const c = { steps: [{ op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 }] };
        await expectCleanReplay('verbs/random', 'none', c);
        _resetMeshPostconditionGate();
        expect(isMeshPostconditionGateEnabled()).toBe(false);
        await expectCleanReplay('verbs/random', 'none', c);
        expect(isMeshPostconditionGateEnabled()).toBe(true);
        _resetMeshPostconditionGate();
    });
});
