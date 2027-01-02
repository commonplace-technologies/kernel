import { spendWork } from '../WorkBudget';

/**
 * The most segments one curve is drawn with. A chord deviation below a
 * float's resolution of the radius, or a sweep a document stored as any
 * number, would otherwise ask for unbounded points (external security
 * review, 2026-11-30). A full circle at the finest deviation a model's
 * tolerance allows needs a few thousand; a large arc at a chord of 1e-9
 * about 70 000. About 24 MB of points at most.
 * @internal
 */
export const MAX_CURVE_SEGMENTS = 1 << 20;

/**
 * A segment count `n` as drawn: at least 1, at most
 * {@link MAX_CURVE_SEGMENTS}, and the most when `n` is not finite (a step of 0).
 * @internal
 */
export function boundedSegments(n: number): number {
    const segments = Number.isFinite(n) ? Math.min(MAX_CURVE_SEGMENTS, Math.max(1, n)) : MAX_CURVE_SEGMENTS;
    // What a curve is drawn with is spent from the work in force (one face drawn, one file read).
    spendWork(segments);
    return segments;
}
