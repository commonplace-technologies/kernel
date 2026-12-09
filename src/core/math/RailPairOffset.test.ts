/**
 * The normal offset of ANY developable rail pair is a rail
 * pair: the rows `v = 0` and `v = 1` of the pair lifted by `d` (ADR-108 K4
 * trim-rim rails, by value). Exact against `S + d·N`, composes, stays
 * developable; refused, typed, past the focal distance, on a twisted
 * pair, and at an apex.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { ArcCurve, BezierCurve } from '../half-edge/EdgeCurve';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import {
    offsetRailPair, offsetRailPairOrRefusal, railPairNormal, railPairPoint, railPairScale, type RailPairValue,
} from './RailPairSurface';
import { developTorsal } from './TorsalDevelopment';
import { railPoint } from './RailPairEval';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const cubic = (p: Vector3[]): BezierCurve => ({ type: 'bezier-cubic', controls: p as BezierCurve['controls'] });

/** A cylinder over a cubic Bézier: rail B is rail A raised by 1. */
function bezierCylinder(): RailPairValue {
    const a = [v(-2, 0, 0), v(-1, 1, 0), v(1, 1, 0), v(2, 0, 0)];
    return { railA: cubic(a), railB: cubic(a.map((p) => p.clone().add(v(0, 0, 1)))) };
}

/** A cone over a cubic Bézier towards an apex: rail B is rail A scaled 0.6 about it. */
function bezierCone(): RailPairValue {
    const apex = v(1.5, 0, 5);
    const a = [v(0, 0, 0), v(1, 2, 0), v(2, 2, 0), v(3, 0, 0)];
    return { railA: cubic(a), railB: cubic(a.map((p) => p.clone().lerp(apex, 0.4))) };
}

function arc(center: Vector3, radius: number, sweep = Math.PI): ArcCurve {
    return { type: 'arc', center, normal: v(0, 0, 1), refAxis: v(1, 0, 0), radius, startAngle: 0, sweepAngle: sweep };
}

/** An oblique cone: two parallel circles, the top one smaller and shifted. */
function obliqueCone(): RailPairValue {
    return { railA: arc(v(0, 0, 0), 5), railB: arc(v(1.5, 0.5, 8), 3) };
}

/** A right cylinder of radius 1. */
function rightCylinder(): RailPairValue {
    return { railA: arc(v(0, 0, 0), 1), railB: arc(v(0, 0, 2), 1) };
}

/** A hypar: two skew segments. */
function hypar(): RailPairValue {
    return { railA: { type: 'segment', a: v(0, 0, 0), b: v(4, 0, 0) }, railB: { type: 'segment', a: v(0, 4, 0), b: v(4, 4, 2) } };
}

/** Largest distance of `out` from `S + d·N` over a grid, relative to the pair's scale. */
function offsetError(rails: RailPairValue, out: RailPairValue, d: number): number {
    let worst = 0;
    for (let i = 0; i <= 20; i++) {
        for (let j = 0; j <= 4; j++) {
            const u = i / 20, w = j / 4;
            const want = railPairPoint(rails, u, w).addScaledVector(railPairNormal(rails, u, w), d);
            worst = Math.max(worst, railPairPoint(out, u, w).distanceTo(want));
        }
    }
    return worst / railPairScale(rails);
}

const tol = 1e-9;

describe('offsetRailPair — the rows route', () => {
    const cases: [string, () => RailPairValue][] = [
        ['Bézier cylinder', bezierCylinder],
        ['Bézier cone', bezierCone],
        ['oblique cone', obliqueCone],
    ];

    it.each(cases)('%s: the offset is exact against S + d·N, as two trim-rim rows', (_name, build) => {
        const rails = build();
        for (const d of [0.3, -0.2]) {
            const out = offsetRailPair(rails, d, tol);
            expect(out).not.toBeNull();
            expect(out!.railA.type).toBe('trim-rim');
            expect(out!.railB.type).toBe('trim-rim');
            expect(offsetError(rails, out!, d)).toBeLessThan(1e-12);
        }
    });

    it.each(cases)('%s: offsets compose — d₁ then d₂ is d₁ + d₂', (_name, build) => {
        const rails = build();
        const once = offsetRailPair(rails, 0.2, tol)!;
        const twice = offsetRailPair(once, 0.15, tol);
        expect(twice).not.toBeNull();
        // Flattened onto the base pair, not nested.
        expect(twice!.railA.type === 'trim-rim' && twice!.railA.host.railA.type).not.toBe('trim-rim');
        const direct = offsetRailPair(rails, 0.35, tol)!;
        let worst = 0;
        for (let i = 0; i <= 20; i++) {
            for (const w of [0, 0.5, 1]) worst = Math.max(worst, railPairPoint(twice!, i / 20, w).distanceTo(railPairPoint(direct, i / 20, w)));
        }
        expect(worst / railPairScale(rails)).toBeLessThan(1e-12);
    });

    it.each(cases)('%s: the offset is developable — it has a torsal development', (_name, build) => {
        const out = offsetRailPair(build(), 0.3, tol)!;
        const dev = developTorsal({ a: (u) => railPoint(out.railA, u), b: (u) => railPoint(out.railB, u) });
        expect(dev.ok).toBe(true);
    });

    it('a right cylinder keeps its closed form: arcs of radius r ± d', () => {
        const out = offsetRailPair(rightCylinder(), 0.25, tol)!;
        expect(out.railA.type).toBe('arc');
        const r = (out.railA as ArcCurve).radius;
        expect([1.25, 0.75].some((x) => Math.abs(r - x) < 1e-12)).toBe(true);
    });

    it('refuses past the focal distance: a cylinder offset through its axis', () => {
        const rails = rightCylinder();
        // Which way is in: the normal at u = 0 against the radial direction.
        const radial = railPoint(rails.railA, 0).sub(v(0, 0, 0)).normalize();
        const inward = railPairNormal(rails, 0, 0).dot(radial) > 0 ? -1 : 1;
        expect(offsetRailPairOrRefusal(rails, inward * 1.5, tol)).toBe('past-focal');
        expect(offsetRailPairOrRefusal(rails, inward * 0.5, tol)).not.toBe('past-focal');
    });

    it('refuses past the focal distance on a Bézier cylinder (the rail\'s tightest bend)', () => {
        const rails = bezierCylinder();
        const results = [5, -5].map((d) => offsetRailPairOrRefusal(rails, d, tol));
        expect(results).toContain('past-focal');
    });

    it('refuses a hypar: its normal turns along a ruling', () => {
        expect(offsetRailPairOrRefusal(hypar(), 0.1, tol)).toBe('not-developable');
    });

    it('refuses a cone that reaches its apex', () => {
        const apex: RailPairValue = { railA: arc(v(0, 0, 0), 1), railB: { type: 'segment', a: v(0, 0, 2), b: v(0, 0, 2) } };
        // A tilted apex, so the closed form (arcs about one axis) does not answer first.
        const oblique: RailPairValue = { railA: bezierCone().railA, railB: { type: 'segment', a: v(1.5, 0, 5), b: v(1.5, 0, 5) } };
        expect(offsetRailPairOrRefusal(oblique, 0.1, tol)).toBe('edge-of-regression');
        expect(offsetRailPairOrRefusal(apex, 0.1, tol)).toBe('edge-of-regression');
    });

    it('through its apex when asked (a Brush chain\'s cone): the apex lifted along each ruling\'s normal, the inner side refused', () => {
        const oblique: RailPairValue = { railA: bezierCone().railA, railB: { type: 'segment', a: v(1.5, 0, 5), b: v(1.5, 0, 5) } };
        const results = [0.1, -0.1].map((d) => ({ d, r: offsetRailPairOrRefusal(oblique, d, tol, { throughApex: true }) }));
        expect(results.map((x) => typeof x.r === 'string' ? x.r : 'rows').sort()).toEqual(['past-focal', 'rows']);
        const { d, r } = results.find((x) => typeof x.r !== 'string')!;
        const out = r as RailPairValue;
        for (const u of [0, 0.3, 0.7, 1]) {
            for (const w of [0, 0.5, 1]) {
                // Along a ruling the normal is the ruling's, at the apex too.
                const want = railPairPoint(oblique, u, w).addScaledVector(railPairNormal(oblique, u, Math.min(w, 0.5)), d);
                expect(railPairPoint(out, u, w).distanceTo(want)).toBeLessThan(tol);
            }
        }
        // The apex is a curve on the copy.
        expect(railPairPoint(out, 0, 1).distanceTo(railPairPoint(out, 1, 1))).toBeGreaterThan(0.01);
    });
});
