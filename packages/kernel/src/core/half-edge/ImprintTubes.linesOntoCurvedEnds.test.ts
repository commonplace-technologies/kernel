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
import { LINE_CURVE, type ArcCurve, type EdgeCurve } from './EdgeCurve';
import type { ImprintCurve } from './Imprint';
import { weldEndsInTubes } from './ImprintTubes';

/**
 * A stand-in for a curved curve: the weld reads only its kind and ends. Not
 * a conic, which a line's end may also cut back (`conicsBackToLines`).
 */
const CURVED = { type: 'bezier-cubic' } as unknown as EdgeCurve;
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
            const arc: ImprintCurve = { curve: CURVED, start: curvedEnd.clone(), end: new Vector3(tol, 1, 0) };
            weldEndsInTubes(new HalfEdgeMesh(), new HalfEdgeMesh(), [new Map([[FACE, [forward, reversed, arc]]])], tol);
            expect(forward.end.distanceTo(reversed.start)).toBeLessThanOrEqual(tol * 1e-9);
        });
    }

    it('still moves a lone line end within the band', () => {
        const line: ImprintCurve = { curve: LINE_CURVE, start: far.clone(), end: inside.clone() };
        const arc: ImprintCurve = { curve: CURVED, start: curvedEnd.clone(), end: new Vector3(tol, 1, 0) };
        const moved = weldEndsInTubes(new HalfEdgeMesh(), new HalfEdgeMesh(), [new Map([[FACE, [line, arc]]])], tol);
        expect([...moved]).toEqual([line]);
        expect(line.end.equals(curvedEnd)).toBe(true);
    });
});

describe('a conic clipped a band past a line end on it', () => {
    // A circle of radius 1 about the origin in the xy plane, its piece from
    // angle 0 to a band past `pi/2` (as the loose clip leaves it), and a line
    // ending at the circle's top 1e-7 off it: 1.00001 bands from the piece's
    // end in one frame, 0.99999 in another (fuzz hunt fb9ff3ce53).
    const tol = 1e-6;
    const over = Math.PI / 2 + tol;
    const circle = (): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
        radius: 1, startAngle: 0, sweepAngle: over,
    });
    for (const off of [0.999, 1.001]) {
        it(`cuts the piece back to the line's end, ${off} bands away`, () => {
            const arc: ImprintCurve = { curve: circle(), start: new Vector3(1, 0, 0), end: new Vector3(Math.cos(over), Math.sin(over), 0) };
            const lineEnd = new Vector3(Math.cos(over - off * tol), Math.sin(over - off * tol), 0).multiplyScalar(1 + 1e-7);
            const line: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0, 2, 0), end: lineEnd.clone() };
            const moved = weldEndsInTubes(new HalfEdgeMesh(), new HalfEdgeMesh(), [new Map([[FACE, [line, arc]]])], tol);
            expect(moved.has(arc)).toBe(true);
            expect(arc.end.distanceTo(lineEnd)).toBeLessThan(2e-7);
            expect(line.end.equals(arc.end)).toBe(true);
            expect((arc.curve as ArcCurve).sweepAngle).toBeCloseTo(over - off * tol, 9);
        });
    }
});
