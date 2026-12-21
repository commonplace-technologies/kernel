/**
 * Charts of the shared curve of two ruled surfaces built from nodes
 * re-solved after a move (Offset's tracked charts, ADR-106 Phase 5), as
 * opposed to charts the trace builds: each span is checked end to end
 * before it is taken, a span that folds back past its ends is split, and
 * a node is followed on from the one before it.
 */
import { railPairPoint } from './RailPairSurface';
import { TOLERANCES } from './KernelTolerances';
import { FLOAT64_EPSILON } from './tolerances/basis';
import {
    type RuledIntersectionBranch,
    type RuledIntersectionHold,
    type RuledIntersectionNode,
    type RuledPair,
    solveRuledIntersectionHeld,
} from './RuledRuledIntersection';
import { evaluateRuledIntersectionSpan } from './RuledIntersectionSpan';

/** `(u, v)` agreement on `[0, 1]²`. */
const PARAM_EPS = TOLERANCES.railSurfaceParam;
/** {@link followRuledIntersectionNode} seeks a node's free parameter within this many base steps of its guess, */
const FOLLOW_REACH_STEPS = 4;
/** and never within less than this. */
const FOLLOW_REACH_MIN = 1 / 64;
/** Steps a chart span is solved at, evenly, to be taken ({@link spanSamples}). */
const SPAN_CHECK_STEPS = 16;
/**
 * The most a point solved halfway between two neighboring checked points
 * may lie from either, as a share of their distance: a smooth curve puts
 * it near one half (an arc of up to about 190 degrees between them stays
 * inside this); a span whose held line leaves the curve and lands on
 * another stretch of it puts it next to one of them.
 */
const SPAN_MIDPOINT_SHARE = 0.75;

/**
 * A span whose free parameter runs past the far end of its range and
 * back (the curve folds back across the span's own ruling direction) is
 * split at its farthest point when it overshoots by more than this share
 * of the free parameter's move along the span.
 */
const FOLD_SHARE = 1 / 8;
/** Points {@link ruledIntersectionChart} adds to one chart at most. */
const FOLD_SPLITS_MAX = 16;

/**
 * The points of span `k` of `branch`, on its hold, at
 * {@link SPAN_CHECK_STEPS} even steps strictly inside it, when the span
 * follows the curve from end to end; else `null`. It must solve at each
 * step and halfway between each two, and each halfway point must lie
 * between its two neighbors ({@link SPAN_MIDPOINT_SHARE}). A span drawn
 * across a gap in the curve fails one or the other: the held line misses
 * the curve over the gap, or, held the other way, it follows one side of
 * the gap to its end and the solve jumps to the far node only at the
 * last step.
 */
function spanSamples(pair: RuledPair, branch: RuledIntersectionBranch, k: number): RuledIntersectionNode[] | null {
    const n = SPAN_CHECK_STEPS;
    const inner: RuledIntersectionNode[] = [];
    for (let i = 1; i < n; i++) {
        const p = evaluateRuledIntersectionSpan(pair, branch, k, i / n);
        if (!p) return null;
        inner.push(p);
    }
    const at = [branch.nodes[k].point, ...inner.map((p) => p.point), branch.nodes[k + 1].point];
    const slack = 64 * FLOAT64_EPSILON * pair.scale;
    for (let i = 0; i < n; i++) {
        const mid = evaluateRuledIntersectionSpan(pair, branch, k, (i + 0.5) / n);
        if (!mid) return null;
        const most = SPAN_MIDPOINT_SHARE * at[i].distanceTo(at[i + 1]) + slack;
        if (mid.point.distanceTo(at[i]) > most || mid.point.distanceTo(at[i + 1]) > most) return null;
    }
    return inner;
}

/**
 * The sample of a span (on hold `hold`, from `a` to `b`) where its free
 * parameter runs farthest past the range between its ends, when that is
 * more than {@link FOLD_SHARE} of the range; else `null`. Between nodes
 * that far apart, the held line meets the curve again near the fold, so
 * a point of the span can be solved on the wrong side of it or missed.
 */
function foldOf(
    a: RuledIntersectionNode, b: RuledIntersectionNode, hold: 'u' | 's', samples: readonly RuledIntersectionNode[],
): RuledIntersectionNode | null {
    const free = hold === 'u' ? 's' : 'u';
    const lo = Math.min(a[free], b[free]), hi = Math.max(a[free], b[free]);
    let far: RuledIntersectionNode | null = null;
    let most = FOLD_SHARE * (hi - lo) + PARAM_EPS;
    for (const p of samples) {
        const past = Math.max(p[free] - hi, lo - p[free]);
        if (past > most) { most = past; far = p; }
    }
    return far;
}

/**
 * A chart through `nodes` (all on the shared curve), and how to follow
 * each span: the ruling parameter that moves more is held, or, if the
 * span does not follow the curve from end to end that way
 * ({@link spanSamples}), the other. A span that folds back past the
 * range between its ends ({@link foldOf}) is split at its farthest
 * point, which is added as a node (at most {@link FOLD_SPLITS_MAX}).
 * `fixed[k]`, when given, is kept as span `k`'s hold (a `seam` join).
 * `null` when a span follows the curve neither way (the chart crosses a
 * gap in the curve).
 * @internal
 */
export function ruledIntersectionChart(
    pair: RuledPair,
    nodes: ReadonlyArray<{ u: number; v: number; s: number; t: number }>,
    fixed?: ReadonlyArray<RuledIntersectionHold | null>,
): { nodes: RuledIntersectionNode[]; hold: RuledIntersectionHold[] } | null {
    const branch: RuledIntersectionBranch = {
        kind: 'curve',
        nodes: nodes.map((n) => ({ u: n.u, v: n.v, s: n.s, t: n.t, point: railPairPoint(pair.s1, n.u, n.v) })),
        hold: [],
        closed: false,
        ends: null,
    };
    const given: Array<RuledIntersectionHold | null> = nodes.slice(1).map((_, k) => fixed?.[k] ?? null);
    let added = 0;
    for (let k = 0; k + 1 < branch.nodes.length; k++) {
        const fix = given[k];
        if (fix) { branch.hold[k] = fix; continue; }
        const a = branch.nodes[k], b = branch.nodes[k + 1];
        const first: 'u' | 's' = Math.abs(b.u - a.u) >= Math.abs(b.s - a.s) ? 'u' : 's';
        let chosen: 'u' | 's' | null = null;
        let samples: RuledIntersectionNode[] | null = null;
        for (const hold of [first, first === 'u' ? 's' : 'u'] as const) {
            branch.hold[k] = hold;
            samples = spanSamples(pair, branch, k);
            if (samples) { chosen = hold; break; }
        }
        if (!chosen || !samples) return null;
        branch.hold[k] = chosen;
        const turn = added < FOLD_SPLITS_MAX ? foldOf(a, b, chosen, samples) : null;
        if (turn) {
            // Span `k` becomes `a → turn` (followed again) and `turn → b`.
            branch.nodes.splice(k + 1, 0, turn);
            given.splice(k + 1, 0, null);
            branch.hold.length = k;
            added++;
            k--;
        }
    }
    return { nodes: branch.nodes, hold: branch.hold };
}

/**
 * The node on base node `bn`'s own ruling, solved from the node before it
 * (`prev`, the moved image of base node `pb`): its free parameter is
 * guessed where `prev`'s is, moved as much as the base chart moves it
 * between the two, and sought within a few such moves. From the base's own
 * value instead, the solve can land on another stretch of the curve
 * where the moved curve folds back close to itself (the two meetings of
 * a held line near the fold are a hair apart), or, missing there, fall
 * back to the other ruling and a point far back along the curve.
 * `null` when it does not solve there (within `maxReach` at most).
 * @internal
 */
export function followRuledIntersectionNode(
    pair: RuledPair, prev: RuledIntersectionNode, pb: { u: number; s: number }, bn: { u: number; s: number; by: 'u' | 's' },
    maxReach: number,
): RuledIntersectionNode | null {
    const free = bn.by === 'u' ? 's' : 'u';
    const step = bn[free] - pb[free];
    const reach = Math.min(maxReach, Math.max(FOLLOW_REACH_STEPS * Math.abs(step), FOLLOW_REACH_MIN));
    return solveRuledIntersectionHeld(pair, bn.by, bn[bn.by], prev[free] + step, reach);
}
