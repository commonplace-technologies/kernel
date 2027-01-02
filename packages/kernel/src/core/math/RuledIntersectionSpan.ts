/**
 * A point of a branch of the curve two rail-pair surfaces share, between
 * two of its nodes (`RuledRuledIntersection.ts`): one ruling parameter is
 * held, the other solved from the nodes' own values. Deterministic, with
 * no state.
 * @internal
 */
import type { RuledIntersectionBranch, RuledIntersectionNode, RuledPair, HeldRoot, RawNode } from './RuledRuledIntersection';
import { agrees, finish, rawNodeOn, rawOnSpan, solveHeldBracketed, solveHeldWith } from './RuledRuledIntersection';
import { alongSharedRail, onSharedRail, spanAlongSharedRuling } from './RuledSharedRail';
import { TOLERANCES } from './KernelTolerances';
import { FLOAT64_EPSILON } from './tolerances/basis';
import * as libm from './fdlibm';

const PARAM_EPS = TOLERANCES.railSurfaceParam;
const ON_SURFACE_REL = TOLERANCES.railSurfaceIncidenceRel;
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** The narrowest window {@link nearestOnSpan} tries, as a fraction of the span's reach. */
const NEAREST_FIRST_WINDOW = 1 / 256;

/**
 * {@link rawOnSpan} by the root nearest the linear guess: a window round
 * the guess, doubled until `g` changes sign across it. Where a ruling of
 * one surface lies in the other (a twisted wall's end ruling on a box
 * face), `g` is zero along that whole ruling, so the span's free
 * parameter has a second root at its end: a bracket between the ends
 * holds both roots and sees no sign change, and Newton's method from the
 * guess can fall onto that ruling. The window finds the span's own root
 * before it reaches the other. Each window's root is offered to `keep`.
 */
function nearestOnSpan(
    pair: RuledPair,
    a: { u: number; s: number },
    b: { u: number; s: number },
    hold: 'u' | 's',
    lambda: number,
    keep: (n: RawNode) => boolean,
): RawNode | null {
    const other = hold === 'u' ? 's' : 'u';
    const held = a[hold] + lambda * (b[hold] - a[hold]);
    const guess = a[other] + lambda * (b[other] - a[other]);
    const reach = Math.max(Math.abs(b[other] - a[other]), Math.abs(b[hold] - a[hold]));
    // A span whose ends share both parameters (reach 0, or a window too
    // small to be a number) is tried in a window the parameter tolerance
    // wide, not forever in a window of no width that never doubles.
    for (let w = NEAREST_FIRST_WINDOW * reach || PARAM_EPS; w <= Math.max(reach, PARAM_EPS); w *= 2) {
        const lo = Math.max(-PARAM_EPS, guess - w), hi = Math.min(1 + PARAM_EPS, guess + w);
        const sol = solveHeldBracketed(pair, hold, held, guess, lo, hi);
        if (!sol) continue;
        const node = hold === 'u' ? rawNodeOn(held, sol.x, sol.r1, sol.r2) : rawNodeOn(sol.x, held, sol.r1, sol.r2);
        if (keep(node)) return node;
    }
    return null;
}

/** Steps {@link followSpan} tries, coarse to fine. */
const FOLLOW_STEPS = [8, 64] as const;

/**
 * {@link rawOnSpan} by continuation, for a span the one-shot solve
 * misses: the held parameter is walked from the nearer end of the span
 * to `lambda` in small steps, each solved from the root before it inside
 * a window a few steps wide. Each root is then the span's own branch,
 * where the one-shot solve may see no sign change (the free parameter
 * turns inside the span, so the held line crosses the curve twice, or
 * the span's end sits on a patch side and `g` there is rounding) or land
 * on another root. `null` when no step count follows it.
 */
function followSpan(
    pair: RuledPair,
    a: { u: number; s: number },
    b: { u: number; s: number },
    hold: 'u' | 's',
    lambda: number,
): RawNode | null {
    const other = hold === 'u' ? 's' : 'u';
    const [from, to, mu] = lambda <= 0.5 ? [a, b, lambda] : [b, a, 1 - lambda];
    const dHeld = to[hold] - from[hold], dOther = to[other] - from[other];
    for (const m of FOLLOW_STEPS) {
        const w = 8 * mu * Math.max(Math.abs(dHeld), Math.abs(dOther)) / m + 64 * FLOAT64_EPSILON;
        let x = from[other];
        let sol: HeldRoot | null = null;
        let held = from[hold];
        for (let j = 1; j <= m; j++) {
            held = from[hold] + (mu * j / m) * dHeld;
            const lo = Math.max(-PARAM_EPS, x - w), hi = Math.min(1 + PARAM_EPS, x + w);
            sol = solveHeldBracketed(pair, hold, held, x, lo, hi) ?? solveHeldWith(pair, hold, held, x, lo, hi);
            if (!sol) break;
            x = sol.x;
        }
        if (!sol) continue;
        const node = hold === 'u' ? rawNodeOn(held, sol.x, sol.r1, sol.r2) : rawNodeOn(sol.x, held, sol.r1, sol.r2);
        if (agrees(pair, node)) return node;
    }
    return null;
}

/**
 * How many on-surface bands long a span may be and still be read by
 * {@link interpolatedOnSpan}.
 */
const SHORT_SPAN_BANDS = 16;

/**
 * The span's node at `lambda` with all four parameters read linearly
 * between its ends, for a span a few on-surface bands long, where every
 * solve fails. Such a span sits at a point where the surfaces touch (the
 * double point of the figure of eight two touching cylinders cut, OCCT
 * ZE7 and ZE8): the held line meets the curve in a double root, which no
 * bracket sees change sign, and whether a root is found at all turns on
 * the last bit of a sine. Over so short a span the curve is its chord to
 * far below the band, so the interpolated node is on both surfaces; the
 * caller keeps it only where they agree there.
 */
function interpolatedOnSpan(a: RuledIntersectionNode, b: RuledIntersectionNode, lambda: number): RawNode {
    const mix = (x: number, y: number): number => x + lambda * (y - x);
    return { u: mix(a.u, b.u), s: mix(a.s, b.s), v: mix(a.v, b.v), t: mix(a.t, b.t), sinSq: 0, side: null };
}

/**
 * The point of a branch at `lambda ∈ [0, 1]` of the span from `nodes[k]`
 * to `nodes[k + 1]`. It lies on both surfaces to rounding. The answer
 * depends only on the branch and the arguments. Returns `null` when the
 * span cannot be solved there (a branch from {@link traceRuledIntersection}
 * has every span checked at its middle).
 * @internal
 */
export function evaluateRuledIntersectionSpan(
    pair: RuledPair,
    branch: RuledIntersectionBranch,
    k: number,
    lambda: number,
): RuledIntersectionNode | null {
    const a = branch.nodes[k], b = branch.nodes[k + 1];
    const hold = branch.hold[k];
    if (!a || !b || !hold) return null;
    if (lambda <= 0) return { ...a, point: a.point.clone() };
    if (lambda >= 1) return { ...b, point: b.point.clone() };
    if (hold === 'seam') return lambda < 0.5 ? { ...a, point: a.point.clone() } : { ...b, point: b.point.clone() };
    const straight = spanAlongSharedRuling(pair, a, b, lambda, hold === 'ruling'); // a shared ruling is straight: held at a ruling, its point is ill-posed
    if (straight || hold === 'ruling') return straight;
    // Between the span's ends first (where the held parameter turns at an end, the held line meets the curve on both sides of it); then the span's reach; then by continuation from the nearer end; then the root nearest the guess. Never a shared rail's root.
    // Near a node where two branches cross, the held line meets the other
    // branch too, and a solve can land there. The span's own point stays
    // near its nearer end: where the held parameter turns, the point moves
    // like a root of `lambda` (square root at a fold, cube root at an
    // inflection), so a root farther than that is another branch's.
    const near = lambda <= 0.5 ? a : b;
    const reachFromEnd = 4 * a.point.distanceTo(b.point) * libm.cbrt(Math.min(lambda, 1 - lambda)) + ON_SURFACE_REL * pair.scale;
    const onSpan = (n: RawNode): boolean => finish(pair, n).point.distanceTo(near.point) <= reachFromEnd;
    const ok = (n: RawNode | null): n is RawNode =>
        !!n && agrees(pair, n) && !(onSharedRail(pair, n) && !alongSharedRail(pair, a, b)) && onSpan(n);
    let raw = rawOnSpan(pair, a, b, hold, lambda, true);
    if (!ok(raw)) raw = rawOnSpan(pair, a, b, hold, lambda);
    if (!ok(raw)) raw = followSpan(pair, a, b, hold, lambda);
    if (!ok(raw)) raw = nearestOnSpan(pair, a, b, hold, lambda, ok);
    if (!ok(raw) && a.point.distanceTo(b.point) <= SHORT_SPAN_BANDS * ON_SURFACE_REL * pair.scale) raw = interpolatedOnSpan(a, b, lambda);
    if (!ok(raw)) return null;
    const node = finish(pair, raw);
    // A root a hair past a side of a patch (see `rawOnSpan`) is on that side.
    node.u = clamp01(node.u);
    node.s = clamp01(node.s);
    return node;
}
