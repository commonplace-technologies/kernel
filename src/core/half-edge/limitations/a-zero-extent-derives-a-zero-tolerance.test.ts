// Regression for docs/limitations/retired/a-zero-extent-derives-a-zero-tolerance.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { planarityBand, scaleFor } from '../../math/ScaleRelativeTolerance';

describe('regression: a zero extent gives a zero band — CLOSED 2026-11-28', () => {
    const coincident = [new Vector3(3, 4, 5), new Vector3(3, 4, 5), new Vector3(3, 4, 5)];

    it('scaleFor still answers 0 for no extent, and a distance measured from one of the points is zero', () => {
        expect(scaleFor(coincident)).toBe(0);
        expect(coincident[1].clone().sub(coincident[0]).length()).toBe(0);
    });

    it('has a band above zero (the bands floor a zero scale)', () => {
        expect(planarityBand(scaleFor(coincident))).toBeGreaterThan(0);
    });
});
