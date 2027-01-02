/**
 * The span of `θ` a revolved face's loops cover, for the STEP B-rep reader
 * (`stepBrep.ts`).
 */

import { UNIT_ZERO } from '../../../math/tolerances/basis';
import { STEP_SEAM_BISECTIONS, STEP_THETA_BULGE_SAMPLES } from '../../../math/tolerances/io';
import { StepUnsupported } from './stepGeometry';
import { say, sentences } from '../../../messages/say';

const TWO_PI = 2 * Math.PI;
const wrapPi = (x: number) => x - TWO_PI * Math.ceil((x - Math.PI) / TWO_PI);

/**
 * A trim's sample as these read it: its surface parameters (`θ`
 * unwrapped) and whether it is at a pole.
 * @internal
 */
export interface ThetaSample { theta: number; m: number; pole: boolean }

/**
 * The least and greatest `θ` of a loop's samples.
 * @internal
 */
export function thetaRange(l: { samples: { theta: number }[][] }): [number, number] {
    const all = l.samples.flat().map((q) => q.theta);
    return [Math.min(...all), Math.max(...all)];
}

/**
 * The least and greatest `θ` of a loop's curved trims, read between their
 * samples too ({@link STEP_THETA_BULGE_SAMPLES} more points each step): a
 * trim may turn back past its samples' extremes, and the face's NURBS form
 * must reach that far. Each point's `θ` is taken within half a turn of the
 * sample before it; a step at a pole (`θ` of no meaning there) is skipped.
 * @internal
 */
export function thetaBulge(
    l: { samples: { theta: number; pole: boolean }[][] }, thetaAt: (k: number, f: number) => number | null,
): [number, number] {
    let [lo, hi] = thetaRange(l);
    l.samples.forEach((run, k) => {
        const n = run.length - 1;
        for (let i = 0; i < n; i++) {
            if (run[i].pole || run[i + 1].pole) continue;
            for (let j = 1; j < STEP_THETA_BULGE_SAMPLES; j++) {
                const t = thetaAt(k, (i + j / STEP_THETA_BULGE_SAMPLES) / n);
                if (t === null) continue;
                const th = run[i].theta + (t - run[i].theta) - TWO_PI * Math.round((t - run[i].theta) / TWO_PI);
                lo = Math.min(lo, th);
                hi = Math.max(hi, th);
            }
        }
    });
    return [lo, hi];
}

/**
 * A face all the way round a torus's tube between two loops that each go
 * once round it (a pipe's elbow between two meridian circles, ABC 00066772,
 * 00068139; or between two slanted cuts, ABC 00064331) spans one of the two
 * arcs of `θ` between them; the loops' `θ` alone do not say which. Their
 * directions do: the face lies to the left of each loop in `(u, v) =
 * (θ, m)`, so the loop that runs once round toward smaller `m` is the
 * face's low `θ` end, the one toward larger `m` its high end. The high
 * loop's samples and extent are moved by whole turns so its middle lies
 * within a turn above the low one's. Loops of any other kind are left as
 * they are.
 * @internal
 */
export function orderElbowBand(
    loops: readonly { samples: { theta: number; m: number }[][] }[],
    extent: [number, number][],
    angTol: number,
): void {
    if (loops.length !== 2) return;
    const turn = (l: (typeof loops)[number]) => {
        const q = l.samples.flat();
        return q[q.length - 1].m - q[0].m;
    };
    const lo = loops.findIndex((l) => turn(l) < -Math.PI), hi = 1 - lo;
    if (lo < 0 || !(turn(loops[hi]) > Math.PI)) return;
    const mid = (r: [number, number]) => (r[0] + r[1]) / 2;
    const shift = -TWO_PI * Math.floor((mid(extent[hi]) - mid(extent[lo]) + angTol) / TWO_PI);
    for (const run of loops[hi].samples) for (const q of run) q.theta += shift;
    extent[hi] = [extent[hi][0] + shift, extent[hi][1] + shift];
}

/**
 * The runs of a trim within one turn of a closed revolved surface, both
 * ways: the whole of it, or its pieces between the fractions where its `θ`
 * (when `wrap[0]` is given) or its `m` (a torus's tube, when `wrap[1]` is
 * given) crosses the seam there plus a whole number of turns, each with the
 * whole turns that move it into the domain. `q` are the trim's samples (`θ`
 * and `m` unwrapped along the loop), `local(f)` its `(θ, m)` at fraction
 * `f`, each taken nearest the sample there; a crossing is found by
 * bisection between the samples either side. Throws (the surface's
 * `type`) when a trim turns round between two samples.
 * @internal
 */
export function seamRuns(
    q: readonly { theta: number; m: number }[], local: (f: number) => [number, number],
    wrap: readonly [number | undefined, number | undefined], type: string,
): { fa: number; fb: number; shift: [number, number] }[] {
    const turn = (k: 0 | 1, x: number) => Math.floor((x - wrap[k]!) / TWO_PI);
    const at = (s: { theta: number; m: number }, k: 0 | 1) => (k === 0 ? s.theta : s.m);
    const n = q.length - 1;
    const cuts = [0, 1];
    for (const k of [0, 1] as const) {
        if (wrap[k] === undefined) continue;
        for (let i = 0; i < n; i++) {
            const ca = turn(k, at(q[i], k)), cb = turn(k, at(q[i + 1], k));
            if (ca === cb) continue;
            if (Math.abs(ca - cb) !== 1) throw new StepUnsupported(type, sentences(say('step-why.trim-turns-round-surface-between')));
            const seam = wrap[k]! + TWO_PI * Math.max(ca, cb), rising = cb > ca;
            let a = i / n, b = (i + 1) / n;
            for (let it = 0; it < STEP_SEAM_BISECTIONS; it++) {
                const m = (a + b) / 2;
                if ((local(m)[k] < seam) === rising) a = m; else b = m;
            }
            cuts.push((a + b) / 2);
        }
    }
    cuts.sort((x, y) => x - y);
    const runs: { fa: number; fb: number; shift: [number, number] }[] = [];
    for (let r = 0; r + 1 < cuts.length; r++) {
        const fa = cuts[r], fb = cuts[r + 1];
        if (fb - fa <= UNIT_ZERO) continue;
        const mid = local((fa + fb) / 2);
        runs.push({ fa, fb, shift: [wrap[0] === undefined ? 0 : -TWO_PI * turn(0, mid[0]), wrap[1] === undefined ? 0 : -TWO_PI * turn(1, mid[1])] });
    }
    return runs;
}

/**
 * How far a loop turns about its surface's axis, as its samples run.
 * @internal
 */
export function loopTurn(l: { samples: ThetaSample[][] }): number {
    let t = 0;
    for (const run of l.samples) for (let i = 1; i < run.length; i++) t += wrapPi(run[i].theta - run[i - 1].theta);
    return t;
}

/**
 * The farthest a face's loops come from its surface's axis.
 * @internal
 */
export function maxRho(face: { surface: { local(p: readonly number[]): { rho: number } }; loops: readonly { samples: readonly (readonly { p: readonly number[] }[])[] }[] }): number {
    let r = 0;
    for (const l of face.loops) for (const run of l.samples) for (const q of run) r = Math.max(r, face.surface.local(q.p).rho);
    return r;
}

/**
 * The two loops of a band round a closed surface (`stepBrep.ts`
 * `seamBand`): the only two that go once round the axis, the opposite
 * ways; any others are holes in it. `null` for another face.
 * @internal
 */
export function windingLoops(face: { loops: readonly { samples: ThetaSample[][] }[] }): [number, number] | null {
    const w = face.loops.map((l, k) => ({ k, t: loopTurn(l) })).filter((x) => Math.abs(x.t) > Math.PI);
    return w.length === 2 && Math.sign(w[0].t) !== Math.sign(w[1].t) ? [w[0].k, w[1].k] : null;
}

/**
 * Whether a trim runs along a parameter line: `θ` fixed (a ruling, a
 * meridian) or `m` fixed (a circle of latitude).
 * @internal
 */
export function isoOf(q: ThetaSample[], angTol: number, mTol: number): 'theta' | 'm' | null {
    const firm = q.filter((x) => !x.pole);
    if (firm.length && firm.every((x) => Math.abs(x.theta - firm[0].theta) <= angTol)) return 'theta';
    if (q.every((x) => Math.abs(x.m - q[0].m) <= mTol)) return 'm';
    return null;
}

/**
 * θ unwrapped along a loop: continuous along each trim and from one trim
 * to the next, except at a pole, where the loop runs along the pole's
 * line in `(u, v)`: at the face's top (`m` above `mMid`) toward smaller
 * `θ`, at its bottom toward larger (counter-clockwise), a whole turn when
 * the trims either side are on one meridian. A pole sample takes its
 * trim's nearest `θ`.
 * @internal
 */
export function unwrapTheta<L extends { samples: ThetaSample[][] }>(l: L, mMid: number, angTol: number): L {
    const n = l.samples.length;
    // Start at a trim whose first sample is not at a pole.
    const s0 = Math.max(0, l.samples.findIndex((run) => !run[0].pole));
    const order = Array.from({ length: n }, (_, i) => (s0 + i) % n);
    let prev: ThetaSample | null = null;
    for (const k of order) {
        const run = l.samples[k];
        // Fill a pole sample's θ from its run.
        const firm = run.findIndex((q) => !q.pole);
        if (firm < 0) throw new StepUnsupported('pole', sentences(say('step-why.trim-along-pole')));
        for (let i = 0; i < run.length; i++) {
            if (!run[i].pole) continue;
            let best = firm;
            for (let j = 0; j < run.length; j++) if (!run[j].pole && Math.abs(j - i) < Math.abs(best - i)) best = j;
            run[i].theta = run[best].theta;
        }
        let ref: number;
        if (prev === null) {
            ref = run[firm].theta;
        } else if (prev.pole && run[0].pole) {
            const top = prev.m > mMid;
            let d = wrapPi(run[0].theta - prev.theta);
            if (top) { if (d > angTol) d -= TWO_PI; if (Math.abs(d) <= angTol) d = -TWO_PI; } else { if (d < -angTol) d += TWO_PI; if (Math.abs(d) <= angTol) d = TWO_PI; }
            ref = prev.theta + d;
        } else {
            ref = prev.theta + wrapPi(run[0].theta - prev.theta);
        }
        let cur = ref;
        for (let i = 0; i < run.length; i++) {
            cur = i === 0 ? ref : cur + wrapPi(run[i].theta - cur);
            run[i].theta = cur;
        }
        prev = run[run.length - 1];
    }
    return l;
}
