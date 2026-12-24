/**
 * A rail two rail-pair surfaces share, as the curve they share sees it
 * (`RuledRuledIntersection.ts`), and a ruling they share.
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
import { railPairPoint } from './RailPairSurface';
import { TOLERANCES } from './KernelTolerances';
import { APPROXIMATION_REL } from './tolerances/basis';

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
    const sides = sharedRailSides(pair, n);
    if (sides === null) return false;
    // Only rails that lie on one another make `g` zero along them. Two
    // rails that merely touch (tangent rims meeting at one point, fuzz hunt
    // bucket fb9ff3ce53) or cross there leave the root the curve's own.
    const r1 = sides[0] === 0 ? pair.s1.railA : pair.s1.railB;
    const r2 = sides[1] === 0 ? pair.s2.railA : pair.s2.railB;
    const band = ON_SURFACE_REL * pair.scale;
    const step1 = railPoint(r1, n.u).distanceTo(railPoint(r1, n.u + RAIL_STEP));
    const step2 = railPoint(r2, n.s).distanceTo(railPoint(r2, n.s + RAIL_STEP));
    const w = RAIL_STEP * (1 + 2 * step1 / Math.max(step2, band));
    return [n.u - RAIL_STEP, n.u + RAIL_STEP].some((u) => u >= 0 && u <= 1 && distanceToRail(r2, railPoint(r1, u), n.s - w, n.s + w) <= band);
}

/** The step along a rail, in its parameter, at which {@link onSharedRail} asks whether two rails stay together. */
const RAIL_STEP = 1 / 512;

/** The distance from `p` to the nearest point of rail `r` with parameter in `[lo, hi]`, by golden-section search. */
function distanceToRail(r: RuledPair['s1']['railA'], p: Vector3, lo: number, hi: number): number {
    const g = (Math.sqrt(5) - 1) / 2;
    const d = (s: number): number => railPoint(r, s).distanceTo(p);
    let a = lo, b = hi;
    for (let i = 0; i < 80 && b - a > ONE_RULING; i++) {
        const c = b - g * (b - a), e = a + g * (b - a);
        if (d(c) < d(e)) b = e; else a = c;
    }
    return d((a + b) / 2);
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

/** Ruling parameters closer than this are one ruling. */
const ONE_RULING = TOLERANCES.railSurfaceParam;

/**
 * The point at `lambda` of a span that runs along a ruling both surfaces
 * share; `null` when the span does not.
 *
 * A span whose ends lie on one ruling of each surface (`u` and `s` the
 * same at both ends) lies along both rulings: they are one line there.
 * The meeting point of two rulings that are one line is ill-posed, so a
 * solve with `u` or `s` held lands anywhere along it, and a curve read
 * that way doubles back on itself. A rigid move of a cylinder united
 * with a loft whose wall crosses it along a cylinder ruling turned such
 * a span's samples out of order (fuzz hunt bucket 9c5e6c17f3, issue
 * https://github.com/commonplace-technologies/kernel/issues/450). The
 * span is straight: its point is read along it, `v` and `t` in step,
 * and kept only if it lies on both surfaces. A span the trace marked
 * `ruling` (`trusted`) is taken as it is.
 * @internal
 */
export function spanAlongSharedRuling(
    pair: RuledPair, a: OnBoth, b: OnBoth, lambda: number, trusted: boolean,
): { u: number; v: number; s: number; t: number; point: Vector3 } | null {
    const oneRuling = trusted || (Math.abs(b.u - a.u) <= ONE_RULING && Math.abs(b.s - a.s) <= ONE_RULING);
    const band = (oneRuling ? ON_SURFACE_REL : NEAR_LINE_REL) * pair.scale;
    if (!oneRuling && !endsOnOneRulingOnce(pair, a, b, band)) return null;
    const u = trusted ? a.u : a.u + lambda * (b.u - a.u);
    const s = trusted ? a.s : a.s + lambda * (b.s - a.s);
    const v = a.v + lambda * (b.v - a.v), t = a.t + lambda * (b.t - a.t);
    const point = railPairPoint(pair.s1, u, v);
    if (!trusted && !(point.distanceTo(railPairPoint(pair.s2, s, t)) <= band)) return null;
    return { u, v, s, t, point };
}

/**
 * How far apart, as a share of the scale, two surfaces' rulings may lie
 * and still be read as one line ({@link endsOnOneRuling}).
 */
const NEAR_LINE_REL = APPROXIMATION_REL;

/**
 * Whether `b` lies, within `band`, on the ruling of each surface through
 * `a`. Near a ruling the surfaces share only to 1e-8 of the scale, the
 * trace's `u` and `s` drift by more than {@link ONE_RULING} from node to
 * node while the nodes stay on that line: a held ruling is as ill-posed
 * there as at one parameter. A loft whose wall nearly shares a ruling
 * with a revolve's, united with them in a moved frame, read curves along
 * that line back and forth, and the curve crossing solver ran out of
 * pairs on them (fuzz hunt fb9ff3ce53).
 */
function endsOnOneRuling(pair: RuledPair, a: OnBoth, b: OnBoth, band: number): boolean {
    const at = railPairPoint(pair.s1, b.u, b.v);
    return railPairPoint(pair.s1, a.u, b.v).distanceTo(at) <= band && railPairPoint(pair.s2, a.s, b.t).distanceTo(at) <= band;
}

/**
 * {@link endsOnOneRuling}'s answer for the span last asked. A curve is read
 * a span at a time, at many `lambda` along each, and the answer does not
 * depend on `lambda`: asked again for the same pair, ends and band, it is
 * the one kept (the same arguments give the same bits). A pair is read as
 * fixed for its life (`prepareRuledPair` keeps what it measured of its rails).
 */
let lastEnds: { pair: RuledPair; a: OnBoth; b: OnBoth; band: number; on: boolean } | null = null;

function endsOnOneRulingOnce(pair: RuledPair, a: OnBoth, b: OnBoth, band: number): boolean {
    const l = lastEnds;
    if (l && l.pair === pair && l.band === band
        && l.a.u === a.u && l.a.v === a.v && l.a.s === a.s && l.a.t === a.t
        && l.b.u === b.u && l.b.v === b.v && l.b.s === b.s && l.b.t === b.t) return l.on;
    const on = endsOnOneRuling(pair, a, b, band);
    lastEnds = { pair, a: { u: a.u, v: a.v, s: a.s, t: a.t }, b: { u: b.u, v: b.v, s: b.s, t: b.t }, band, on };
    return on;
}
