/**
 * Hunt finds of 2 January 2027: a curve drawn from a point a weld away from
 * a box's corner kept its given end, off the vertex it welded to
 * (21833caa69); a tangent strip whose directrix has a handle on its end
 * point, and a conic strip scaled by -1 about its apex, were made invalid
 * or threw (357e42ed9d, c743665afb). The curve now ends on its vertices;
 * the two strips refuse.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { runVerbSequence, type VerbStep } from './VerbFuzzer';

beforeAll(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterAll(() => { _resetMeshPostconditionGate(); });

const run = async (steps: VerbStep[]) => {
    const { failure, outcomes } = await runVerbSequence(steps, { undoRedo: true });
    return { failure: failure && `${failure.signature} ${failure.messages[0]}`, outcomes: Object.fromEntries(outcomes) };
};

describe('verb soak finds, 2 January 2027', () => {
    it('a curve from a point a weld from a corner ends on the corner', async () => {
        const r = await run([
            { op: 'box', root: false, at: [1, 0, 0], size: [1, 1, 1], turn: 0, jitter: 3 },
            { op: 'sketch', shape: 1, at: [2, 0, 0], a: [0, 0, 0], b: [0, 0, 0], radius: 3, host: 0 },
        ] as VerbStep[]);
        expect(r.failure).toBeNull();
        expect(r.outcomes['sketch/ok']).toBe(1);
    }, 60_000);

    it('a tangent strip whose tangent vanishes at an end refuses', async () => {
        const r = await run([{ op: 'develop', kind: -1, controls: [[0, 3, 0], [-2, 3, 0], [0, 0, 0], [0, 0, 0]], along: [0, 0, 0], scale: 0, far: 1 }] as VerbStep[]);
        expect(r.failure).toBeNull();
        expect(r.outcomes).toEqual({ 'develop/degenerate-directrix': 1 });
    }, 60_000);

    it('a conic strip scaled by -1 through its apex refuses', async () => {
        const r = await run([{ op: 'develop', kind: 1, controls: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]], along: [0, 0, 0], scale: -1, far: 0 }] as VerbStep[]);
        expect(r.failure).toBeNull();
        expect(r.outcomes).toEqual({ 'develop/degenerate-ruling': 1 });
    }, 60_000);
});
