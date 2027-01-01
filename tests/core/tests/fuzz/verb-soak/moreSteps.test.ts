/**
 * The verbs the verb fuzzer took up after the testing audit of 1 January
 * 2027 (`moreSteps.ts`): each commits at least once in a fixed sequence,
 * with every check the fuzzer makes, so a change that stops one running
 * (or stops it committing) shows here and not only in the nightly hunt.
 * The hunt's `verbs/random` mixes them into its sequences.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { runVerbSequence, type VerbStep } from './VerbFuzzer';

beforeAll(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterAll(() => { _resetMeshPostconditionGate(); });

const EVERY_NEW_VERB: VerbStep[] = [
        {op: 'box', root: false, at: [0, 0, 0], size: [4, 4, 4], turn: 0, jitter: 0},
        {op: 'box', root: true, at: [10, 0, 0], size: [2, 2, 2], turn: 0, jitter: 0},
        {op: 'fillet', edge: 0, radius: 2, corner: true, other: 2},
        {op: 'fillet', edge: 0, radius: 4, corner: false, other: 0},
        {op: 'annotate', face: 0, count: 2, color: 0, tags: 2},
        {op: 'section', solid: 0, at: [1, 1, 1], axis: 2},
        {op: 'insert', into: 0, size: [1, 1, 1], round: true, by: [20, 0, 0], turn: 1},
        {op: 'patch', size: [2, 2], lift: [1, 0, 1, 0], divide: false, nudge: false},
        {op: 'patch', size: [2, 2], lift: [1, 2, 2, 0], divide: false, nudge: false},
        {op: 'develop', kind: 0, controls: [[0, 0, 0], [0, 1, 0], [0, 1, 0], [0, 0, 0]], along: [0, 0, 2], scale: 2, far: 1},
        {op: 'develop', kind: 1, controls: [[0, 0, 0], [0, 1, 0], [0, 1, 0], [0, 0, 0]], along: [0, 0, 0], scale: 2, far: 1},
        {op: 'develop', kind: 2, controls: [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 2]], along: [0, 0, 0], scale: 2, far: 1},
        {op: 'merge', a: 4, b: 2},
        {op: 'regrain', kind: 0, face: 20},
        {op: 'fold-layers', size: [4, 2], crease: 1, line: 0, kind: 0},
        {op: 'fold-curved', size: [4, 4], bulge: 1, cubic: true, degrees: 90},
        {op: 'sketch', shape: 0, at: [20, 0, 0], a: [1, 0, 0], b: [0, 0, 0], radius: 1, host: null},
        {op: 'sketch', shape: 1, at: [20, 4, 0], a: [1, 1, 0], b: [2, -1, 0], radius: 3, host: null},
        {op: 'erase', what: 1, index: 0},
];

describe('verb fuzzer — the verbs added in 2027', () => {
    it('a sequence of every one runs clean, and each commits', async () => {
        const { failure, outcomes } = await runVerbSequence(EVERY_NEW_VERB, { undoRedo: true });
        expect(failure && `${failure.signature}: ${failure.messages.slice(0, 3).join(' | ')}`).toBeNull();
        for (const op of ['fillet', 'annotate', 'section', 'insert', 'patch', 'develop', 'merge', 'regrain', 'fold-layers', 'fold-curved', 'sketch', 'erase']) {
            expect(outcomes.get(`${op}/ok`) ?? 0, op).toBeGreaterThan(0);
        }
        expect(outcomes.get('fillet/ok')).toBe(2);
        expect(outcomes.get('develop/ok')).toBe(3);
        expect(outcomes.get('patch/ok')).toBe(2);
    }, 120_000);

    // Undo then redo of draw.points gives the points new ids (https://github.com/commonplace-technologies/kernel/issues/1752).
    // Pinned as it is: when it is fixed this fails, and the pin becomes `expect(failure).toBeNull()`.
    it('redo of drawn points does not yet give back the same document', async () => {
        const { failure } = await runVerbSequence([{ op: 'sketch', shape: 2, at: [2, 2, 1], a: [-1, 1, 0], b: [0, 0, 0], radius: 1, host: null }], { undoRedo: true });
        expect(failure?.kind).toBe('redo');
        expect(failure?.messages).toEqual(['redo did not restore the result']);
    }, 60_000);
});
