/**
 * A `patch-intersection` edge's span solve gives up where Newton has run
 * off the two surfaces' domains (`offDomain`), instead of reading a
 * rational rail there: ABC 0007-00077043's push carve ran one to
 * t ≈ 6e24, where the rail's weight sum vanishes and the read threw
 * (`internal:threw`); it now reads that span as unsolved.
 */
import { describe, expect, it } from 'vitest';
import { offDomain } from './PatchIntersectionEdge';

const unit = { u0: 0, u1: 1, v0: 0, v1: 1 };

describe('offDomain', () => {
    it('keeps a step up to one domain width past an edge', () => {
        for (const [u, v] of [[0.5, 0.5], [-1, 0.5], [2, 0.5], [0.5, -1], [0.5, 2], [1.9, -0.9]]) {
            expect(offDomain(unit, u, v)).toBe(false);
        }
    });

    it('gives up beyond it, on either parameter', () => {
        for (const [u, v] of [[-1.01, 0.5], [2.01, 0.5], [0.5, -1.01], [0.5, 2.01], [5.8e24, 0.5]]) {
            expect(offDomain(unit, u, v)).toBe(true);
        }
    });

    it('reads a domain that is not the unit square by its own width', () => {
        const d = { u0: 10, u1: 14, v0: -2, v1: -1 };
        expect(offDomain(d, 6, -1.5)).toBe(false);
        expect(offDomain(d, 5.9, -1.5)).toBe(true);
        expect(offDomain(d, 12, -3.1)).toBe(true);
    });
});
