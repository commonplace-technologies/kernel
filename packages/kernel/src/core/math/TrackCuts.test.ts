import { describe, expect, it } from 'vitest';
import { trigPieceCuts, type TrigTrack } from './TrackCuts';

// A unit circle about (0, 1), from angle 0 all the way round.
const circle: TrigTrack = { c: [0, 1], U: [1, 0], V: [0, 1], a0: 0, da: 2 * Math.PI };
const at = (t: TrigTrack, s: number): [number, number] => {
    const th = t.a0 + s * t.da;
    return [t.c[0] + t.U[0] * Math.cos(th) + t.V[0] * Math.sin(th), t.c[1] + t.U[1] * Math.cos(th) + t.V[1] * Math.sin(th)];
};

describe('trigPieceCuts', () => {
    it('finds both crossings of a line the circle only just dips below, which 1/32 samples step over', () => {
        // The line y = 1e-4: the circle's bottom (s = 0.75) dips 1e-4 under it, crossing it 0.0045 of the turn apart.
        const cuts = trigPieceCuts(circle, { kind: 'seg', a: [-1, 1e-4], b: [1, 1e-4] })!;
        expect(cuts).toHaveLength(2);
        expect(Math.abs(cuts[1] - cuts[0])).toBeLessThan(1 / 64);
        for (const s of cuts) expect(at(circle, s)[1]).toBeCloseTo(1e-4, 12);
    });

    it('keeps only the crossings within the arc it runs over, either way round', () => {
        const half: TrigTrack = { ...circle, a0: Math.PI, da: -Math.PI }; // the top half, run from the left
        const cuts = trigPieceCuts(half, { kind: 'seg', a: [0.5, -5], b: [0.5, 5] })!;
        expect(cuts).toHaveLength(1);
        expect(at(half, cuts[0])[0]).toBeCloseTo(0.5, 12);
        expect(at(half, cuts[0])[1]).toBeGreaterThan(1);
    });

    it('crosses an arc piece in closed form, and leaves an ellipse against an arc to the sampled search', () => {
        const arc = { kind: 'arc' as const, c: [0, -0.5] as [number, number], r: 1, a0: 0, sweep: Math.PI, a: [1, -0.5] as [number, number], b: [-1, -0.5] as [number, number] };
        const cuts = trigPieceCuts(circle, arc)!;
        expect(cuts).toHaveLength(2);
        for (const s of cuts) { const q = at(circle, s); expect(Math.hypot(q[0], q[1] + 0.5)).toBeCloseTo(1, 12); }
        expect(trigPieceCuts({ ...circle, U: [2, 0] }, arc)).toBeNull();
    });
});
