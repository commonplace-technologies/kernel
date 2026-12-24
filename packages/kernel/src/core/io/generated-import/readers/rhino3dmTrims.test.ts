/**
 * `cutChain`: a trim's chain cut where its edge's pieces end. An edge that
 * ends a hair past its surface's side (ABC 0007 00075507: 4.3e-7 on a trim
 * fitted to 1.1e-5) has a last piece whose image is one point of the chain.
 */
import { describe, expect, it } from 'vitest';
import { bezierPoint } from '../importNurbs';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { cutChain, type TrimChain } from './rhino3dmTrims';
import { straight } from './stepTrimChains';

const sheet: ImportNurbsSurface = {
    degreeU: 1, degreeV: 1, countU: 2, countV: 2, weights: [1, 1, 1, 1], knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
    controls: [[0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 0]],
};
const HAIR = 1e-4, TOL = 1e-3;
const along: TrimChain = [straight([0, 0.5], [0.5, 0.5]), straight([0.5, 0.5], [1, 0.5])];
/** Each run's ends along `u`. */
const runs = (parts: TrimChain[] | null) => parts?.map((c) => [bezierPoint(c[0], 0)[0], bezierPoint(c[c.length - 1], 1)[0]]);

describe('cutChain where an edge piece has no length on the surface', () => {
    const start: Vec3[] = [[0, 0.5, 0], [0.5, 0.5, 0]], end: Vec3[] = [[0.5, 0.5, 0], [1, 0.5, 0]];

    it('a hair at either end takes its own length of the run beside it', () => {
        const a = runs(cutChain(along, sheet, start, TOL, [HAIR, 0.5, 0.5]))!;
        expect(a.map((r) => r.map((x) => +x.toFixed(9)))).toEqual([[0, HAIR], [HAIR, 0.5], [0.5, 1]]);
        const b = runs(cutChain(along, sheet, end, TOL, [0.5, 0.5, HAIR]))!;
        expect(b.map((r) => r.map((x) => +x.toFixed(9)))).toEqual([[0, 0.5], [0.5, 1 - HAIR], [1 - HAIR, 1]]);
    });

    it('refused as before where the piece is longer than the tolerance, or its length is not given', () => {
        expect(cutChain(along, sheet, start, TOL, [2 * TOL, 0.5, 0.5])).toBeNull();
        expect(cutChain(along, sheet, start, TOL)).toBeNull();
    });
});
