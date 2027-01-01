import { describe, expect, it } from 'vitest';

import {
    CUT_DEPTH_EPS,
    classifyDepth,
    classifyDepthSpan,
    cutDepthBand,
    cutRegions,
    rangeRuns,
    type CutConvention,
} from './CutConventions';

const SLAB: CutConvention = { kind: 'slab', lower: -0.2, upper: 0.3 };
const HALFSPACE: CutConvention = { kind: 'halfspace' };

describe('classifyDepth — slab', () => {
    it('partitions solid / cut / above around the band', () => {
        expect(classifyDepth(-5, SLAB)).toBe('solid');
        expect(classifyDepth(0, SLAB)).toBe('cut');
        expect(classifyDepth(5, SLAB)).toBe('above');
    });

    it('band boundaries are inclusive toward cut (within eps)', () => {
        expect(classifyDepth(-0.2, SLAB)).toBe('cut');
        expect(classifyDepth(0.3, SLAB)).toBe('cut');
        expect(classifyDepth(-0.2 - CUT_DEPTH_EPS / 2, SLAB)).toBe('cut');
        expect(classifyDepth(0.3 + CUT_DEPTH_EPS / 2, SLAB)).toBe('cut');
        // …but a clear step past eps is outside.
        expect(classifyDepth(-0.2 - 1e-6, SLAB)).toBe('solid');
        expect(classifyDepth(0.3 + 1e-6, SLAB)).toBe('above');
    });
});

describe('classifyDepth — halfspace', () => {
    it('plane is cut; far side solid; near (viewer) side hidden', () => {
        expect(classifyDepth(0, HALFSPACE)).toBe('cut');
        expect(classifyDepth(CUT_DEPTH_EPS / 2, HALFSPACE)).toBe('cut');
        expect(classifyDepth(-1, HALFSPACE)).toBe('solid');
        expect(classifyDepth(1, HALFSPACE)).toBe('removed');
    });
});

describe('classifyDepth — the band scales with the cut', () => {
    it('the unit-size band is the default', () => {
        expect(cutDepthBand(1)).toBe(CUT_DEPTH_EPS);
    });

    it.each([1e-12, 1e-3, 1, 1e3, 1e9])('a slab of %s× the size keeps the same posture', (k) => {
        const slab: CutConvention = { kind: 'slab', lower: -0.2 * k, upper: 0.3 * k };
        const band = cutDepthBand(k);
        expect(classifyDepth(-0.2 * k - band / 2, slab, band)).toBe('cut');
        expect(classifyDepth(0.3 * k + band / 2, slab, band)).toBe('cut');
        expect(classifyDepth(-0.2 * k - 1e-6 * k, slab, band)).toBe('solid');
        expect(classifyDepth(0.3 * k + 1e-6 * k, slab, band)).toBe('above');
        expect(classifyDepthSpan(-k, -0.5 * k, slab, band)).toBe('solid');
    });
});

describe('classifyDepthSpan', () => {
    it('a span inside one region keeps its single class', () => {
        expect(classifyDepthSpan(-5, -1, SLAB)).toBe('solid');
        expect(classifyDepthSpan(1, 5, SLAB)).toBe('above');
        expect(classifyDepthSpan(1, 5, HALFSPACE)).toBe('removed');
    });

    it('a span crossing any boundary reports cut', () => {
        expect(classifyDepthSpan(-5, 0, SLAB)).toBe('cut');
        expect(classifyDepthSpan(-5, 5, SLAB)).toBe('cut');
        expect(classifyDepthSpan(-1, 1, HALFSPACE)).toBe('cut');
    });
});

describe('cutRegions — the splitter driving table', () => {
    it('slab: two boundaries, solid/cut/above ascending', () => {
        expect(cutRegions(SLAB)).toEqual({
            boundaries: [-0.2, 0.3],
            classes: ['solid', 'cut', 'above'],
        });
    });

    it('halfspace: one boundary at the plane, solid below, hidden above', () => {
        expect(cutRegions(HALFSPACE)).toEqual({
            boundaries: [0],
            classes: ['solid', 'removed'],
        });
    });
});

describe('range cuts', () => {
    const RANGE: CutConvention = { kind: 'range', cutAt: -1, near: 0.5, far: 2 };

    it('keeps near in front of the cut surface and far behind it', () => {
        expect(classifyDepth(-1, RANGE)).toBe('cut');
        expect(classifyDepth(-0.75, RANGE)).toBe('above');
        expect(classifyDepth(0, RANGE)).toBe('removed');
        expect(classifyDepth(-2.5, RANGE)).toBe('solid');
        expect(classifyDepth(-3.5, RANGE)).toBe('removed');
    });

    it('a flat range is one unbounded run; a jogged one splits along u', () => {
        expect(rangeRuns(RANGE)).toEqual([{ from: -Infinity, to: Infinity, cut: RANGE }]);
        const jogged: CutConvention = { ...RANGE, steps: [{ at: 0, cutAt: -1 }, { at: 2, cutAt: -3 }] };
        const runs = rangeRuns(jogged);
        expect(runs.map((r) => [r.from, r.to])).toEqual([[-Infinity, 2], [2, Infinity]]);
        expect(runs.map((r) => r.cut.kind === 'range' && r.cut.cutAt)).toEqual([-1, -3]);
    });
});
