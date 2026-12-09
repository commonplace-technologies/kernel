/**
 * ADR-083 Phase 2, Wave 2 — `intersectLineArc` / `intersectArcArc` split
 * their default `tolerance` by dimension: the parameter / normal tests keep
 * the dimensionless `1e-8`, the length tests take it times the radius (the
 * discriminant times r⁴, the tangency test times r²), so every gate is the
 * old absolute one at unit radius.
 *
 * Before: a line or an arc 1e-9 off a 2 mm circle's plane (5e-7 of its
 * radius) was on it, and one 5e-7 off a 100 m circle's plane was not.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { intersectArcArc, intersectLineArc } from './ArcMath';

/** A full circle of radius `s` in the plane z = `z`, centered at (`cx`, 0, `z`), all off the origin. */
function circle(s: number, cx: number, z = 0): ArcCurve {
    const o = new Vector3(3 * s, -2 * s, 5 * s);
    return {
        type: 'arc',
        center: new Vector3(cx, 0, z).add(o),
        normal: new Vector3(0, 0, 1),
        refAxis: new Vector3(1, 0, 0),
        radius: s,
        startAngle: 0,
        sweepAngle: 2 * Math.PI * 0.999,
    };
}

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('arc intersections at %s scale behave as at unit scale', (_label, s) => {
    const line = (lift: number) => {
        const c = circle(s, 0).center;
        return [
            new Vector3(-3 * s, 0.5 * s, lift * s).add(c),
            new Vector3(3 * s, 0.5 * s, lift * s).add(c),
        ] as const;
    };

    it('a line 5e-9 of the radius off the plane meets the circle twice', () => {
        const [a, b] = line(5e-9);
        expect(intersectLineArc(a, b, circle(s, 0))).toHaveLength(2);
    });

    it('a line 5e-7 of the radius off the plane misses it', () => {
        const [a, b] = line(5e-7);
        expect(intersectLineArc(a, b, circle(s, 0))).toEqual([]);
    });

    it('an arc 5e-9 of the radius off the plane is coplanar and crosses twice', () => {
        expect(intersectArcArc(circle(s, 0), circle(s, 1.2 * s, 5e-9 * s))).toHaveLength(2);
    });

    it('an arc 5e-7 of the radius off the plane is parallel and does not cross', () => {
        expect(intersectArcArc(circle(s, 0), circle(s, 1.2 * s, 5e-7 * s))).toEqual([]);
    });

    it('two circles a hair apart (1e-9 of the radius) touch once', () => {
        expect(intersectArcArc(circle(s, 0), circle(s, (2 + 1e-9) * s))).toHaveLength(1);
    });
});
