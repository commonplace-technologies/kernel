/**
 * The nearest point of a curve that stands still over a span.
 *
 * A section curve through the point where it touches a face's rim stays at
 * that point over a span of its parameter (the trace's nodes there are one
 * point). The golden-section search read two probes on the span as a tie,
 * walked onto it, and gave the touch point as nearest to a point 7e-6
 * before it on the curve (fuzz hunt fb9ff3ce53, run 104: a cone's top rim
 * touching a box's side, the seam left unpaired in one frame only).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { nearestOnCurve } from './CurvedEdgeOps';

/** Along x from 0 to 1 over [0, 0.4], still at (1, 0, 0) over [0.4, 0.43], then up y. */
const curve = (t: number): Vector3 => (t < 0.4 ? new Vector3(t / 0.4, 0, 0) : t < 0.43 ? new Vector3(1, 0, 0) : new Vector3(1, t - 0.43, 0));
/** The same, still at (1, 0, 0) over [0.4, 0.41] only: one bracket sample on the span. */
const short = (t: number): Vector3 => (t < 0.4 ? new Vector3(t / 0.4, 0, 0) : t < 0.41 ? new Vector3(1, 0, 0) : new Vector3(1, t - 0.41, 0));

describe('nearest point on a curve that stands still over a span', () => {
    it.each([['two samples on the span', curve], ['one sample on the span', short]] as const)('finds the point before the span (%s)', (_, at) => {
        for (const back of [7e-6, 1e-4, 3e-3]) {
            const p = new Vector3(1 - back, 0, 0);
            const near = nearestOnCurve(at, p);
            expect(near.distance).toBeLessThan(1e-9);
            expect(near.t).toBeLessThan(0.4);
        }
    });

    it('finds the point after the span', () => {
        const p = new Vector3(1, 0.002, 0);
        expect(nearestOnCurve(curve, p).distance).toBeLessThan(1e-9);
    });

    // A third of the curve standing still: the point itself, or one off the curve beside it, reads the span's
    // start, the same parameter every time (fuzz hunt fb9ff3ce53, run 110: read at the span's far end, a cut
    // left the span on the other side of the split from its partner's, and the seam went unpaired).
    it('reads a long span at its start', () => {
        const long = (t: number): Vector3 => (t < 0.32 ? new Vector3(t / 0.32, 0, 0) : t < 0.68 ? new Vector3(1, 0, 0) : new Vector3(1, t - 0.68, 0));
        for (const p of [new Vector3(1, 0, 0), new Vector3(1.5, -0.5, 0)]) {
            const near = nearestOnCurve(long, p);
            expect(near.point.distanceTo(new Vector3(1, 0, 0))).toBeLessThan(1e-12);
            expect(near.t).toBeGreaterThanOrEqual(0.32 - 1e-2);
            expect(near.t).toBeLessThan(0.34);
        }
    });

    it('gives the span itself for a point off the curve beside it', () => {
        const near = nearestOnCurve(curve, new Vector3(1.5, -0.5, 0));
        expect(near.point.distanceTo(new Vector3(1, 0, 0))).toBeLessThan(1e-12);
    });
});
