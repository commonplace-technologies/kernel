/**
 * `RulingSnap` — a cut vertex on the straight ruling two walls share is
 * solved on that ruling, where the three-surface solve has no isolated
 * root (the two walls continue one smooth wall).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { RailPairValue } from '../math/RailPairSurface';
import { solveOnSharedRuling } from './RulingSnap';

const seg = (a: [number, number, number], b: [number, number, number]) => ({ type: 'segment' as const, a: new Vector3(...a), b: new Vector3(...b) });
const pair = (a0: [number, number, number], a1: [number, number, number], b0: [number, number, number], b1: [number, number, number]): RailPairValue =>
    ({ railA: seg(a0, a1), railB: seg(b0, b1) });

// Two walls of one flat sheet y = 0, meeting along the ruling x = 0, and a
// tilted strip crossing them (z = 0.4 + 0.1·y).
const left = pair([-1, 0, 0], [0, 0, 0], [-1, 0, 1], [0, 0, 1]);
const right = pair([0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 1]);
const tilted = pair([-1, -1, 0.3], [1, -1, 0.3], [-1, 1, 0.5], [1, 1, 0.5]);

describe('solveOnSharedRuling', () => {
    it('a vertex near where a third surface crosses the shared ruling goes exactly there', () => {
        const p = new Vector3(0.001, 0.0005, 0.41);
        const q = solveOnSharedRuling(p, [tilted, left, right], [], 1e-12, 0.1)!;
        expect(q).not.toBeNull();
        expect(q.distanceTo(new Vector3(0, 0, 0.4))).toBeLessThan(1e-12);
    });

    it('with a plane at the vertex, the ruling meets the plane', () => {
        const q = solveOnSharedRuling(new Vector3(0, 0.001, 0.62), [left, right], [{ normal: new Vector3(0, 0, 1), point: new Vector3(0, 0, 0.6) }], 1e-12, 0.1)!;
        expect(q.distanceTo(new Vector3(0, 0, 0.6))).toBeLessThan(1e-15);
    });

    it('no shared ruling within reach, or nothing else to meet: null', () => {
        const apart = pair([2, 0, 0], [3, 0, 0], [2, 0, 1], [3, 0, 1]);
        expect(solveOnSharedRuling(new Vector3(0, 0, 0.4), [left, apart, tilted], [], 1e-12, 0.1)).toBeNull();
        expect(solveOnSharedRuling(new Vector3(0, 0, 0.4), [left, right], [], 1e-12, 0.1)).toBeNull();
        expect(solveOnSharedRuling(new Vector3(0.5, 0, 0.4), [left, right, tilted], [], 1e-12, 0.1)).toBeNull();
    });
});
