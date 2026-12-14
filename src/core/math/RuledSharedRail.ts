/**
 * A rail two rail-pair surfaces share, as the curve they share sees it
 * (`RuledRuledIntersection.ts`).
 *
 * Where a rail of one surface lies on a rail of the other, the ruling of
 * each through any point of that rail meets the other's there, so
 * `g(u, s)` (the coplanarity of the two rulings) is zero all along the
 * shared rail, not only on the curve the surfaces cross along. A solve
 * for a point of a span with one ruling parameter held can land on that
 * rail instead of on the span: the point is on both surfaces, but it is
 * not the span's, and a curve read that way jumps between the rail and
 * itself. These predicates name such a point.
 * @internal
 */
import type { Vector3 } from './linear';
import type { RuledPair } from './RuledRuledIntersection';
import { railPoint } from './RailPairScale';
import { TOLERANCES } from './KernelTolerances';

/** A point is on a surface within this fraction of the pair's scale. */
const ON_SURFACE_REL = TOLERANCES.railSurfaceIncidenceRel;

/** Parameters of a point of both surfaces (`v`, `t` may be past `[0, 1]`). */
interface OnBoth { u: number; v: number; s: number; t: number }

/** The length of ruling `u` of a surface. */
function rulingLength(s: RuledPair['s1'], u: number): number {
    const a: Vector3 = railPoint(s.railA, u);
    return a.distanceTo(railPoint(s.railB, u));
}

/** The rail (0: `A`, 1: `B`) a position `x` along a ruling of length `len` lies on, within `band`; `null` when on neither. */
function railSide(x: number, len: number, band: number): 0 | 1 | null {
    if (Math.abs(x) * len <= band) return 0;
    if (Math.abs(1 - x) * len <= band) return 1;
    return null;
}

/** The rail of each surface a point lies on, within the on-surface band; `null` unless it is on a rail of both. */
function sharedRailSides(pair: RuledPair, n: OnBoth): [0 | 1, 0 | 1] | null {
    if (!Number.isFinite(n.v) || !Number.isFinite(n.t)) return null;
    const band = ON_SURFACE_REL * pair.scale;
    const side1 = railSide(n.v, rulingLength(pair.s1, n.u), band);
    if (side1 === null) return null;
    const side2 = railSide(n.t, rulingLength(pair.s2, n.s), band);
    return side2 === null ? null : [side1, side2];
}

/**
 * The point lies on a rail of each surface: where those rails lie on one
 * another, a root of `g` there need not be a point of the crossing curve.
 * @internal
 */
export function onSharedRail(pair: RuledPair, n: OnBoth): boolean {
    return sharedRailSides(pair, n) !== null;
}

/**
 * Both ends of a span lie on the same rail of each surface: the span may
 * run along a shared rail, and a root on it is the span's own.
 * @internal
 */
export function alongSharedRail(pair: RuledPair, a: OnBoth, b: OnBoth): boolean {
    const sa = sharedRailSides(pair, a), sb = sharedRailSides(pair, b);
    return !!sa && !!sb && sa[0] === sb[0] && sa[1] === sb[1];
}
