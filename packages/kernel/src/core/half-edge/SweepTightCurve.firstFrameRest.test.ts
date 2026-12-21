/**
 * ADR-108 Layer 4: a sweep past a tight Bézier or ellipse turn, the last four cases in the first frame.
 * Split from `SweepTightCurve.test.ts` (which says what is checked) so no
 * one file holds a CI shard for ten minutes.
 */
import { describe, it, beforeAll } from 'vitest';
import { FRAMES, type Frame } from './PlaneResolve.testutil';
import { CASES, checkTightSweep, loadTightSweep, TIGHT_SWEEP_TIMEOUT } from './SweepTightCurve.testutil';

beforeAll(loadTightSweep);

describe.each([FRAMES[0]])('a sweep past a tight Bézier or ellipse turn — $name', (f: Frame) => {
    it.each(CASES.slice(3))('$name: closed shells, valid, crossing nothing, holding what the profile sweeps', ({ profile, steps }) => checkTightSweep(f, profile, steps), TIGHT_SWEEP_TIMEOUT);
});
