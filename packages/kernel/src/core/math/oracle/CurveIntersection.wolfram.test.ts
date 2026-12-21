/**
 * ADR-107's conic × conic closed forms (ellipse × ellipse, ellipse × arc,
 * coplanar and not) against Wolfram Language: every crossing is a real
 * root, at 80 digits, of the quartic in `tan(θ_A/2)` that puts A's point
 * on B's implicit form (`scripts/wolfram-oracle/conics.wl`), kept when it
 * lies in both sweeps. The fixture is `conics.wolfram.json`.
 *
 * The solver's own tests check that what it returns lies on both curves;
 * these check it returns every crossing there is, where it is, and flags
 * a contact `tangent` exactly when the curves' true crossing angle is
 * below `CROSSING_TANGENT_SIN`. The tolerance is passed, `1e-9` of the
 * pair's extent (the solver's `WELD_REL` floor), so a crossing pair
 * further apart than that is two crossings. Curves that come within it
 * without crossing (`nearMisses`, found by hand: the lifted circle's
 * lowest point over the ellipse's) are one tangent contact each.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../linear';
import { intersectCurves, loadCurveIntersectionSolver, TANGENT_SIN, type CurveRef } from '../CurveIntersection';
import type { ArcCurve, EllipseCurve } from '../../half-edge/EdgeCurve';
import { pointOnArc } from '../ArcMath';
import { pointOnEllipse } from '../EllipseMath';
import fixture from './conics.wolfram.json';

/** A conic as the fixture writes it: an ellipse by `axisU` / `axisV`, an arc by `normal`, `refAxis`, `radius`. */
interface Conic {
    kind: string;
    center: number[];
    axisU?: number[];
    axisV?: number[];
    normal?: number[];
    refAxis?: number[];
    radius?: number;
    start: number;
    sweep: number;
}
interface Pair {
    name: string;
    a: Conic;
    b: Conic;
    crossings: { point: number[]; tA: number; tB: number; gap: number; sine: number }[];
    nearMisses: { point: number[]; distance: number }[];
}
const pairs: Pair[] = fixture.pairs;
const v = (p: number[]) => new Vector3(p[0], p[1], p[2]);

function curveOf(c: Conic): EllipseCurve | ArcCurve {
    if (c.kind === 'arc') {
        return { type: 'arc', center: v(c.center), normal: v(c.normal!), refAxis: v(c.refAxis!), radius: c.radius!, startAngle: c.start, sweepAngle: c.sweep };
    }
    return { type: 'ellipse', center: v(c.center), axisU: v(c.axisU!), axisV: v(c.axisV!), startAngle: c.start, sweepAngle: c.sweep };
}

const at = (c: EllipseCurve | ArcCurve, t: number) => (c.type === 'arc' ? pointOnArc(c, t) : pointOnEllipse(c, t));
const ref = (c: EllipseCurve | ArcCurve): CurveRef => ({ curve: c, start: at(c, 0), end: at(c, 1) });

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

describe.each(pairs)('conic × conic against Wolfram: $name', (pair) => {
    const A = curveOf(pair.a), B = curveOf(pair.b);
    const L = Math.max(v(pair.a.center).length(), v(pair.b.center).length()) + 4 * Math.max(
        ...[pair.a, pair.b].map((c) => (c.kind === 'arc' ? c.radius! : Math.max(v(c.axisU!).length(), v(c.axisV!).length()))),
    );

    const tol = 1e-9 * L;
    it('every crossing, in order along A, where Wolfram puts it', () => {
        const r = intersectCurves(ref(A), ref(B), { tol });
        if (r.kind !== 'ok') throw new Error(`${r.reason}: ${r.message}`);
        expect(r.method).toBe('closed-form');
        expect(r.overlaps).toEqual([]);
        const touches = r.crossings.filter((k) => pair.nearMisses.some((m) => k.point.distanceTo(v(m.point)) <= tol));
        expect(touches).toHaveLength(pair.nearMisses.length);
        for (const k of touches) expect(k.tangent).toBe(true);
        const crossings = r.crossings.filter((k) => !touches.includes(k));
        expect(crossings.map((k) => k.tA)).toEqual(pair.crossings.map((k) => expect.closeTo(k.tA, 9)));
        crossings.forEach((k, i) => {
            const w = pair.crossings[i];
            // A crossing at angle θ moves by (rounding of the inputs) / sin θ.
            const band = (64 * Number.EPSILON * L) / w.sine;
            expect(k.point.distanceTo(v(w.point))).toBeLessThanOrEqual(band);
            expect(Math.abs(k.tB - w.tB)).toBeLessThan(1e-9);
            expect(k.tangent).toBe(w.sine < TANGENT_SIN);
        });
    });

    it('the same crossings with A and B swapped', () => {
        const r = intersectCurves(ref(B), ref(A), { tol });
        if (r.kind !== 'ok') throw new Error(`${r.reason}: ${r.message}`);
        const got = r.crossings
            .filter((k) => !pair.nearMisses.some((m) => k.point.distanceTo(v(m.point)) <= tol))
            .map((k) => k.tB)
            .sort((p, q) => p - q);
        expect(got).toEqual(pair.crossings.map((k) => expect.closeTo(k.tA, 9)));
    });
});

/**
 * The same pair at the default tolerance (1e-4), lifted 2^-16: the two
 * crossings near the top are ~1.3e-2 apart, the curves part by only the
 * lift (1.5e-5) between them, and that hump is not a third contact. The
 * lowest points are 1.5e-5 apart without crossing: one touch there.
 */
it('a near-tangent crossing pair at the default tolerance: two crossings and the touch below, no touch between', () => {
    const lift = 2 ** -16;
    const A = curveOf({ kind: 'ellipse', center: [0, 0, 0], axisU: [2, 0, 0], axisV: [0, 1, 0], start: 0, sweep: 2 * Math.PI });
    const B = curveOf({ kind: 'arc', center: [0, lift, 0], normal: [0, 0, 1], refAxis: [1, 0, 0], radius: 1, start: 0, sweep: 2 * Math.PI });
    // x²/4 + y² = 1 and x² + (y − lift)² = 1: 3y² + 2·lift·y − lift² − 3 = 0.
    const y = (-lift + Math.sqrt(4 * lift * lift + 9)) / 3;
    const x = 2 * Math.sqrt(1 - y * y);
    for (const [P, Q] of [[A, B], [B, A]]) {
        const r = intersectCurves(ref(P), ref(Q));
        if (r.kind !== 'ok') throw new Error(`${r.reason}: ${r.message}`);
        const points = r.crossings.map((k) => [k.point.x, k.point.y, k.tangent]);
        expect(points).toHaveLength(3);
        expect(points).toEqual(expect.arrayContaining([
            [expect.closeTo(x, 9), expect.closeTo(y, 9), false],
            [expect.closeTo(-x, 9), expect.closeTo(y, 9), false],
            [expect.closeTo(0, 4), expect.closeTo(-1, 4), true],
        ]));
    }
});
