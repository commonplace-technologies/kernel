/**
 * Which two vertices a band's new seam joins (`StepBrep.seamBand`): one of
 * each end loop, lined up at one `θ` about the axis, with the meridian
 * between them clear of every loop of the face.
 *
 * Where the far loop meets that meridian more than once, only the run from
 * the near loop to the first loop point along it lies inside the face. A
 * seam run further, past a vertex the loop touches the meridian at or
 * across a trim, has the band's loop cross itself there, and the face
 * covers a strip outside it twice (ABC 00063704: a cross-drilled hole's
 * wall, seamed along its top line through the other hole, 9 mm long and
 * 4.3e-6 m² of wall counted by two faces, the shell open by that much).
 * @internal
 */
import { BAND_SEAM_END_REL } from '../../../math/tolerances/io';

/**
 * A trim's point in the surface's revolved frame.
 * @internal
 */
export interface BandSample { theta: number; m: number }

/** `x` into (−π, π]. */
const wrapPi = (x: number): number => x - 2 * Math.PI * Math.ceil((x - Math.PI) / (2 * Math.PI));
/** `x` into [0, 2π). */
const wrap2Pi = (x: number): number => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);


/**
 * The pair `[a, b]` (`a` from `starts[0]`, `b` from `starts[1]`) that
 * `lined` accepts and whose seam (along the meridian at `a`'s `θ`, toward
 * larger `m` when `up`, round the tube when `periodicM`) meets no loop's
 * samples between its ends, the shortest first. With none clear and each
 * end one vertex (a whole circle's), the nearest `θ` whose meridian is
 * clear between the ends' `m` (a few steps into the clear run) is offered
 * to `reseat`, which moves both vertices there, or gives the two it cut
 * into the circles there where they cannot move (ABC 00067966), or says it
 * cannot (a tube's wall through a row of holes in line with its circles'
 * vertices: ABC 00064770); with no pair lined up and neither vertex's own meridian clear,
 * the same, from the near vertex's `θ` on (ABC 0007 00079111); with one
 * clear, `null`, for the caller to move the other vertex there. Else the first pair `lined` accepts, as before; else `null`. `at(v)` is vertex `v`'s place,
 * `angTol` how far off the meridian (radians) a loop point is on it.
 * @internal
 */
export function bandSeamPair(
    starts: readonly [readonly number[], readonly number[]],
    loops: readonly { samples: readonly (readonly BandSample[])[] }[],
    at: (v: number) => BandSample,
    lined: (a: number, b: number) => boolean,
    up: boolean,
    periodicM: boolean,
    angTol: number,
    reseat?: (theta: number) => boolean | [number, number],
): [number, number] | null {
    const pairs: { a: number; b: number; span: number }[] = [];
    let first: [number, number] | null = null;
    for (const a of starts[0]) for (const b of starts[1]) {
        if (!lined(a, b)) continue;
        first ??= [a, b];
        const span = runFrom(at(a).m, at(b).m, up, periodicM);
        if (span > 0) pairs.push({ a, b, span });
    }
    pairs.sort((x, y) => x.span - y.span);
    for (const { a, b } of pairs) {
        const pa = at(a);
        if (meridianClear(loops, pa.theta, pa.m, at(b).m, up, periodicM, angTol)) return [a, b];
    }
    if (reseat && starts[0].length === 1 && starts[1].length === 1) {
        const p0 = at(starts[0][0]), m1 = at(starts[1][0]).m;
        // Outward from the near vertex's own θ, both ways round, in steps of a degree (that θ itself first where
        // nothing lines up there), to the first clear meridian; then a few steps further in, as a seam a step clear
        // of a hole touches it (ABC 0007 00079111).
        const N = RESEAT_STEPS, thetaAt = (j: number) => wrapPi(p0.theta + (j * 2 * Math.PI) / N);
        const memo = new Map<number, boolean>();
        const clearAt = (j: number) => {
            const k = ((j % N) + N) % N;
            if (!memo.has(k)) memo.set(k, meridianClear(loops, thetaAt(k), p0.m, m1, up, periodicM, angTol));
            return memo.get(k)!;
        };
        // Nothing lined up and either vertex's own meridian clear: the caller moves the other one there, as before.
        const p1 = at(starts[1][0]);
        if (!first && (clearAt(0) || meridianClear(loops, p1.theta, p0.m, m1, up, periodicM, angTol))) return null;
        let j0: number | null = null;
        for (let k = first ? 1 : 0; j0 === null && runFrom(p0.m, m1, up, periodicM) > 0 && k <= N / 2; k++) {
            for (const sign of [1, -1]) if (clearAt(sign * k)) { j0 = sign * k; break; }
        }
        if (j0 !== null) {
            let lo = j0, hi = j0;
            while (hi - lo < N - 1 && clearAt(hi + 1)) hi++;
            while (hi - lo < N - 1 && clearAt(lo - 1)) lo--;
            // A few steps into the run from the side found first, or its middle where it is narrower than that.
            const mid = (lo + hi) / 2, into = j0 >= 0 ? Math.min(j0 + RESEAT_MARGIN, mid) : Math.max(j0 - RESEAT_MARGIN, mid);
            const moved = reseat(thetaAt(hi - lo >= 2 * RESEAT_MARGIN ? into : mid));
            if (moved) return moved === true ? [starts[0][0], starts[1][0]] : moved;
            return first;
        }
    }
    return first;
}

/**
 * Whether the meridian at `theta` from `m0` to `m1` (toward larger `m`
 * when `up`, round the tube when `periodicM`) meets no loop's samples
 * between its ends: a seam there runs inside the face, through no hole.
 * @internal
 */
export function meridianClear(
    loops: readonly { samples: readonly (readonly BandSample[])[] }[],
    theta: number, m0: number, m1: number, up: boolean, periodicM: boolean, angTol: number,
): boolean {
    const span = runFrom(m0, m1, up, periodicM);
    if (!(span > 0)) return false;
    const inside = (m: number) => {
        const d = runFrom(m0, m, up, periodicM);
        return d > BAND_SEAM_END_REL * span && d < (1 - BAND_SEAM_END_REL) * span;
    };
    return !loops.some((l) => l.samples.some((run) => meets(run, theta, inside, angTol)));
}

/** The `θ` a blocked seam is looked for at, round the whole turn. */
const RESEAT_STEPS = 360;
/** How many steps into a clear run a moved seam goes, off the loop beside it. */
const RESEAT_MARGIN = 3;

/** How far the seam runs from `m0` to `m1` (toward larger `m` when `up`); not positive when it cannot. */
function runFrom(m0: number, m1: number, up: boolean, periodicM: boolean): number {
    const d = up ? m1 - m0 : m0 - m1;
    return periodicM ? wrap2Pi(d) : d;
}

/** Does the run of samples touch or cross the meridian at `theta` where `inside` holds? */
function meets(run: readonly BandSample[], theta: number, inside: (m: number) => boolean, angTol: number): boolean {
    for (let i = 0; i < run.length; i++) {
        const d0 = wrapPi(run[i].theta - theta);
        if (Math.abs(d0) <= angTol && inside(run[i].m)) return true;
        if (i + 1 === run.length) continue;
        const d1 = wrapPi(run[i + 1].theta - theta);
        // Across the meridian between two samples (not across the opposite one, where θ jumps by 2π).
        if (Math.abs(d0) > angTol && Math.abs(d1) > angTol && d0 > 0 !== d1 > 0 && Math.abs(d1 - d0) < Math.PI) {
            const m = run[i].m + ((run[i + 1].m - run[i].m) * d0) / (d0 - d1);
            if (inside(m)) return true;
        }
    }
    return false;
}
