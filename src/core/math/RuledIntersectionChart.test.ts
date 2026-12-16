/**
 * `ruledIntersectionChart` takes a chart through nodes on the shared
 * curve of two ruled surfaces only when every span follows the curve
 * from end to end, and splits a span that folds back past its ends.
 * Both fixtures are charts Offset re-solved on main for a big wall
 * pushed in on a tunnel ('building scale, rotated, off-origin',
 * `TrimmedRailOffset.track.test.ts`), while looking for its drag limit:
 *
 * - `gap`: near the limit the curve pinches apart (the tunnel leaves the
 *   wall), and the chart has a span from one side of the gap to the
 *   other. It was taken on a check at its middle; the held line misses
 *   the curve over the gap, and `pointsAt` read that stretch as the chord.
 * - `fold`: the moved curve folds back close to itself. One span's free
 *   parameter runs past its far end and back, and points near the fold
 *   were not solved on its hold (the held line meets the curve twice,
 *   a hair apart).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import {
    type RuledIntersectionBranch,
    type RuledIntersectionHold,
    prepareRuledPair,
} from './RuledRuledIntersection';
import { evaluateRuledIntersectionSpan } from './RuledIntersectionSpan';
import { ruledIntersectionChart } from './RuledIntersectionChart';
import { type RailPairValue, projectToRailPair, railPairPoint } from './RailPairSurface';
import fixtures from './RuledIntersectionChart.fixture.json' with { type: 'json' };

const revive = (o: unknown): unknown => {
    if (Array.isArray(o)) return o.map(revive);
    if (o && typeof o === 'object') {
        const r = o as Record<string, unknown>;
        if (Object.keys(r).length === 3 && 'x' in r && 'y' in r && 'z' in r) return new Vector3(r.x as number, r.y as number, r.z as number);
        return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, revive(v)]));
    }
    return o;
};
function load(raw: { s1: unknown; s2: unknown; nodes: number[][] }) {
    const s1 = revive(raw.s1) as RailPairValue, s2 = revive(raw.s2) as RailPairValue;
    const nodes = raw.nodes.map(([u, v, s, t]) => ({ u, v, s, t, point: railPairPoint(s1, u, v) }));
    return { s1, s2, pair: prepareRuledPair(s1, s2), nodes };
}
const branchOf = (nodes: RuledIntersectionBranch['nodes'], hold: RuledIntersectionHold[]): RuledIntersectionBranch =>
    ({ kind: 'curve', nodes, hold, closed: false, ends: null });
/** Even steps, and the dyadic `2^-j` from each end (where solves have missed before). */
const LAMBDAS = [
    ...Array.from({ length: 255 }, (_, i) => (i + 1) / 256),
    ...Array.from({ length: 29 }, (_, j) => [2 ** -(j + 2), 1 - 2 ** -(j + 2)]).flat(),
];

describe('a chart is taken only where each span follows the curve', () => {
    it('a span across a gap in the curve: refused, held either way', () => {
        const { pair, nodes } = load(fixtures.gap);
        const k = fixtures.gap.k;
        // The cause: held on `s`, the span misses the curve over the gap.
        const held = branchOf(nodes, nodes.slice(1).map(() => 's'));
        expect(evaluateRuledIntersectionSpan(pair, held, k, 0.5)).not.toBeNull();
        expect(LAMBDAS.some((l) => !evaluateRuledIntersectionSpan(pair, held, k, l))).toBe(true);
        expect(ruledIntersectionChart(pair, nodes)).toBeNull();
        // The spans either side of it, alone, are taken.
        expect(ruledIntersectionChart(pair, nodes.slice(0, k + 1))).not.toBeNull();
        expect(ruledIntersectionChart(pair, nodes.slice(k + 1))).not.toBeNull();
    });

    it('a span that folds back past its far end: split at the fold, then solved everywhere', () => {
        const { s1, s2, pair, nodes } = load(fixtures.fold);
        // The cause: on the holds a check at each middle chose, points are missed.
        const before = branchOf(nodes, fixtures.fold.hold as RuledIntersectionHold[]);
        const missed = before.hold.some((_, k) => LAMBDAS.some((l) => !evaluateRuledIntersectionSpan(pair, before, k, l)));
        expect(missed).toBe(true);

        const chart = ruledIntersectionChart(pair, nodes)!;
        expect(chart).not.toBeNull();
        expect(chart.nodes.length).toBeGreaterThan(nodes.length);
        const tol = 1e-9 * pair.scale;
        const after = branchOf(chart.nodes, chart.hold);
        for (let k = 0; k < chart.hold.length; k++) {
            for (const l of LAMBDAS) {
                const n = evaluateRuledIntersectionSpan(pair, after, k, l);
                expect(n, `span ${k} at ${l}`).not.toBeNull();
                expect(projectToRailPair(s1, n!.point).dist).toBeLessThan(tol);
                expect(projectToRailPair(s2, n!.point).dist).toBeLessThan(tol);
            }
        }
    });
});
