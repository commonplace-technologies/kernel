/**
 * The `surface-intersection` chart of a curve known by its points (ADR-108
 * D6, K7), and the stretch test its spans are checked by. Split out of
 * `Imprint.ts` so the Offset on a `trimmed-rail` face (which
 * turns plane sections into plane cuts) can build one without importing
 * the imprint module (an import cycle through `TrimmedRail.ts`).
 * @internal
 */
import { Vector3 } from 'three';
import type { SurfaceIntersectionCurve } from './EdgeCurve';
import {
    type RuledIntersectionBranch,
    evaluateRuledIntersectionSpan,
    prepareRuledPair,
} from '../math/RuledRuledIntersection';
import { type RailPairValue, cloneRailPair, projectToRailPair, railPairPartials, railPairPoint } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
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

/** Halvings of the bracket round a closed band's seam, to place it on the seam ruling. */
const SEAM_BISECTIONS = 64;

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
        return { s, p, a: { u: a.u, v: a.v }, b: { u: b.u, v: b.v } };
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
    for (const [end, next] of [[samples[0], samples[1]], [samples[samples.length - 1], samples[samples.length - 2]]] as const) {
        for (const w of ['a', 'b'] as const) {
            const u = end[w].u;
            if (Math.min(u, 1 - u) <= APPROXIMATION_REL && Math.abs(next[w].u - u) > 0.5) end[w] = { u: Math.round(next[w].u), v: end[w].v };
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
    const seamBetween = (x: Sample, y: Sample, which: 'a' | 'b'): Sample | null => {
        let lo = x, hi = y;
        for (let k = 0; k < 50; k++) {
            const m = sampleAt(0.5 * (lo.s + hi.s), lo);
            if (!m) return null;
            if (Math.abs(m[which].u - lo[which].u) > 0.5) hi = m; else lo = m;
        }
        // The node is held at `u` 0 or 1 exactly: of the bisection's point,
        // the point on the seam ruling and `x`, the one nearer both
        // surfaces there. Where the curve is ill-conditioned (the seam
        // through a touching point, OCCT ZE8's large wall) the solver's
        // point is off the surfaces by more than the jump is off the
        // ruling. `x` may already lie on the seam (ABC 00066670: a chart
        // sample on it to 1e-18, the bisection's point 1.46e-11 off, at
        // the band's edge, and no point found on the ruling).
        const onRuling = onSeamRuling(x, lo, y, which);
        let best = lo;
        for (const c of [onRuling, x]) if (c && nodeGap(c, which) < nodeGap(best, which)) best = c;
        return best;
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
        const side = (s: number): number => Math.sign(point(s).sub(origin).dot(n));
        const span = y.s - x.s;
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
    const addSpan = (from: Sample, to: Sample, depth: number): boolean => {
        const jumpA = Math.abs(to.a.u - from.a.u) > 0.5;
        const jumpB = Math.abs(to.b.u - from.b.u) > 0.5;
        if (jumpA && jumpB) return false;
        if (jumpA || jumpB) {
            const which = jumpA ? 'a' : 'b';
            const left = seamBetween(from, to, which);
            if (!left) return false;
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
    push(samples[0]);
    for (let i = 0; i + 1 < samples.length; i++) if (!addSpan(samples[i], samples[i + 1], 0)) return null;
    return { type: 'surface-intersection', surfaces: [cloneRailPair(s0), cloneRailPair(s1)], nodes, hold };
}
