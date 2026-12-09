/**
 * `RailPairEvalInto` gives `railPairPoint` / `railPairPartials` to the bit
 * on every closed-form rail kind, and only claims those kinds.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { railPairPartials, railPairPoint, type RailCurveValue, type RailPairValue } from './RailPairEval';
import { isClosedFormRailPair, railPairPartialsInto, railPairPointInto } from './RailPairEvalInto';
import { railPairSurface } from './CurveSurfaceSolve';

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const axis = V(0.3, -0.5, 0.81).normalize();
const ref = V(1, 0.2, 0).cross(axis).normalize();
const arc = (c: Vector3, r: number, start = 0.3, sweep = 2 * Math.PI): RailCurveValue =>
    ({ type: 'arc', center: c, normal: axis.clone(), radius: r, startAngle: start, sweepAngle: sweep, refAxis: ref.clone() });
const ellipse: RailCurveValue = {
    type: 'ellipse', center: V(40, -25, 12), axisU: ref.clone().multiplyScalar(7.3),
    axisV: axis.clone().cross(ref).multiplyScalar(5.1).addScaledVector(axis, 2.2), startAngle: -0.4, sweepAngle: -2 * Math.PI,
};
const seg = (a: Vector3, b: Vector3): RailCurveValue => ({ type: 'segment', a, b });

const PAIRS: Array<[string, RailPairValue]> = [
    ['cylinder', { railA: arc(V(40, -25, 12), 5.1), railB: arc(V(40, -25, 12).addScaledVector(axis, 9), 5.1) }],
    ['cone, part turn', { railA: arc(V(-3, 7, 1), 50, 1.1, -2.3), railB: arc(V(-3, 7, 1).addScaledVector(axis, 80), 21, 1.1, -2.3) }],
    ['slanted cut', { railA: arc(V(40, -25, 12), 5.1, -0.4, -2 * Math.PI), railB: ellipse }],
    ['twisted quad', { railA: seg(V(0, 0, 0), V(3, 1, 0)), railB: seg(V(0.5, 2, 2), V(2, 2.5, -1)) }],
];

describe('closed-form rail pairs read into the caller\'s vectors', () => {
    it.each(PAIRS)('%s: the same numbers as the allocating reads', (_, s) => {
        expect(isClosedFormRailPair(s)).toBe(true);
        const p = new Vector3(), su = new Vector3(), sv = new Vector3();
        for (const u of [0, 1e-9, 0.13, 0.5, 0.77, 1]) {
            for (const v of [0, 0.31, 1]) {
                expect(railPairPointInto(s, u, v, p).toArray()).toEqual(railPairPoint(s, u, v).toArray());
                railPairPartialsInto(s, u, v, su, sv);
                const d = railPairPartials(s, u, v);
                expect([su.toArray(), sv.toArray()]).toEqual([d.su.toArray(), d.sv.toArray()]);
            }
        }
        const surf = railPairSurface(s, false);
        expect(surf.pointInto && surf.partialsInto).toBeTruthy();
    });

    it('claims no Bézier rail', () => {
        const bez: RailCurveValue = { type: 'bezier-cubic', controls: [V(0, 0, 0), V(1, 1, 0), V(2, 1, 0), V(3, 0, 0)] };
        const s: RailPairValue = { railA: bez, railB: seg(V(0, 0, 1), V(3, 0, 1)) };
        expect(isClosedFormRailPair(s)).toBe(false);
        expect(railPairSurface(s, false).pointInto).toBeUndefined();
    });
});
