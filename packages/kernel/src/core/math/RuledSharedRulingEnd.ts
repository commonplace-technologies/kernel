/**
 * A branch of the curve two rail-pair surfaces share that runs into a
 * ruling both surfaces hold, at an end ruling of each
 * (`RuledRuledIntersection.ts`): where it ends on that line.
 * @internal
 */
import type { RawNode, RuledIntersectionEnd, RuledPair } from './RuledRuledIntersection';
import { railPairPoint } from './RailPairSurface';
import { TOLERANCES } from './KernelTolerances';

/** A point is on a surface within this fraction of the pair's scale. */
const ON_SURFACE_REL = TOLERANCES.railSurfaceIncidenceRel;
/** Parameters within this of a bound are on it. */
const PARAM_EPS = TOLERANCES.railSurfaceParam;

const within = (x: number, pad: number): boolean => x >= -pad && x <= 1 + pad;
/** Inside both patches: `v` and `t` in `[0, 1]`. */
const inside01 = (n: RawNode): boolean => within(n.v, 0) && within(n.t, 0);

/**
 * Where a branch runs into a ruling both surfaces share, at an end ruling
 * of each (`u` and `s` at a bound, where the grid node has no `v`, `t`:
 * the two rulings are one line), the branch ends on that line, where the
 * surfaces are tangent (two twisted boxes sharing a vertex and an edge's
 * line: fuzz hunt fb9ff3ce53). Nodes solved near it are ill-conditioned
 * (half a micrometer off at a millionth of a ruling), so `v` there is
 * carried on from three nodes of the span well clear of it (at its start,
 * half and three quarters of the way), by the parabola through them; the
 * point is read on the first surface's ruling and placed on the second's.
 * `null` for any other end, or where the bisection (`last`) neither
 * reached the shared ruling nor stopped short of it clear of every rail
 * (the solves near the line stop settling: two twisted boxes, fuzz hunt
 * fb9ff3ce53, seed-92 rerun case 15). `solve(m)` is the trace's node `m` of the way along
 * the span, `null` where it has none or it is off either surface.
 * @internal
 */
export function sharedRulingEnd(
    pair: RuledPair, inside: RawNode, outside: RawNode, hold: 'u' | 's', last: RawNode, solve: (m: number) => RawNode | null,
): { node: RawNode; end: RuledIntersectionEnd } | null {
    if (Number.isFinite(outside.v) && Number.isFinite(outside.t)) return null;
    const side = outside.side;
    if (side?.kind !== 'end-ruling') return null;
    const near = Math.sqrt(PARAM_EPS);
    // The bisection reached the shared ruling, or stopped short of it, where solves no longer settle, clear of every rail.
    // The grid places the shared ruling within `near` of an end of each surface: it is the end ruling.
    const snap = (x: number): number => (x <= near ? 0 : x >= 1 - near ? 1 : x), u = snap(outside.u), s = snap(outside.s);
    const reached = Math.abs(last.u - outside.u) <= near && Math.abs(last.s - outside.s) <= near;
    if (!reached && !(Math.min(last.v, 1 - last.v, last.t, 1 - last.t) > near)) return null;
    const ns = [0.5, 0.75].map(solve);
    if (!ns.every((n): n is RawNode => !!n && inside01(n))) return null;
    const at = (n: RawNode) => (hold === 'u' ? n.u : n.s), x = hold === 'u' ? u : s;
    const pts = [inside, ...ns].map((n) => [at(n), n.v] as const);
    // Lagrange's form of the parabola through the three, at `x`.
    const v = pts.reduce((sum, [xi, vi], i) => sum + vi * pts.reduce((w, [xj], j) => (j === i ? w : (w * (x - xj)) / (xi - xj)), 1), 0);
    const P = railPairPoint(pair.s1, u, v);
    const b0 = railPairPoint(pair.s2, s, 0), b1 = railPairPoint(pair.s2, s, 1).sub(b0);
    const t = P.clone().sub(b0).dot(b1) / b1.lengthSq();
    if (!(within(v, 0) && within(t, 0)) || !(railPairPoint(pair.s2, s, t).distanceTo(P) <= ON_SURFACE_REL * pair.scale)) return null;
    const node: RawNode = { ...last, u, v, s, t, side: null };
    ON_SHARED_RULING.add(node);
    return { node, end: side };
}

/** Branch ends {@link sharedRulingEnd} placed: the surfaces are tangent there, along the ruling they share, and the end stands. */
const ON_SHARED_RULING = new WeakSet<RawNode>();

/**
 * Was `n` placed by {@link sharedRulingEnd}?
 * @internal
 */
export function endsOnSharedRuling(n: RawNode): boolean {
    return ON_SHARED_RULING.has(n);
}
