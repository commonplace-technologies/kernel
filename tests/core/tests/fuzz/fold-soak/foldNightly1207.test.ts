/**
 * Fold-soak class the nightly fuzz job found on 7 December 2026 (seed 12).
 *
 * A fold that ends with creases brought shut (the sheet folded flat)
 * reports `reached` once the driven crease is within the drive's least
 * step of its goal, as the shut creases are within it of 180°. The fuzzer
 * held a reached crease to a millionth of a degree and flagged the fold
 * as missing its angle. It now holds it to that step.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { runFoldSequence } from './FoldFuzzer';
import '../../../../../packages/kernel/src/core/arrangement/ArrangementFaceSync';

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

it('a fold that ends folded flat reaches its angle within the drive\'s least step', async () => {
    const run = await runFoldSequence({
        pattern: { kind: 'vertex', odd: [1, 4], even: [4, 4] },
        steps: [
            { op: 'progress', progress: 1, contact: 'stop', bend: false },
            { op: 'mark', creases: [6, 19, 39, 63, 11, 45], kinds: [0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0], degrees: 90 },
            { op: 'fold', crease: 45, degrees: -123, followMarks: true, contact: 'stop', bend: false },
            { op: 'mark', creases: [20], kinds: [1, 1], degrees: 180 },
            { op: 'fold', crease: 40, degrees: -180, followMarks: false, contact: 'stop', bend: false },
        ],
    });
    expect(run.failure?.signature ?? null).toBeNull();
}, 120_000);
