/**
 * Rule 7c's converging check and `classifyRuling` compare span ratios
 * |B span| / |A span| within the fit band or within what rounding can move
 * them, whichever is wider (fuzz hunt bucket 3fd562e47e: a moveVertex left
 * a sliver cone, a 9.2e-5 rail against an 8-long one, whose ratios of
 * 86,957 differ by 1.2e-5 from rounding alone; the fixed 1e-5 band
 * rejected it). The replay is guards/hunt-3fd562e47e.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { spanRatioRounding, spanRatiosAgree } from './RulingClassifier';

/** Agreement of two ratios read off spans `aSpan` (rail A) and `bSpan` (rail B). */
function agree(r1: number, r2: number, aSpan: number, bSpan: number, lengthTol: number): boolean {
    return spanRatiosAgree(
        r1, spanRatioRounding(r1, aSpan, bSpan, lengthTol),
        r2, spanRatioRounding(r2, aSpan, bSpan, lengthTol),
    );
}

describe('span ratios of a ruled face agree within the fit band or their rounding', () => {
    it('a sliver cone: ratios of 86,957 apart by 1.2e-5 agree', () => {
        // The bucket's numbers: 1/8 spans of a 9.2e-5 and an 8-long rail, extent ~8.
        expect(agree(86957.445627, 86957.445615, 1.15e-5, 1, 8e-6)).toBe(true);
    });

    it('an arc against a line: ratios of 38.7 apart by 3e-5 still disagree', () => {
        // MeshValidator.test.ts "nearly similar rail pair": a 1.2° arc of
        // radius 1.25 against a line, 1/8 spans, extent ~6.
        expect(agree(38.7, 38.70003, 0.0032, 0.125, 6e-6)).toBe(false);
    });

    it('order-one ratios keep the fit band: 1e-5 apart agree, 2e-5 do not', () => {
        expect(agree(0.5, 0.5 + 0.9e-5, 0.25, 0.125, 1e-6)).toBe(true);
        expect(agree(0.5, 0.5 + 2e-5, 0.25, 0.125, 1e-6)).toBe(false);
    });

    it('a span of zero length counts as lengthTol long, not as infinite rounding', () => {
        expect(spanRatioRounding(0, 0.25, 0, 1e-6)).toBe(0);
        expect(Number.isFinite(spanRatioRounding(2, 0.25, 0, 1e-6))).toBe(true);
    });
});
