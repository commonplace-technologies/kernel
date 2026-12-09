import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { ImprintCurve } from './Imprint';
import { curvesInCutOrder } from './ImprintOrder';

const Z = new Vector3(0, 0, 1), X = new Vector3(1, 0, 0);
const TOL = 1e-9;

/** An arc of the unit circle about (0, 0, z) in the plane z, from angle `a0` over `sweep`. */
function arc(z: number, a0: number, sweep: number): ImprintCurve {
    const at = (t: number) => new Vector3(Math.cos(t), Math.sin(t), z);
    return {
        curve: { type: 'arc', center: new Vector3(0, 0, z), normal: Z, radius: 1, startAngle: a0, sweepAngle: sweep, refAxis: X },
        start: at(a0), end: at(a0 + sweep),
    };
}

describe('curvesInCutOrder', () => {
    it('keeps the given order where nothing waits', () => {
        const list = [arc(0, 0, 1), arc(1, 0, 1), arc(2, 0, 1)];
        expect(curvesInCutOrder(list, TOL)).toEqual(list);
    });

    it('cuts a curve waiting on a cycle after the whole cycle (ABC 00068567)', () => {
        // A ring of a band as a whole circle and a piece across the face:
        // each ends inside the other. A line along the band ends on the ring.
        const circle = arc(0, 0, 2 * Math.PI), piece = arc(0, -0.5, 1);
        const p = new Vector3(1, 0, 0);
        const line: ImprintCurve = { curve: { type: 'line' }, start: p.clone(), end: new Vector3(1, 0, 1) } as ImprintCurve;
        expect(curvesInCutOrder([line, circle, piece], TOL)).toEqual([circle, piece, line]);
        expect(curvesInCutOrder([line, piece, circle], TOL)).toEqual([piece, circle, line]);
    });

    it('puts a curve waiting on two cycles after both', () => {
        const c0 = arc(0, 0, 2 * Math.PI), p0 = arc(0, -0.5, 1), c1 = arc(1, 0, 2 * Math.PI), p1 = arc(1, -0.5, 1);
        const line: ImprintCurve = { curve: { type: 'line' }, start: new Vector3(1, 0, 0), end: new Vector3(1, 0, 1) } as ImprintCurve;
        expect(curvesInCutOrder([line, c0, p0, c1, p1], TOL)).toEqual([c0, p0, c1, p1, line]);
    });
});
