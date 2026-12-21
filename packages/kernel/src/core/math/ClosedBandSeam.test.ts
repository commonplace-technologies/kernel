/**
 * `u`-seam placement for a holed CLOSED band, at the pure
 * parameter-domain level (no mesh, no rails).
 *
 * The contract the gateway depends on: given the `u` parameters of every
 * hole ring's rim samples, `resolveSeamShift` returns a GRID INDEX whose
 * abscissa can serve as `u = 0` with every ring landing strictly inside
 * the rotated domain — or `null` when the rings leave no such ruling, in
 * which case the `closed-band-wall` rejection survives.
 */
import { describe, it, expect } from 'vitest';
import {
    resolveSeamShift,
    resolveSeamThroughRings,
    rotateClosedSamples,
    wrapU,
} from './ClosedBandSeam';
import { seamBittenDomain, seamBites } from './SeamBite';
import { signedArea, type UvPoint } from './RuledStripTrim';

const CELLS = 64;

/** Rotate a ring into the domain the returned shift defines. */
function inDomain(ring: readonly number[], shift: number, cells = CELLS): number[] {
    return ring.map((u) => wrapU(u - shift / cells));
}

/** A rectangular window's rim in `u`: the two vertical edges contribute
 * nothing new, so a ring is just its four corner abscissae. */
function windowRing(u0: number, u1: number): number[] {
    return [u0, u1, u1, u0];
}

/** The ring is contiguous and strictly interior after rotation — the
 * property `triangulateTrimmedUnitSquare` needs of a hole ring. */
function expectContiguousInterior(ring: readonly number[], shift: number): void {
    const rotated = inDomain(ring, shift);
    for (const u of rotated) {
        expect(u).toBeGreaterThan(0);
        expect(u).toBeLessThan(1);
    }
    // No consecutive pair jumps across the domain: the ring's `u`-extent
    // is the same as it was on the circle.
    const spread = Math.max(...rotated) - Math.min(...rotated);
    const circleSpread = (() => {
        const sorted = [...ring].map(wrapU).sort((a, b) => a - b);
        let widestGap = 1 + sorted[0] - sorted[sorted.length - 1];
        for (let i = 1; i < sorted.length; i++) {
            widestGap = Math.max(widestGap, sorted[i] - sorted[i - 1]);
        }
        return 1 - widestGap;
    })();
    expect(spread).toBeCloseTo(circleSpread, 12);
}

describe('resolveSeamShift — where the seam goes', () => {
    it('a hole near but not spanning the seam moves the seam away from it', () => {
        const ring = windowRing(0.02, 0.12);
        const shift = resolveSeamShift([ring], CELLS);
        expect(shift).not.toBeNull();
        expectContiguousInterior(ring, shift!);
        // At least one full column of clearance on both sides.
        const rotated = inDomain(ring, shift!);
        expect(Math.min(...rotated)).toBeGreaterThanOrEqual(1 / CELLS);
        expect(Math.max(...rotated)).toBeLessThanOrEqual(1 - 1 / CELLS);
    });

    it('a hole straddling the seam becomes contiguous', () => {
        // θ ∈ [−30°, +30°] — the pre-image is [0.9167, 1) ∪ [0, 0.0833].
        const ring = windowRing(0.9167, 0.0833);
        const shift = resolveSeamShift([ring], CELLS);
        expect(shift).not.toBeNull();
        const rotated = inDomain(ring, shift!);
        for (const u of rotated) {
            expect(u).toBeGreaterThan(0);
            expect(u).toBeLessThan(1);
        }
        // The rotated extent is the window's own 60°, not the 300°
        // complement — the seam went into the big gap.
        expect(Math.max(...rotated) - Math.min(...rotated))
            .toBeCloseTo(0.1666, 3);
    });

    it('two holes on opposite sides both land inside one domain', () => {
        const a = windowRing(0.05, 0.15);
        const b = windowRing(0.55, 0.65);
        const shift = resolveSeamShift([a, b], CELLS);
        expect(shift).not.toBeNull();
        expectContiguousInterior(a, shift!);
        expectContiguousInterior(b, shift!);
    });

    it('the chosen seam is the MIDDLE of the widest gap, not the first fit', () => {
        // One window at u ∈ [0.10, 0.20] leaves a gap of [0.20, 1.10];
        // its middle is 0.65.
        const shift = resolveSeamShift([windowRing(0.10, 0.20)], CELLS);
        expect(shift).not.toBeNull();
        expect(shift! / CELLS).toBeGreaterThan(0.60);
        expect(shift! / CELLS).toBeLessThan(0.70);
    });

    it('the answer does not depend on where the ring list starts', () => {
        const a = windowRing(0.05, 0.15);
        const b = windowRing(0.55, 0.65);
        expect(resolveSeamShift([a, b], CELLS))
            .toBe(resolveSeamShift([b, a], CELLS));
    });
});

describe('resolveSeamShift — when no seam exists', () => {
    it('holes leaving only sub-column gaps reject', () => {
        // Eight windows around the band, gaps of ~0.4 of a column.
        const rings: number[][] = [];
        for (let i = 0; i < 8; i++) {
            const c = i / 8;
            rings.push(windowRing(c + 0.003, c + 0.125 - 0.003));
        }
        expect(resolveSeamShift(rings, CELLS)).toBeNull();
    });

    it('a ring that WINDS around the band rejects', () => {
        // A slot all the way round: its shortest-way deltas sum to a
        // full turn, so every ruling meets it.
        const ring = [0, 0.2, 0.4, 0.6, 0.8];
        expect(resolveSeamShift([ring], CELLS)).toBeNull();
    });

    it('a ring with fewer than three distinct samples rejects', () => {
        expect(resolveSeamShift([[0.3, 0.3, 0.3]], CELLS)).toBeNull();
    });

    it('no rings at all is not a seam question', () => {
        expect(resolveSeamShift([], CELLS)).toBeNull();
    });

    it('a grid too coarse to carry a seam rejects', () => {
        expect(resolveSeamShift([windowRing(0.1, 0.2)], 3)).toBeNull();
    });
});

describe('rotateClosedSamples', () => {
    const samples = ['a', 'b', 'c', 'd', 'a'];

    it('is a cyclic permutation that repeats the new origin at both ends', () => {
        expect(rotateClosedSamples(samples, 0)).toEqual(['a', 'b', 'c', 'd', 'a']);
        expect(rotateClosedSamples(samples, 1)).toEqual(['b', 'c', 'd', 'a', 'b']);
        expect(rotateClosedSamples(samples, 3)).toEqual(['d', 'a', 'b', 'c', 'd']);
    });

    it('serves the SAME objects, never copies — the emitted strip has to '
        + 'land on the rail points the neighboring cap emits', () => {
        const objs = [{ i: 0 }, { i: 1 }, { i: 2 }, { i: 3 }, { i: 0 }];
        const rotated = rotateClosedSamples(objs, 2);
        expect(rotated[0]).toBe(objs[2]);
        expect(rotated[4]).toBe(objs[2]);
        expect(rotated[1]).toBe(objs[3]);
        expect(rotated[2]).toBe(objs[0]);
    });

    it('preserves the cyclic sample SET for every shift', () => {
        for (let s = 0; s < 4; s++) {
            const rotated = rotateClosedSamples(samples, s);
            expect(rotated.length).toBe(samples.length);
            expect([...new Set(rotated)].sort()).toEqual(['a', 'b', 'c', 'd']);
        }
    });
});

describe('wrapU', () => {
    it('reduces into the half-open unit interval', () => {
        expect(wrapU(0)).toBe(0);
        expect(wrapU(0.25)).toBe(0.25);
        expect(wrapU(1)).toBe(0);
        expect(wrapU(1.25)).toBeCloseTo(0.25, 15);
        expect(wrapU(-0.25)).toBeCloseTo(0.75, 15);
        // The rounding trap: a tiny negative floors to −1 and rounds
        // back to exactly 1, which must not escape the range.
        expect(wrapU(-1e-18)).toBe(0);
        expect(wrapU(Number.NaN)).toBe(0);
    });
});

describe('resolveSeamThroughRings (openings nearly all the way round)', () => {
    /** A rectangular window's rim samples in `u` over `[u0, u1]` (wrapped). */
    const rect = (u0: number, u1: number): number[] => {
        const out: number[] = [];
        for (let i = 0; i <= 8; i++) out.push(u0 + (u1 - u0) * i / 8);
        for (let i = 8; i >= 0; i--) out.push(u0 + (u1 - u0) * i / 8);
        return out.map((u) => ((u % 1) + 1) % 1);
    };
    const eight = Array.from({ length: 8 }, (_, i) => rect(i / 8 + 0.003, (i + 1) / 8 - 0.003));

    it('no clear ruling, so resolveSeamShift has none; one runs through a single opening, clear of the rest', () => {
        expect(resolveSeamShift(eight, 64)).toBeNull();
        const r = resolveSeamThroughRings(eight, 64)!;
        expect(r).not.toBeNull();
        expect(r.rings).toHaveLength(1);
        const ring = eight[r.rings[0]];
        const uk = r.shift / 64;
        // Inside that ring's span by at least a column.
        const lo = Math.min(...ring), hi = Math.max(...ring);
        expect(uk - lo).toBeGreaterThanOrEqual(1 / 64);
        expect(hi - uk).toBeGreaterThanOrEqual(1 / 64);
    });

    it('two staggered rows: the ruling runs through one opening of each', () => {
        const upper = Array.from({ length: 8 }, (_, i) => rect((i + 0.5) / 8 + 0.003, (i + 1.5) / 8 - 0.003));
        const r = resolveSeamThroughRings([...eight, ...upper], 64);
        expect(r?.rings).toHaveLength(2);
    });

    it('a ring that winds round the band has no seam at all', () => {
        const slot = Array.from({ length: 33 }, (_, i) => (i / 32) % 1);
        expect(resolveSeamThroughRings([slot], 64)).toBeNull();
    });
});

describe('SeamBite', () => {
    // A window straddling the seam in the rotated domain: u' ∈ [0.95, 1) ∪ [0, 0.05).
    const ring: UvPoint[] = [[0.95, 0.3], [0.03, 0.3], [0.05, 0.3], [0.05, 0.6], [0.97, 0.6], [0.95, 0.6]];

    it('the domain less the window is the square with a bite out of each side edge, its area the square less the window', () => {
        const outer = seamBittenDomain([ring])!;
        expect(outer).not.toBeNull();
        expect(signedArea(outer)).toBeCloseTo(1 - 0.1 * 0.3, 12);
        // The cut points are on the seam exactly, both sides.
        expect(outer.filter((p) => p[0] === 0 && (p[1] === 0.3 || p[1] === 0.6))).toHaveLength(2);
        expect(outer.filter((p) => p[0] === 1 && (p[1] === 0.3 || p[1] === 0.6))).toHaveLength(2);
    });

    it('the pane filling it is the two pieces either side of the seam', () => {
        const pieces = seamBites(ring)!;
        expect(pieces).toHaveLength(2);
        const areas = pieces.map(signedArea);
        expect(areas.every((a) => a > 0)).toBe(true);
        expect(areas[0] + areas[1]).toBeCloseTo(0.1 * 0.3, 12);
    });

    it('a ring the seam misses, or crosses at a vertex, is not cut', () => {
        expect(seamBittenDomain([[[0.4, 0.3], [0.5, 0.3], [0.5, 0.6], [0.4, 0.6]]])).toBeNull();
        expect(seamBites([[0, 0.3], [0.05, 0.3], [0.05, 0.6], [0.95, 0.6]])).toBeNull();
    });
});
