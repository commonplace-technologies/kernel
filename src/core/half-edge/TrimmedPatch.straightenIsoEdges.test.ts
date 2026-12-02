/**
 * `straightenIsoEdges`: a rim that runs along one parameter line, read back
 * off its trim a hair off that line, is put exactly on it, so earcut does not
 * take three of its samples for a triangle (NIST CTC 02, face 587: `u` drifted
 * 4e-12 along a fillet's edge, and the flat triangle folded the face over its
 * neighbor). An edge across the lines, or one whose samples really differ,
 * is left as it is.
 */
import { describe, it, expect } from 'vitest';
import { onNeighbourLine, straightenIsoEdges } from './IsoEdgeStraighten';
import type { UvPoint } from '../math/RuledStripTrim';

describe('straightenIsoEdges', () => {
    // A rectangle: edge 0 along v = 0.1, edge 1 up u = 0.9, edge 2 along
    // v = 0.9, edge 3 down u ≈ 0.1 (four samples, `u` off by rounding).
    const ring = (): UvPoint[] => [
        [0.1, 0.1], [0.9, 0.1],
        [0.9, 0.9],
        [0.1000000000040, 0.9], [0.1000000000035, 0.6], [0.1000000000014, 0.3],
    ];
    const starts = [0, 1, 2, 3];

    it('puts an edge along a parameter line exactly on it', () => {
        const uv = straightenIsoEdges(ring(), starts);
        expect(uv.slice(3).map((p) => p[0])).toEqual([0.100000000004, 0.100000000004, 0.100000000004]);
        // The edge's other end (the loop's first point) is on it too.
        expect(uv[0]).toEqual([0.100000000004, 0.1]);
        // Its `v` are left as they were.
        expect(uv.slice(3).map((p) => p[1])).toEqual([0.9, 0.6, 0.3]);
    });

    it('leaves an edge whose samples really differ', () => {
        const r = ring();
        r[4] = [0.12, 0.6];
        const uv = straightenIsoEdges(r, starts);
        expect(uv[4]).toEqual([0.12, 0.6]);
        expect(uv[5]).toEqual([0.1000000000014, 0.3]);
    });

    // NIST CTC 02 AP242 (face a87): an iso-edge along `u = 0`, read back up
    // to 3.5e-6 off it over a run of 0.064 in `v`, the samples within 1e-6
    // already snapped onto the side and the rest not. Earcut fanned from the
    // first sample off the side over the ones on it, and the fan folded the
    // face over its neighbor (a72), each covering the sliver from its side.
    it('puts an edge wandering a few millionths off a domain side on it', () => {
        const uv: UvPoint[] = [
            [0, 0.7639571], [0, 0.7579482], [0, 0.7519435], [0.0000012, 0.75], [0.0000017, 0.7479425],
            [0.0000035, 0.7319553], [0.0000025, 0.7000626],
            [0.5, 0.7], [0.5, 0.77],
        ];
        const out = straightenIsoEdges(uv, [0, 6, 7, 8]);
        expect(out.slice(0, 7).map((p) => p[0])).toEqual([0, 0, 0, 0, 0, 0, 0]);
        expect(out.slice(0, 7).map((p) => p[1])).toEqual([0.7639571, 0.7579482, 0.7519435, 0.75, 0.7479425, 0.7319553, 0.7000626]);
    });

    // NIST FTC 10 AP242 (face be5): a whole rim read 3.4e-6 below `v = 1`.
    it('puts an edge read a few millionths off a domain side on the side, not at its first sample', () => {
        const uv: UvPoint[] = [[0.445, 0.9999966], [0.4, 0.9999966], [0.3, 0.9999966], [0.1, 0.5], [0.4, 0.5]];
        const out = straightenIsoEdges(uv, [0, 2, 3, 4]);
        expect(out.slice(0, 3).map((p) => p[1])).toEqual([1, 1, 1]);
    });

    it('leaves an edge whose bow is real at its run', () => {
        const uv: UvPoint[] = [[0, 0.7], [0.0005, 0.73], [0, 0.76], [0.5, 0.76], [0.5, 0.7]];
        const out = straightenIsoEdges(uv, [0, 2, 3, 4]);
        expect(out[1]).toEqual([0.0005, 0.73]);
    });
});

describe('onNeighbourLine', () => {
    const third = [0, 1 / 9, 2 / 9, 1 / 3, 4 / 9, 5 / 9, 2 / 3, 7 / 9, 8 / 9, 1];
    const lines = Array.from({ length: 25 }, (_, i) => i / 24);

    // NIST FTC 10 AP242 (face be5): the rim along `u = 1` crosses `v = 1/3`;
    // this face minted the crossing at 1/3, the face across minted its own,
    // read back here 1.1e-6 below the line, after it. The ring doubled back.
    it('puts a point a hair off a line its neighbor is on, on the line', () => {
        const uv: UvPoint[] = [[1, 0.327263637], [1, 1 / 3], [1, 0.333332228], [1, 0.34], [0.9, 0.34], [0.9, 0.3]];
        const out = onNeighbourLine(uv, lines, third);
        expect(out[2]).toEqual([1, 1 / 3]);
        expect(out[0]).toEqual([1, 0.327263637]);
    });

    // NIST CTC 02 AP242 (face a72): a curved rim passes near a cell line.
    // Snapping every point near a line put a step into it, and the fill
    // folded; a point whose neighbors are off the line stays.
    it('leaves a point near a line when no neighbor is on it', () => {
        const uv: UvPoint[] = [[0.5, 0.333331], [0.51, 0.333335], [0.52, 0.33334], [0.52, 0.5], [0.5, 0.5]];
        const out = onNeighbourLine(uv.map((p) => [p[0], p[1]] as UvPoint), lines, third);
        expect(out).toEqual(uv);
    });

    it('leaves a point off a line by more than a ten-thousandth of the finest cell', () => {
        const uv: UvPoint[] = [[1, 0.3], [1, 1 / 3], [1, 0.33331], [0.9, 0.34]];
        const out = onNeighbourLine(uv, lines, third);
        expect(out[2]).toEqual([1, 0.33331]);
    });
});
