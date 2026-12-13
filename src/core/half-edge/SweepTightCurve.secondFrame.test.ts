/**
 * ADR-108 Layer 4: a sweep past a tight Bézier or ellipse turn, the cases checked in every frame, in the second frame.
 * Split from `SweepTightCurve.test.ts` (which says what is checked) so no
 * one file holds a CI shard for ten minutes.
 */
import { describe, it, beforeAll } from 'vitest';
import { FRAMES, type Frame } from './PlaneResolve.testutil';
import { CASES, checkTightSweep, loadTightSweep, TIGHT_SWEEP_TIMEOUT } from './SweepTightCurve.testutil';

beforeAll(loadTightSweep);

describe.each([FRAMES[1]])('a sweep past a tight Bézier or ellipse turn — $name', (f: Frame) => {
    it.each(CASES.filter((c) => c.all))('$name: closed shells, valid, crossing nothing, holding what the profile sweeps', ({ profile, steps }) => checkTightSweep(f, profile, steps), TIGHT_SWEEP_TIMEOUT);
});
