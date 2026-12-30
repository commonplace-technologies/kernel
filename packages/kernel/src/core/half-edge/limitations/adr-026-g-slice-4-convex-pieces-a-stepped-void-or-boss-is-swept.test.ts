// Regression for docs/limitations/live/offset-of-a-trimmed-rail-wall-refuses-what-it-cannot-carry.md
import { describe, it, beforeAll } from 'vitest';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { loadExactBooleanEngine } from '../../bsp/MeshBoolean';
import { expectSwept, steppedBoss, steppedNotch } from './sweptPieces.testutil';

// The limitations list: the same entry, item (e). Split from the slice-4 regression for its run time (each sweep takes 10 to 30 s).
describe('regression: ADR-026 §G slice 4 — past the outline\'s limit a stepped void or boss is swept as four convex pieces', () => {
    beforeAll(async () => {
        await loadDevelopedArcEvaluator();
        await loadExactBooleanEngine();
    }, 120_000);

    it.each([
        ['a stepped notch', steppedNotch, 0.5],
        ['a stepped notch', steppedNotch, 1],
        ['a stepped boss over the rim', steppedBoss, -0.5],
        ['a stepped boss over the rim', steppedBoss, -1.5],
    ] as const)('%s, pushed %s past the outline: the sweep leaves the same notch or boss on the offset frustum', (_, make, d) => {
        expectSwept(make, d);
    }, 240_000);
});
