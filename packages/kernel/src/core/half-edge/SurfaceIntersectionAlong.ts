/**
 * The `surface-intersection` chart of a curve known by its points (ADR-108
 * D6, K7), and the stretch test its spans are checked by. Split out of
 * `Imprint.ts` so the Offset on a `trimmed-rail` face (which
 * turns plane sections into plane cuts) can build one without importing
 * the imprint module (an import cycle through `TrimmedRail.ts`).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { SurfaceIntersectionCurve } from './EdgeCurve';
import {
    type RuledIntersectionBranch,
    prepareRuledPair,
} from '../math/RuledRuledIntersection';
import { evaluateRuledIntersectionSpan } from '../math/RuledIntersectionSpan';
import { type RailPairValue, cloneRailPair, projectToRailPair, railPairPartials, railPairPoint } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
export { endsOnCorners } from './FaceCurveCornerEnds';
import { APPROXIMATION_REL, PARAM_RESOLUTION } from '../math/tolerances/basis';

/** Samples of a stretch of a curve for {@link onStretch}: `N + 1` evenly spaced points. */
const STRETCH_SAMPLES = 16;

/**
 * The samples of the stretch `[s0, s1]` of a curve that {@link onStretch}
 * reads, once per stretch (each span is checked at three points).
 * @internal
 */
export function stretchSamples(point: (s: number) => Vector3, s0: number, s1: number): Vector3[] {
    return Array.from({ length: STRETCH_SAMPLES + 1 }, (_, j) => point(s0 + (s1 - s0) * j / STRETCH_SAMPLES));
}

/**
 * Is `q` within `within` of the stretch `[s0, s1]` of a curve: the best
 * of its samples, then a golden-section search around it (one new point
 * a step: the other is the previous step's). A sample already within
 * `within` answers at once.
 * @internal
 */
export function onStretch(
    point: (s: number) => Vector3, s0: number, s1: number, samples: readonly Vector3[], q: Vector3, within: number,
): boolean {
    const N = STRETCH_SAMPLES;
    let best = 0, bestD = Infinity;
    for (let j = 0; j <= N; j++) {
        const d = samples[j].distanceTo(q);
        if (d <= within) return true;
        if (d < bestD) { bestD = d; best = j; }
    }
    let lo = s0 + (s1 - s0) * Math.max(0, best - 1) / N, hi = s0 + (s1 - s0) * Math.min(N, best + 1) / N;
    const phi = (Math.sqrt(5) - 1) / 2;
    let a = hi - phi * (hi - lo), b = lo + phi * (hi - lo);
    let da = point(a).distanceTo(q), db = point(b).distanceTo(q);
    for (let k = 0; k < 60; k++) {
        if (da <= db) {
            hi = b; b = a; db = da;
            a = hi - phi * (hi - lo); da = point(a).distanceTo(q);
        } else {
            lo = a; a = b; da = db;
            b = lo + phi * (hi - lo); db = point(b).distanceTo(q);
        }
    }
    return Math.min(bestD, point(0.5 * (lo + hi)).distanceTo(q)) <= within;
}

/** Where a span is read beside an end the curve leaves square to its chord: a sixteenth and a sixty-fourth along. */
const BESIDE_END = [1 / 64, 1 / 16] as const;
/** The cosine (half: 60 degrees) of the angle to its chord past which a curve's end is read there. */
const SQUARE_TO_CHORD = 0.5;

/**
 * Where a span solved in the plane square to its chord is to be checked
 * besides its quarters: beside an end the curve turns at (`samples`, the
 * stretch's points, leave it at more than 60 degrees to the chord). The
 * plane there meets the stretch before the turn as near as this one, and the
 * solve can land on it (ABC 00062647: a narrow strip cut at a shallow angle).
 * @internal
 */
export function checksBesideEnds(samples: readonly Vector3[]): number[] {
    const n = samples.length - 1, chord = samples[n].clone().sub(samples[0]).normalize();
    const square = (from: number, to: number) => {
        const d = samples[to].clone().sub(samples[from]);
        return d.dot(chord) < SQUARE_TO_CHORD * d.length();
    };
    return [...(square(0, 1) ? BESIDE_END : []), ...(square(n - 1, n) ? BESIDE_END.map((x) => 1 - x) : [])];
}

/**
 * Whether a stretch (its points `samples`) is longer than half a circle on
 * its chord. A plane square to the chord then meets it more than once, and
 * a span solved there is the curve at the points checked and another turn
 * of it between them: a cut along 57 turns of a thread was kept in 24
 * spans, each more than two turns long (ABC 0007 00076995).
 * @internal
 */
export function turnsPastHalfCircle(samples: readonly Vector3[]): boolean {
    let length = 0;
    for (let j = 1; j < samples.length; j++) length += samples[j].distanceTo(samples[j - 1]);
    return length > Math.PI / 2 * samples[0].distanceTo(samples[samples.length - 1]);
}

/**
 * The fraction of the on-surface band a seam node may lie off both
 * surfaces before the point on the seam ruling is looked for: room for the
 * band to shrink when the part turns (a turn changes the diagonal of the
 * surfaces' axis-aligned box by less than this factor).
 */
const SEAM_NODE_ROOM = 0.5;

/** Halvings of the bracket round a closed band's seam, to place it on the seam ruling. */
const SEAM_BISECTIONS = 64;
/** Rounds of projection from one surface onto the other and back that put a sample's two feet together. */
const ONTO_BOTH_ROUNDS = 8;

/**
 * Initial chart nodes per curve.
 * @internal
 */
export const CHART_SAMPLES = 24;
/**
 * How often a span may be halved.
 * @internal
 */
export const CHART_REFINE_DEPTH = 6;
/** Samples a span is read at to find where its free parameter turns. */
const TURN_SAMPLES = 8;
/** How far inside a span's end (as a fraction of it) a turn at that end is looked for. */
const TURN_NEAR_END = 1 / 1024;
/** Golden-section steps that place the turn (each keeps 0.618 of the bracket). */
const TURN_SECTIONS = 80;
/**
 * How far past its ends' values a parameter must run inside a span to be
 * a turn: projections of points near where two branches of the curve
 * cross read their parameters to about 1e-8, and a span's own solve
 * finds a root that far out by Newton from the span's guess.
 */
const TURN_PAST = APPROXIMATION_REL;
/** The step (as a fraction of the span) a turn is read at to tell a corner from a smooth turn. */
const TURN_CORNER_STEP = 1 / 256;
/** Between a corner's ratio of falls (4) and a smooth turn's (16). */
const TURN_CORNER_RATIO = 8;

/**
 * The `surface-intersection` chart of a curve lying on two rail-pair
 * surfaces, built from the curve's points (ADR-108 D6, as far as K7 needs
 * it): each node is the point's parameters on both surfaces, each span is
 * followed by holding the parameter that changes more, a closed band's
 * seam is a `seam` span, and every span is checked against the curve at
 * three points (and halved until it agrees). `null` when the curve does
 * not lie on both, or a span will not agree.
 * @internal
 */
export function surfaceIntersectionAlong(
    point: (s: number) => Vector3, s0: RailPairValue, s1: RailPairValue,
): SurfaceIntersectionCurve | null {
    const pair = prepareRuledPair(s0, s1);
    const tol = TOLERANCES.railSurfaceIncidenceRel * pair.scale;
    const check = 64 * tol;
    // A span that follows another branch is off the curve by a fraction of
    // the scale; one that follows this curve is on it to rounding.
    const follow = TOLERANCES.imprintEndSnapRel * pair.scale;
    type Sample = { s: number; p: Vector3; a: { u: number; v: number }; b: { u: number; v: number } };
    const sampleAt = (s: number, near: Sample | null): Sample | null => {
        const p = point(s);
        const a = projectToRailPair(s0, p, near?.a);
        const b = projectToRailPair(s1, p, near?.b);
        if (!(a.dist <= check) || !(b.dist <= check)) return null;
        // A point a hair past one surface's edge (a cut's end, solved on
        // the far side of the rail it ends on) projects onto that edge, and
        // the two feet are that hair apart: more than the band a node is
        // held to (validator rule 37). Projected from one surface onto the
        // other and back, the feet meet where the curve reaches the edge
        // (fuzz hunt fb9ff3ce53, run 104: 1.4e-8 apart at a band of 2.4e-9).
        let fa = { u: a.u, v: a.v }, fb = { u: b.u, v: b.v };
        for (let k = 0; k < ONTO_BOTH_ROUNDS && railPairPoint(s0, fa.u, fa.v).distanceTo(railPairPoint(s1, fb.u, fb.v)) > tol; k++) {
            const nb = projectToRailPair(s1, railPairPoint(s0, fa.u, fa.v), fb);
            const na = projectToRailPair(s0, railPairPoint(s1, nb.u, nb.v), fa);
            fa = { u: na.u, v: na.v }; fb = { u: nb.u, v: nb.v };
        }
        if (railPairPoint(s0, fa.u, fa.v).distanceTo(railPairPoint(s1, fb.u, fb.v)) > railPairPoint(s0, a.u, a.v).distanceTo(railPairPoint(s1, b.u, b.v))) {
            fa = { u: a.u, v: a.v }; fb = { u: b.u, v: b.v };
        }
        return { s, p, a: fa, b: fb };
    };
    const samples: Sample[] = [];
    for (let i = 0; i <= CHART_SAMPLES; i++) {
        const sm = sampleAt(i / CHART_SAMPLES, samples.at(-1) ?? null);
        if (!sm) return null;
        samples.push(sm);
    }
    // An end on a closed band's seam (`u` 0 and 1 the same line) reads the
    // turn its neighbor is on, so the chart does not open with a seam span
    // of no length (a loop through two seams where they cross, OCCT ZE7).
    // Only an end ON the seam: one a hair past it (a millionth of a turn
    // round a band 8 long is 8e-6 away) keeps its own reading, and the
    // span to it crosses the seam with a seam span like any other.
    for (const [end, next] of [[samples[0], samples[1]], [samples[samples.length - 1], samples[samples.length - 2]]] as const) {
        for (const w of ['a', 'b'] as const) {
            const u = end[w].u;
            if (!(Math.min(u, 1 - u) <= APPROXIMATION_REL && Math.abs(next[w].u - u) > 0.5)) continue;
            const onSeam = { u: Math.round(next[w].u), v: end[w].v };
            if (railPairPoint(w === 'a' ? s0 : s1, onSeam.u, onSeam.v).distanceTo(end.p) <= tol) end[w] = onSeam;
        }
    }
    type Node = [number, number, number, number];
    const nodes: Node[] = [];
    const points: Vector3[] = [];
    const hold: Array<'u' | 's' | 'seam'> = [];
    const clamp = (x: number): number => Math.min(1, Math.max(0, x));
    const push = (sm: Sample, uA = sm.a.u, uB = sm.b.u): void => {
        nodes.push([clamp(uA), clamp(sm.a.v), clamp(uB), clamp(sm.b.v)]);
        points.push(sm.p.clone());
    };
    // Bisect for the parameter where a surface's `u` jumps a turn. The
    // jump is read off projections, which keep the side they are seeded
    // on until the other is nearer by their tie band, so it lands up to
    // 1e-8 of the scale past the seam, as rounding falls (OCCT ZE8: the
    // vertex cut there was off the seam, and the face's loop read it a
    // turn away). The seam's point is then found on the ruling itself.
    const seamBetween = (x: Sample, y: Sample, which: 'a' | 'b', noneIfSmooth = false): Sample | null | 'none' => {
        let lo = x, hi = y;
        for (let k = 0; k < 50; k++) {
            const m = sampleAt(0.5 * (lo.s + hi.s), lo);
            if (!m) return null;
            if (Math.abs(m[which].u - lo[which].u) > 0.5) hi = m; else lo = m;
        }
        // No step of the bisection jumped: `u` runs on between the two without
        // crossing the seam (a curve that turns more than half round in one
        // span, fuzz hunt bucket 960655813e), read as a plain span.
        if (noneIfSmooth && hi === y && Math.abs(hi[which].u - lo[which].u) <= 0.5) return 'none';
        // The node is held at `u` 0 or 1 exactly: of the bisection's point,
        // the point on the seam ruling and `x`, the one nearer both
        // surfaces there. Where the curve is ill-conditioned (the seam
        // through a touching point, OCCT ZE8's large wall) the solver's
        // point is off the surfaces by more than the jump is off the
        // ruling. `x` may already lie on the seam (ABC 00066670: a chart
        // sample on it to 1e-18, the bisection's point 1.46e-11 off, at
        // the band's edge, and no point found on the ruling).
        let best = nodeGap(x, which) < nodeGap(lo, which) ? x : lo;
        // The point on the seam ruling, when neither is well inside the band:
        // the band is a fraction of the surfaces' axis-aligned box, which a
        // turn of the part shrinks (a node 0.9999997 of it off read 1.008 of
        // it after a 30-degree Move, which refused). An `x` already on the
        // seam stays the node: a point a hair past it would open a span of
        // no length (OCCT ZE7, the cone in `ExactBoolean.frameMotion.test.ts`).
        if (nodeGap(best, which) > SEAM_NODE_ROOM * tol) {
            const onRuling = onSeamRuling(x, lo, y, which);
            if (onRuling && nodeGap(onRuling, which) < nodeGap(best, which)) best = onRuling;
        }
        // Off both surfaces past the band (a seam through the touching
        // point, OCCT ZE8 turned and moved: 5e-8): the ruling's own point on
        // the other surface, where it stays on the curve's stretch.
        const so = seamOnOther(x, y, which);
        if (so && nodeGap(best, which) > tol && so.p.distanceTo(best.p) <= follow && nodeGap(so, which) < nodeGap(best, which)) best = so;
        return best;
    };
    // The point of the seam ruling of surface `which` nearest the other
    // surface, between `x`'s and `y`'s `v`, by golden-section search on the
    // distance. Where the curve crosses the seam at a point where the two
    // surfaces touch, the curve's own points there are off both surfaces
    // by about the square root of the solver's error; the ruling's point on
    // the other surface is not, since the gap along the ruling grows only
    // as the square of the distance from the touch.
    const seamOnOther = (x: Sample, y: Sample, which: 'a' | 'b'): Sample | null => {
        const [rails, other] = which === 'a' ? [s0, s1] : [s1, s0];
        const u = Math.round(x[which].u);
        const near = which === 'a' ? x.b : x.a;
        const gap = (v: number) => projectToRailPair(other, railPairPoint(rails, u, v), near).dist;
        let lo = Math.min(x[which].v, y[which].v), hi = Math.max(x[which].v, y[which].v);
        if (!(hi > lo)) return null;
        const phi = (Math.sqrt(5) - 1) / 2;
        let c = hi - phi * (hi - lo), d = lo + phi * (hi - lo), gc = gap(c), gd = gap(d);
        for (let k = 0; k < SEAM_BISECTIONS && hi - lo > PARAM_RESOLUTION * PARAM_RESOLUTION; k++) {
            if (gc <= gd) { hi = d; d = c; gd = gc; c = hi - phi * (hi - lo); gc = gap(c); } else { lo = c; c = d; gc = gd; d = lo + phi * (hi - lo); gd = gap(d); }
        }
        const v = gc <= gd ? c : d;
        const p = railPairPoint(rails, u, v);
        const o = projectToRailPair(other, p, near);
        if (!(o.dist <= check)) return null;
        const mine = { u, v }, theirs = { u: o.u, v: o.v };
        return { s: x.s, p, a: which === 'a' ? mine : theirs, b: which === 'a' ? theirs : mine };
    };
    // How far apart the two surfaces' points of a seam node are, with
    // `which`'s `u` held at the seam (as `addSpan` writes it).
    const nodeGap = (sm: Sample, which: 'a' | 'b'): number => {
        const a = which === 'a' ? { u: Math.round(sm.a.u), v: sm.a.v } : sm.a;
        const b = which === 'b' ? { u: Math.round(sm.b.u), v: sm.b.v } : sm.b;
        return railPairPoint(s0, a.u, a.v).distanceTo(railPairPoint(s1, b.u, b.v));
    };
    // The point of `[x, y]` on the seam ruling of surface `which` (on the
    // plane through it square to the band), found near `jump`, where the
    // projections' `u` jumped: bracketed by stepping out from it, each
    // step twice the last, then halved. It reads `u` on `x`'s side.
    const onSeamRuling = (x: Sample, jump: Sample, y: Sample, which: 'a' | 'b'): Sample | null => {
        const rails = which === 'a' ? s0 : s1;
        const v = jump[which].v;
        const origin = railPairPoint(rails, 0, v);
        const { su, sv } = railPairPartials(rails, 0, v);
        const n = sv.lengthSq() > 0 ? su.clone().addScaledVector(sv, -su.dot(sv) / sv.lengthSq()) : su.clone();
        if (!(n.lengthSq() > 0)) return null;
        const side = (s: number): number => Math.sign(point(s).clone().sub(origin).dot(n));
        const span = y.s - x.s;
        if (!(span > 0)) return null;
        const at = side(jump.s);
        let a = jump.s, b = jump.s;
        if (at !== 0) {
            let found = false;
            for (let step = span * PARAM_RESOLUTION; step <= span; step *= 2) {
                const back = Math.max(x.s, jump.s - step), on = Math.min(y.s, jump.s + step);
                if (side(back) === -at) { a = back; found = true; break; }
                if (side(on) === -at) { b = on; found = true; break; }
            }
            if (!found) return null;
            const sa = side(a);
            for (let k = 0; k < SEAM_BISECTIONS; k++) {
                const m = 0.5 * (a + b);
                if (m <= a || m >= b) break;
                if (side(m) === sa) a = m; else b = m;
            }
        }
        const m = sampleAt(a, x);
        if (!m) return null;
        return { ...m, [which]: { u: Math.round(x[which].u), v: m[which].v } };
    };
    const branchOf = (): RuledIntersectionBranch => ({
        kind: 'curve',
        nodes: nodes.map(([u, v, s, t], i) => ({ u, v, s, t, point: points[i] })),
        hold: [...hold],
        closed: false,
        ends: null,
    });
    const spanAgrees = (from: Sample, to: Sample, h: 'u' | 's'): boolean => {
        nodes.push([clamp(to.a.u), clamp(to.a.v), clamp(to.b.u), clamp(to.b.v)]);
        points.push(to.p);
        hold.push(h);
        const branch = branchOf();
        const k = nodes.length - 2;
        let ok = true;
        let samples: Vector3[] | null = null;
        for (const lam of [0.25, 0.5, 0.75]) {
            const n = evaluateRuledIntersectionSpan(pair, branch, k, lam);
            if (!n) { ok = false; break; }
            // The solved point must be on the curve, on this stretch of it.
            samples ??= stretchSamples(point, from.s, to.s);
            if (!onStretch(point, from.s, to.s, samples, n.point, follow)) { ok = false; break; }
        }
        nodes.pop(); points.pop(); hold.pop();
        return ok;
    };
    // Where one of the curve's two ruling parameters turns between `from`
    // and `to`, past the ends' own values: the sample there, else `null`.
    // A span is followed on one ruling with the other found between the
    // ends' values first, so both must run one way along it. A curve that
    // turns inside a span (a corner where it meets another branch of the
    // surfaces' common curve and runs on along it, such as the circle the
    // two surfaces share) is solved near the turn on the wrong branch or
    // not at all: the span reads as its chord there, a jump in the curve.
    // A node at the turn keeps both parameters monotone on every span.
    const turnBetween = (from: Sample, to: Sample): Sample | null => {
        const row: Sample[] = [from];
        for (let j = 1; j < TURN_SAMPLES; j++) {
            const sm = sampleAt(from.s + (to.s - from.s) * j / TURN_SAMPLES, from);
            if (!sm) return null;
            row.push(sm);
        }
        row.push(to);
        // A sample a hair inside each end (a turn can sit nearer an end than a row step).
        const near: Array<Sample | null | undefined> = [undefined, undefined];
        const nearEnd = (e: 0 | 1): Sample | null => {
            if (near[e] === undefined) {
                const ds = (to.s - from.s) * TURN_NEAR_END;
                near[e] = sampleAt(e === 0 ? from.s + ds : to.s - ds, from);
            }
            return near[e] ?? null;
        };
        const phi = (Math.sqrt(5) - 1) / 2;
        let best: { sm: Sample; past: number } | null = null;
        for (const which of ['a', 'b'] as const) {
            // Half a turn or more is a closed band's seam, not a turn of the curve.
            if (row.some((sm, j) => j > 0 && Math.abs(sm[which].u - row[j - 1][which].u) >= 0.5)) continue;
            const ends = [from[which].u, to[which].u];
            for (const sense of [1, -1]) {
                // The furthest the parameter runs in this sense, against the farther end.
                const bound = sense * Math.max(sense * ends[0], sense * ends[1]);
                const score = (sm: Sample | null): number => (sm ? sense * sm[which].u : -Infinity);
                let k = 0;
                for (let j = 1; j < row.length; j++) if (score(row[j]) > score(row[k])) k = j;
                // At an end, a step just inside that runs back means no turn there.
                if (k === 0 || k === row.length - 1) {
                    const inside = nearEnd(k === 0 ? 0 : 1);
                    if (!inside || score(inside) <= score(row[k])) continue;
                }
                // The extreme, by golden section round the best of the row (an end included).
                let a = row[Math.max(0, k - 1)].s, b = row[Math.min(row.length - 1, k + 1)].s;
                let c = b - phi * (b - a), d = a + phi * (b - a);
                let sc = sampleAt(c, from), sd = sampleAt(d, from);
                for (let it = 0; it < TURN_SECTIONS && b - a > PARAM_RESOLUTION * (to.s - from.s); it++) {
                    if (score(sc) >= score(sd)) {
                        b = d; d = c; sd = sc; c = b - phi * (b - a); sc = sampleAt(c, from);
                    } else {
                        a = c; c = d; sc = sd; d = a + phi * (b - a); sd = sampleAt(d, from);
                    }
                }
                const top = [sc, sd, row[k]].reduce((x, y) => (score(y) > score(x) ? y : x));
                if (!top || !(top.s > from.s && top.s < to.s)) continue;
                // A projection held at a side of the patch (the curve running
                // along or past it) is clamped there, not turning.
                if (Math.min(top[which].u, 1 - top[which].u) <= TURN_PAST) continue;
                // A smooth turn (the curve tangent to a ruling) is one the
                // span's own solve follows; only a corner needs a node. Away
                // from a corner the parameter falls off linearly, away from a
                // smooth turn quadratically: a step a quarter as long falls a
                // quarter as far at a corner, a sixteenth at a smooth turn.
                const fall = (ds: number): number => {
                    let sum = 0;
                    for (const at of [top.s - ds, top.s + ds]) {
                        if (at <= from.s || at >= to.s) continue;
                        const sm = sampleAt(at, top);
                        if (sm) sum += score(top) - score(sm);
                    }
                    return sum;
                };
                const span = to.s - from.s;
                const far = fall(span * TURN_CORNER_STEP), close = fall(span * TURN_CORNER_STEP / 4);
                if (!(close > 0) || far / close > TURN_CORNER_RATIO) continue;
                const past = score(top) - sense * bound;
                if (past > TURN_PAST && past > (best?.past ?? 0)) best = { sm: top, past };
            }
        }
        return best?.sm ?? null;
    };
    const addSpan = (from: Sample, to: Sample, depth: number): boolean => {
        const jumpA = Math.abs(to.a.u - from.a.u) > 0.5;
        const jumpB = Math.abs(to.b.u - from.b.u) > 0.5;
        if (jumpA && jumpB) return bothSeams(from, to, depth);
        const which = jumpA ? 'a' : 'b';
        const found = jumpA || jumpB ? seamBetween(from, to, which, true) : 'none';
        if (found !== 'none') {
            if (!found) return false;
            // Found at `from`'s own parameter but read across the seam from
            // it: `from` is on the seam, and is its left end.
            const left = found.s > from.s || Math.abs(found[which].u - from[which].u) <= 0.5 ? found : from;
            // A `from` on the seam is the seam's left end: no span to it.
            if (left !== from && !addSpan(from, left, depth)) return false;
            // The seam: the same point at `u = 1` and at `u = 0` (or back).
            const leftU = left[which].u > 0.5 ? 1 : 0;
            const last = nodes[nodes.length - 1];
            if (which === 'a') last[0] = leftU; else last[2] = leftU;
            const right: Sample = {
                s: left.s, p: left.p,
                a: which === 'a' ? { u: 1 - leftU, v: left.a.v } : left.a,
                b: which === 'b' ? { u: 1 - leftU, v: left.b.v } : left.b,
            };
            hold.push('seam');
            push(right);
            return addSpan(right, to, depth);
        }
        // A span where the curve turns inside it gets a node at the turn.
        const turn = depth < CHART_REFINE_DEPTH ? turnBetween(from, to) : null;
        if (turn) return addSpan(from, turn, depth + 1) && addSpan(turn, to, depth + 1);
        const h: 'u' | 's' = Math.abs(to.a.u - from.a.u) >= Math.abs(to.b.u - from.b.u) ? 'u' : 's';
        if (spanAgrees(from, to, h)) {
            hold.push(h);
            push(to);
            return true;
        }
        if (depth >= CHART_REFINE_DEPTH) return false;
        const mid = sampleAt(0.5 * (from.s + to.s), from);
        if (!mid) return false;
        return addSpan(from, mid, depth + 1) && addSpan(mid, to, depth + 1);
    };
    // Both closed bands' seams crossed in one span. Apart, a node between
    // the two crossings parts them. Where the two seam rulings meet on the
    // curve (a cone's seam crossing a cylinder's, OCCT ZK5 cone minus
    // cylinder) one point is both seams: a seam span there for each
    // surface, one after the other, both of no length.
    const bothSeams = (from: Sample, to: Sample, depth: number): boolean => {
        const xa = seamBetween(from, to, 'a') as Sample | null, xb = seamBetween(from, to, 'b') as Sample | null;
        if (!xa || !xb) return false;
        if (depth < CHART_REFINE_DEPTH && Math.abs(xa.s - xb.s) > PARAM_RESOLUTION * (to.s - from.s)) {
            const mid = sampleAt(0.5 * (xa.s + xb.s), from);
            if (mid) return addSpan(from, mid, depth + 1) && addSpan(mid, to, depth + 1);
        }
        // The point on both seams: of the two found, the one where the two
        // surfaces' points, each held on its seam, lie nearer each other.
        const gap = (sm: Sample): number => railPairPoint(s0, Math.round(sm.a.u), sm.a.v).distanceTo(railPairPoint(s1, Math.round(sm.b.u), sm.b.v));
        const x = gap(xa) <= gap(xb) ? xa : xb;
        if (!(gap(x) <= check)) return false;
        const ua = from.a.u > 0.5 ? 1 : 0, ub = from.b.u > 0.5 ? 1 : 0;
        const left: Sample = { s: x.s, p: x.p, a: { u: ua, v: x.a.v }, b: { u: ub, v: x.b.v } };
        // A `from` on both seams is their left end: no span to it.
        if (left.s > from.s && !addSpan(from, left, depth)) return false;
        const last = nodes[nodes.length - 1];
        last[0] = ua;
        last[2] = ub;
        const across: Sample = { ...left, a: { u: 1 - ua, v: left.a.v } };
        hold.push('seam');
        push(across);
        const right: Sample = { ...across, b: { u: 1 - ub, v: left.b.v } };
        hold.push('seam');
        push(right);
        return addSpan(right, to, depth);
    };
    push(samples[0]);
    for (let i = 0; i + 1 < samples.length; i++) if (!addSpan(samples[i], samples[i + 1], 0)) return null;
    return { type: 'surface-intersection', surfaces: [cloneRailPair(s0), cloneRailPair(s1)], nodes, hold };
}
