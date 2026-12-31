/**
 * A STEP trim with no pcurve that crosses the seam of a closed B-spline
 * surface, cut there (`stepBrep.ts`, ADR-131).
 * @internal
 */
import { nurbsDomain, nurbsSurfacePoint } from '../importNurbs';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { say, sentences } from '../../../messages/say';
import type { TrimChain } from './rhino3dmTrims';
import { StepUnsupported } from './stepGeometry';
import { invertOn, wrapInto } from './stepTrimChains';
import { fitUvChain } from './stepUvFit';
import { UNIT_ZERO } from '../../../math/tolerances/basis';
import { STEP_SEAM_BISECTIONS, STEP_SEAM_BRIDGE } from '../../../math/tolerances/io';
import { hypot3 } from '../../../math/hypot';
import { pushAll } from '../../../lists';

const dist = (a: readonly number[], b: readonly number[]) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** @internal */
export interface SeamCrossingTrim {
    /** The trim's places on the surface at equal steps, unwrapped across the seam. */
    walk: readonly [number, number][];
    /** Where the edge's own knots lie along the trim, from 0 to 1. */
    breaks: readonly number[];
    /** The edge's point at a fraction of the trim. */
    edgeAt: (f: number) => Vec3;
    nurbs: ImportNurbsSurface;
    closedU: boolean;
    closedV: boolean;
    /** The surface's STEP entity, for a refusal. */
    type: string;
    /** What the fit is checked by, what it aims for ({@link fitUvChain}), and how far the trim may lie off its edge. */
    fitTol: number;
    aim: number;
    cap: number;
}

/**
 * A trim with no pcurve that crosses the seam of a surface closed one
 * way (a ring round a band, or a run over the seam): its walk (from
 * `stepBrep.ts` `inverseChain`) cut where it crosses, each run fitted in the
 * copy of the domain it lies in, so the chain jumps across the domain
 * at the seam, as a pcurve's run round a closed surface does
 * (`stepBrep.ts` `pcurveChain`); the shell's seam cut parts the face there.
 * @internal
 */
export function acrossSeam({ walk, breaks, edgeAt, nurbs, closedU, closedV, type, fitTol, aim, cap }: SeamCrossingTrim): TrimChain {
    if (closedU === closedV) throw new StepUnsupported(type, sentences(say('step-why.trim-across-seam-closed-surface')));
    const [u0, u1, v0, v1] = nurbsDomain(nurbs);
    const k = closedU ? 0 : 1, lo = closedU ? u0 : v0, per = closedU ? u1 - u0 : v1 - v0;
    const n = walk.length - 1;
    /** The trim's `(u, v)` at `f`, unwrapped: the copy nearest the walk there. */
    const unwrapped = (f: number): [number, number] => {
        const x = Math.min(n - UNIT_ZERO, Math.max(0, f * n)), i = Math.floor(x), a = walk[i], b = walk[i + 1], w = x - i;
        const g: [number, number] = [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
        const start: [number, number] = [Math.min(u1, Math.max(u0, closedU ? wrapInto(g[0], u0, u1) : g[0])), Math.min(v1, Math.max(v0, closedV ? wrapInto(g[1], v0, v1) : g[1]))];
        const uv = invertOn(nurbs, edgeAt(f), start, [closedU, closedV]).uv;
        uv[k] += per * Math.round((g[k] - uv[k]) / per);
        return uv;
    };
    const cell = (x: number) => Math.floor((x - lo) / per);
    // The crossings: each a fraction found by bisection between the samples either side.
    const cuts: number[] = [0];
    for (let i = 0; i < n; i++) {
        const ca = cell(walk[i][k]), cb = cell(walk[i + 1][k]);
        if (ca === cb) continue;
        if (Math.abs(ca - cb) !== 1) throw new StepUnsupported(type, sentences(say('step-why.trim-across-seam-closed-surface')));
        const seam = lo + per * Math.max(ca, cb), rising = cb > ca;
        let a = i / n, b = (i + 1) / n;
        for (let it = 0; it < STEP_SEAM_BISECTIONS; it++) {
            const m = (a + b) / 2;
            if ((unwrapped(m)[k] < seam) === rising) a = m; else b = m;
        }
        cuts.push((a + b) / 2);
    }
    cuts.push(1);
    // An end a hair past the seam (both its sides within the fit tolerance of it) is on it: no run of its own. Where the surface's sides
    // overlap at the seam, both trims at a corner there end past it, and their loop would cross it three times.
    const sliver = (end: number, cut: number) => {
        const uv = unwrapped(cut), sides = [lo, lo + per].map((x) => nurbsSurfacePoint(nurbs, k ? uv[0] : x, k ? x : uv[1]));
        return [edgeAt((end + cut) / 2), ...sides].every((q) => dist(q, edgeAt(end)) <= fitTol);
    };
    if (cuts.length > 2 && sliver(cuts[0], cuts[1])) cuts.shift();
    if (cuts.length > 2 && sliver(cuts[cuts.length - 1], cuts[cuts.length - 2])) cuts.pop();
    const chain: TrimChain = [];
    for (let r = 0; r + 1 < cuts.length; r++) {
        const fa = cuts[r], fb = cuts[r + 1];
        if (fb - fa <= UNIT_ZERO) continue;
        const shift = -per * cell(unwrapped((fa + fb) / 2)[k]);
        const at = (g: number): [number, number] => {
            const uv = unwrapped(fa + (fb - fa) * g);
            uv[k] += shift;
            return [Math.min(u1, Math.max(u0, uv[0])), Math.min(v1, Math.max(v0, uv[1]))];
        };
        const spans = [0, ...breaks.filter((x) => x > fa && x < fb).map((x) => (x - fa) / (fb - fa)), 1];
        const on = (uv: (g: number) => [number, number]) => (g: number) => { const q = uv(g); return nurbsSurfacePoint(nurbs, q[0], q[1]); };
        let part = fitUvChain(at, on(at), nurbs, spans, fitTol, aim);
        if (!part) {
            // The surface's sides may not meet at the seam (an offset of one that closes at a slight angle, ABC 0007
            // 76800): the run's last few tolerances taken straight onto it, still within the cap of the edge.
            /** The run's end at a crossing, on the seam: found by bisection, it may be where the inversion jumps instead. */
            const seated = (uv: [number, number]) => { uv[k] = uv[k] - lo < per / 2 ? lo : lo + per; return uv; };
            const clear = (end: number, into: number) => {
                let w = 0.25;
                while (w > UNIT_ZERO && dist(edgeAt(end), edgeAt(end + into * w)) > STEP_SEAM_BRIDGE * fitTol) w /= 2;
                return w;
            };
            const w0 = fa > 0 ? clear(fa, fb - fa) : 0, w1 = fb < 1 ? clear(fb, fa - fb) : 0;
            const bridged = bridgedToSeam((g) => ((g === 0 && fa > 0) || (g === 1 && fb < 1) ? seated(at(g)) : at(g)), spans, w0, w1);
            const off = (g: number) => dist(on(bridged.uvAt)(g), edgeAt(fa + (fb - fa) * g));
            if ([0, w0 / 2, 1 - w1 / 2, 1].every((g) => off(g) <= cap)) part = fitUvChain(bridged.uvAt, on(bridged.uvAt), nurbs, bridged.breaks, fitTol, aim);
        }
        if (!part) throw new StepUnsupported(type, sentences(say('step-why.trim-not-fit', { tolerance: fitTol })));
        pushAll(chain, part);
    }
    return chain;
}

/**
 * A trim's run in `(u, v)`, `uvAt(g)` for `g` from 0 to 1, that starts or
 * ends on the seam of a closed surface whose two sides do not quite meet
 * there: beside the seam the edge's nearest place on the surface stands
 * still across the gap, or jumps across the overlap, and no smooth piece
 * follows it. Its first `start` and last `end` (0 for none) are taken
 * straight from the seam to where the run is clear of it. The run and the
 * breaks it is fitted between.
 * @internal
 */
export function bridgedToSeam(uvAt: (g: number) => [number, number], breaks: readonly number[], start: number, end: number): { uvAt: (g: number) => [number, number]; breaks: number[] } {
    const mix = (a: [number, number], b: [number, number], w: number): [number, number] => [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
    const s0 = start > 0 ? [uvAt(0), uvAt(start)] : null, s1 = end > 0 ? [uvAt(1 - end), uvAt(1)] : null;
    return {
        uvAt: (g) => (s0 && g < start ? mix(s0[0], s0[1], g / start) : s1 && g > 1 - end ? mix(s1[0], s1[1], (g - 1 + end) / end) : uvAt(g)),
        breaks: [0, ...(start > 0 ? [start] : []), ...breaks.filter((x) => x > start && x < 1 - end && x > 0 && x < 1), ...(end > 0 ? [1 - end] : []), 1],
    };
}
