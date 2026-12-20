/**
 * A point of a `surface-intersection` edge between two chart nodes is
 * solved, never read off the span's chord (`SurfaceIntersectionEdge.pointsAt`
 * falls back to the chord on a miss). Each fixture is a chart a Boolean,
 * an imprint or an Offset built on main, where the solve missed:
 *
 * - `hyperbola`: a frustum cut along its axis (`TrimmedRailRefit.planeCuts`,
 *   rotated off-origin, the second Boolean). The span after the apex holds
 *   the plane's ruling parameter, which turns at the apex: the held line
 *   meets the curve on both sides of it, so the span's reach had no sign
 *   change and Newton strayed (35 of 1000 points missed, 0.07 off).
 * - `ze8`: two cylinders touching tangentially away from both seams (the
 *   ZE8 layout). The span leaving the touching point missed at exactly
 *   `lambda = 1/32`, 6.8e-4 off the band, so the imprint refused.
 * - `corner`: a self-touching exact Boolean whose span ends on a corner
 *   of both patches: a hair from that end the root lies a hair outside
 *   `[0, 1]`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import {
    type RuledIntersectionBranch,
    prepareRuledPair,
} from './RuledRuledIntersection';
import { evaluateRuledIntersectionSpan } from './RuledIntersectionSpan';
import { type RailPairValue, projectToRailPair, railPairPoint } from './RailPairSurface';
import fixtures from './RuledIntersectionSpans.fixture.json' with { type: 'json' };

type Raw = { s1: unknown; s2: unknown; nodes: number[][]; hold: string[] };
const revive = (o: unknown): unknown => {
    if (Array.isArray(o)) return o.map(revive);
    if (o && typeof o === 'object') {
        const r = o as Record<string, unknown>;
        if (Object.keys(r).length === 3 && 'x' in r && 'y' in r && 'z' in r) return new Vector3(r.x as number, r.y as number, r.z as number);
        return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, revive(v)]));
    }
    return o;
};
function load(raw: Raw, hold: string[] = raw.hold) {
    const s1 = revive(raw.s1) as RailPairValue, s2 = revive(raw.s2) as RailPairValue;
    const pair = prepareRuledPair(s1, s2);
    const branch: RuledIntersectionBranch = {
        kind: 'curve',
        nodes: raw.nodes.map(([u, v, s, t]) => ({ u, v, s, t, point: railPairPoint(s1, u, v) })),
        hold: hold as RuledIntersectionBranch['hold'],
        closed: false,
        ends: null,
    };
    return { s1, s2, pair, branch };
}

/** Every span solved at `n` even steps and at the dyadic `2^-j` from each end; each point on both surfaces. */
function expectEverywhereSolved(raw: Raw, n = 400): void {
    const { s1, s2, pair, branch } = load(raw);
    const tol = 1e-9 * pair.scale;
    const lambdas = [...Array.from({ length: n - 1 }, (_, i) => (i + 1) / n)];
    for (let j = 2; j <= 40; j++) lambdas.push(2 ** -j, 1 - 2 ** -j);
    for (let k = 0; k < branch.hold.length; k++) {
        if (branch.hold[k] === 'seam' || branch.hold[k] === 'ruling') continue;
        for (const lam of lambdas) {
            const node = evaluateRuledIntersectionSpan(pair, branch, k, lam);
            expect(node, `span ${k} at ${lam}`).not.toBeNull();
            expect(projectToRailPair(s1, node!.point).dist).toBeLessThan(tol);
            expect(projectToRailPair(s2, node!.point).dist).toBeLessThan(tol);
            for (const x of [node!.u, node!.v, node!.s, node!.t]) {
                expect(x).toBeGreaterThanOrEqual(0);
                expect(x).toBeLessThanOrEqual(1);
            }
        }
    }
}

describe('a point between two chart nodes is solved, not read off the chord', () => {
    it('a hyperbola, the span after its apex held in the parameter that turns there', () => {
        expectEverywhereSolved(fixtures.hyperbola);
    });

    it('stays on its own span: no root past the apex on the other side', () => {
        const { pair, branch } = load(fixtures.hyperbola);
        const a = branch.nodes[2], b = branch.nodes[3];
        for (let i = 1; i < 100; i++) {
            const n = evaluateRuledIntersectionSpan(pair, branch, 2, i / 100)!;
            expect(n.u).toBeGreaterThanOrEqual(Math.min(a.u, b.u) - 1e-12);
            expect(n.u).toBeLessThanOrEqual(Math.max(a.u, b.u) + 1e-12);
        }
    });

    it('ZE8: two cylinders touching away from both seams, the span leaving the touching point', () => {
        expectEverywhereSolved(fixtures.ze8);
        const { pair, branch } = load(fixtures.ze8);
        expect(evaluateRuledIntersectionSpan(pair, branch, 7, 1 / 32)).not.toBeNull();
    });

    it('a span ending on a corner of both patches solves a hair from that end', () => {
        const { pair, branch } = load(fixtures.corner);
        const { k, lambda } = fixtures.corner;
        expect(evaluateRuledIntersectionSpan(pair, branch, k, lambda)).not.toBeNull();
        expectEverywhereSolved(fixtures.corner, 100);
    });
});

