/**
 * `weldEndsInTubes` moves a line's end onto a curved piece's end within
 * the weld band. Two copies of one contact line (found from each face
 * beside it) end at one point up to rounding; where that point is a band
 * from a curved end, both copies must get the same answer (ABC 00066670
 * push: one moved and one did not, `imprint:unpartnered`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve } from './EdgeCurve';
import type { ImprintCurve } from './Imprint';
import { weldEndsInTubes } from './ImprintTubes';

/** A stand-in for a curved curve: the weld reads only its kind and ends. */
const ARC = { type: 'arc' } as unknown as ArcCurve;
const FACE = { id: 'f' } as unknown as Face;

describe('line ends one band from a curved end', () => {
    const tol = 1e-6;
    // A band from the arc's end, and a rounding past it.
    const curvedEnd = new Vector3(tol, 0, 0);
    const inside = new Vector3(0, 0, 0);
    const outside = new Vector3(-tol * 1e-9, 0, 0);
    const far = new Vector3(-1, 0, 0);

    for (const [name, first, second] of [['outside first', outside, inside], ['inside first', inside, outside]] as const) {
        it(`moves both copies of a line, or neither (${name})`, () => {
            const forward: ImprintCurve = { curve: LINE_CURVE, start: far.clone(), end: first.clone() };
            const reversed: ImprintCurve = { curve: LINE_CURVE, start: second.clone(), end: far.clone() };
            const arc: ImprintCurve = { curve: ARC, start: curvedEnd.clone(), end: new Vector3(tol, 1, 0) };
            weldEndsInTubes(new HalfEdgeMesh(), new HalfEdgeMesh(), [new Map([[FACE, [forward, reversed, arc]]])], tol);
            expect(forward.end.distanceTo(reversed.start)).toBeLessThanOrEqual(tol * 1e-9);
        });
    }

    it('still moves a lone line end within the band', () => {
        const line: ImprintCurve = { curve: LINE_CURVE, start: far.clone(), end: inside.clone() };
        const arc: ImprintCurve = { curve: ARC, start: curvedEnd.clone(), end: new Vector3(tol, 1, 0) };
        const moved = weldEndsInTubes(new HalfEdgeMesh(), new HalfEdgeMesh(), [new Map([[FACE, [line, arc]]])], tol);
        expect([...moved]).toEqual([line]);
        expect(line.end.equals(curvedEnd)).toBe(true);
    });
});
