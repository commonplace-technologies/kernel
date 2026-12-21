/**
 * The transitive weld of imported points (`weldPoints`, ADR-041 amendment
 * 2026-10-20), against the two faults of the grid rounding it replaced.
 */
import { describe, it, expect } from 'vitest';
import { weldPoints } from './weld';

describe('weldPoints', () => {
    const band = 1e-3;

    it('joins two points a hair apart either side of a cell boundary', () => {
        // Rounding to the band put these in different cells: 0.0015 → 2, 0.0014999… → 1.
        const { rep, moved } = weldPoints([0.0015, 0, 0, 0.0015 - 1e-15, 0, 0], band);
        expect([...rep]).toEqual([0, 0]);
        expect(moved).toBe(1);
    });

    it('keeps apart two points farther apart than the band, though rounding put them in one cell', () => {
        const { rep, moved } = weldPoints([0.00051, 0.00051, 0.00051, 0.00149, 0.00149, 0.00149], band);
        expect([...rep]).toEqual([0, 1]);
        expect(moved).toBe(0);
    });

    it('is transitive, and a set is stood for by its first point', () => {
        // 2 is within the band of 1 only, 1 of both; 3 repeats 2 exactly; 4 is alone.
        const { rep, moved } = weldPoints([0.0009, 0, 0, 0, 0, 0, 0.0018, 0, 0, 0.0018, 0, 0, 1, 1, 1], band);
        expect([...rep]).toEqual([0, 0, 0, 0, 4]);
        expect(moved).toBe(2);
    });

    it('joins only exact repeats with a band of zero', () => {
        const { rep } = weldPoints([1, 2, 3, 1, 2, 3, 1, 2, 3 + 1e-12], 0);
        expect([...rep]).toEqual([0, 0, 2]);
    });
});
