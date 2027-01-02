/**
 * A trimmed face on a surface that closes on itself, cut along a
 * parameter line into faces on the two open halves of its surface: the
 * `(u, v)` half of the cut the `.3dm` shell makes of such a face
 * (`brepShell.ts`). An untrimmed closed face is cut there along the
 * middle of each closed direction (OpenCascade's
 * `ShapeUpgrade_ShapeDivideClosed`); a trimmed one has to have its trim
 * loops cut too, which is this.
 *
 * Everything is in the surface's NURBS-form `(u, v)`. The line `x = m`
 * (`x` is `u` for a cut across `u`, `v` for one across `v`) meets the
 * trims at crossings; each loop is parted there into arcs, each arc on
 * one side of the line; the arcs on a side, joined by runs of the line
 * between crossings, are that side's loops. The face lies to the left of
 * every trim (openNURBS), which says which runs of the line are inside
 * it. Nothing is fitted: a trim is cut at a crossing by de Casteljau, and
 * a run of the line is a straight trim along a parameter line, which the
 * surface carries exactly.
 * @internal
 */

import { bezierPoint, splitBezier, type ImportBezier } from '../importNurbs';
import type { TrimChain } from './rhino3dmTrims';
import { SEAM_CUT_CLEARANCE_REL } from '../../../math/tolerances/io';
import { hypot2 } from '../../../math/hypot';
import { pushAll } from '../../../lists';

/** A point of `(u, v)`. */
type UV = [number, number];

/**
 * Where a loop meets the cut line: its loop, trim and piece, the
 * parameter on the piece, and the point (on the line). A crossing of the
 * surface's own seam (`seam`, the domain's ends `lo` and `hi`, where a
 * loop that winds round the closed direction jumps across the domain) is
 * at the start of its piece (`t = 0`), its point the one on `lo`. A
 * crossing at a pole (`pole`; `loop` and `trim` are -1) is where the line
 * or the seam runs into a pole of the surface the face reaches: a loop
 * that winds once round the closed direction (a dome's rim) crosses each
 * line once, and the run inside the face goes on to the pole.
 * @internal
 */
export interface SeamCrossing { loop: number; trim: number; piece: number; t: number; uv: UV; seam?: boolean; pole?: boolean }

/**
 * A run of a cut face's loop, in the loop's direction:
 * - `trim`: trim `trim` of loop `loop` of the face, from crossing `from`
 *   (or the trim's own start, `null`) to crossing `to` (or its end);
 * - `cut`: the line from crossing `from` to crossing `to`;
 * - `pole`: along a pole of the surface, from pole crossing `from` to pole
 *   crossing `to` (a singular trim, along no edge).
 * @internal
 */
export type SeamPart =
    | { kind: 'trim'; loop: number; trim: number; from: number | null; to: number | null; chain: TrimChain }
    | { kind: 'cut'; from: number; to: number; chain: TrimChain }
    | { kind: 'pole'; from: number; to: number; chain: TrimChain };

/**
 * One face of the cut: the side of the line it is on (0 below `m`, 1
 * above), its loops, the outer one first.
 * @internal
 */
export interface SeamCutFace { side: 0 | 1; loops: SeamPart[][] }

/**
 * The closed direction cut across, `-` before it for a face whose loops run
 * clockwise in `(u, v)` (a STEP face turned over against its surface, its
 * loops read in the face's own sense): its frame is mirrored along the
 * line, so its outer loops wind as a face's do.
 * @internal
 */
export type SeamDir = 'u' | 'v' | '-u' | '-v';

/** `(u, v)` → the frame the cut is made in: `x` across the line, `y` along it, a rotation (so left stays left), mirrored along the line for a `-` direction. */
const toFrame = (dir: SeamDir, p: readonly number[]): UV => {
    const q: UV = dir === 'u' || dir === '-u' ? [p[0], p[1]] : [p[1], -p[0]];
    return dir[0] === '-' ? [q[0], -q[1]] : q;
};
const fromFrame = (dir: SeamDir, p: UV): UV => {
    const q: UV = dir[0] === '-' ? [p[0], -p[1]] : p;
    return dir === 'u' || dir === '-u' ? q : [-q[1], q[0]];
};

/** How far across the seam line (the sine of the angle) a trim must meet it for a run along it to be seated. */
const SEAT_CORNER = 0.5;

/** Samples per piece the crossings are looked for between. */
const SCAN = 64;

/**
 * The crossings of one Bézier piece with `x = m` (in increasing `t`), or `null` when the line grazes it or passes
 * through one of its ends. `short` for pieces shorter than {@link SCAN} clearances: there the samples either side of
 * a clean crossing are near the line as well, and only one where the piece turns back is a graze.
 */
function pieceCrossings(z: ImportBezier, dir: SeamDir, m: number, clear: number, short: boolean): { t: number; rising: boolean }[] | null {
    const x = (t: number) => toFrame(dir, bezierPoint(z, t))[0] - m;
    const f = Array.from({ length: SCAN + 1 }, (_, i) => x(i / SCAN));
    if (Math.abs(f[0]) <= clear || Math.abs(f[SCAN]) <= clear) return null;
    const above = (y: number) => y >= 0;
    // Near the line at a sample without crossing it there: a graze, or two crossings too close to part.
    const turns = (i: number) => above(f[i]) !== above(f[i - 1]) || (Math.abs(f[i]) <= Math.abs(f[i - 1]) && Math.abs(f[i]) <= Math.abs(f[i + 1]));
    for (let i = 1; i < SCAN; i++) if (Math.abs(f[i]) <= clear && above(f[i - 1]) === above(f[i + 1]) && (!short || turns(i))) return null;
    const out: { t: number; rising: boolean }[] = [];
    for (let i = 0; i < SCAN; i++) {
        if (above(f[i]) === above(f[i + 1])) continue;
        let lo = i / SCAN, hi = (i + 1) / SCAN;
        for (let it = 0; it < 60; it++) {
            const mid = (lo + hi) / 2;
            if (above(x(mid)) === above(f[i])) lo = mid; else hi = mid;
        }
        out.push({ t: (lo + hi) / 2, rising: !above(f[i]) });
    }
    return out;
}

/**
 * The loops with each piece that lies along the seam put on the side of it
 * the face is on. A face lies to the left of its trims, so a piece running
 * up the seam at `lo` has the face beyond `hi` (round the seam) and is put
 * on `hi`; one running down it at `hi` is put on `lo`. A trim's pcurve on
 * the wrong side moved the loop's jump across the seam from where the loop
 * leaves the seam to where it meets it: the seam's run then lay along that
 * trim, doubling it, and the face on the other side was a strip of no width
 * along it (ABC 00066670: a cylinder's NURBS form seamed at a flat's corner,
 * the flat's side edge on the seam). A piece with another beside it on the
 * other line is left where it is: the two are a face's own seam, run up one
 * line and down the other, and on the wrong sides only in the wrong frame
 * (ABC 00069314).
 */
function seatedOnSeam(loops: readonly TrimChain[][], dir: SeamDir, seam: { lo: number; hi: number }, clear: number): TrimChain[][] {
    const span = seam.hi - seam.lo;
    const frame = (z: ImportBezier) => z.controls.map((c) => toFrame(dir, c));
    const on = (p: UV[], x: number) => p.every((q) => Math.abs(q[0] - x) <= clear);
    // The y-runs of the pieces on each seam line: a piece with one beside it on the other line (a face's own seam,
    // run up one line and down the other) is where it should be, or the frame is the wrong one, and is left.
    const runs = (x: number) => loops.flat(2).map(frame).filter((p) => on(p, x)).map((p) => [Math.min(p[0][1], p[3][1]), Math.max(p[0][1], p[3][1])]);
    const lineRuns = [runs(seam.lo), runs(seam.hi)];
    const beside = (p: UV[], k: 0 | 1) => {
        const a = Math.min(p[0][1], p[3][1]), b = Math.max(p[0][1], p[3][1]);
        return lineRuns[k].some(([c, d]) => Math.min(b, d) - Math.max(a, c) > clear);
    };
    /** The shift that seats a piece, 0 where it stays: up the line at `lo` to `hi`, down it at `hi` to `lo`. */
    const shiftOf = (p: UV[]) => {
        const up = p[3][1] > p[0][1];
        // A piece of no length along the line (a hair) has no side to be on.
        if (Math.abs(p[3][1] - p[0][1]) <= clear) return 0;
        return on(p, seam.lo) && up && !beside(p, 1) ? span : on(p, seam.hi) && !up && !beside(p, 0) ? -span : 0;
    };
    /** Whether a piece's end (`end`) leaves the line across it: its tangent there more across than along. */
    const across = (p: UV[], end: boolean) => {
        const [a, b] = end ? [p[2], p[3]] : [p[1], p[0]];
        const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
        return dx > SEAT_CORNER * hypot2(dx, dy);
    };
    return loops.map((l) => {
        const at = l.flatMap((chain, ti) => chain.map((z, k) => ({ ti, k, p: frame(z) })));
        const shift = at.map(({ p }) => shiftOf(p));
        const n = at.length;
        // A run of pieces to seat is seated whole, and only where the loop meets and leaves the line at a corner:
        // a trim that comes onto the seam along it (a thread's flank, ABC 00069149) has the face on both sides
        // of the seam along that approach, and is left as it came in.
        const keep = new Array<boolean>(n).fill(false);
        for (let i = 0; i < n; i++) {
            if (shift[i] === 0 || shift[(i + n - 1) % n] === shift[i]) continue;
            let j = i;
            while (shift[(j + 1) % n] === shift[i] && (j + 1) % n !== i) j = (j + 1) % n;
            const before = at[(i + n - 1) % n].p, after = at[(j + 1) % n].p;
            if (shift[(i + n - 1) % n] === 0 && shift[(j + 1) % n] === 0 && across(before, true) && across(after, false)) {
                for (let k = i; ; k = (k + 1) % n) { keep[k] = true; if (k === j) break; }
            }
        }
        const out = l.map((chain) => chain.slice());
        at.forEach(({ ti, k }, i) => {
            if (!keep[i]) return;
            const [du, dv] = fromFrame(dir, [shift[i], 0]);
            const z = l[ti][k];
            out[ti][k] = { ...z, controls: z.controls.map((c) => [c[0] + du, c[1] + dv, c[2]]) as ImportBezier['controls'] };
        });
        return out;
    });
}

/** Points along a chain, for areas and containment. */
function chainPoints(chain: TrimChain, dir: SeamDir, n = 8): UV[] {
    const out: UV[] = [];
    for (const z of chain) for (let i = 0; i < n; i++) out.push(toFrame(dir, bezierPoint(z, i / n)));
    return out;
}

function polygonArea(p: readonly UV[]): number {
    let a = 0;
    for (let i = 0; i < p.length; i++) {
        const q = p[i], r = p[(i + 1) % p.length];
        a += q[0] * r[1] - r[0] * q[1];
    }
    return a / 2;
}

function inPolygon(x: number, y: number, p: readonly UV[]): boolean {
    let inside = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
        const [xi, yi] = p[i], [xj, yj] = p[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/**
 * Whether `q` lies within `d` of a side of the closed polygon `p`, with `y`
 * read `sy` times as long as `x` (a clearance `d` in `x` is `d / sy` in `y`).
 */
function nearPolygon(q: UV, p: readonly UV[], d: number, sy = 1): boolean {
    const qx = q[0], qy = q[1] * sy;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
        const ax = p[j][0], ay = p[j][1] * sy, ex = p[i][0] - ax, ey = p[i][1] * sy - ay, ee = ex * ex + ey * ey;
        const t = ee > 0 ? Math.min(1, Math.max(0, ((qx - ax) * ex + (qy - ay) * ey) / ee)) : 0;
        if (hypot2(qx - ax - t * ex, qy - ay - t * ey) <= d) return true;
    }
    return false;
}

/**
 * A traced loop with each run along a pole that a `pole` part joins (the
 * part and the loop's trims beside it on the pole) made one `pole` part,
 * from the run's first point to its last: the loop meets the pole once.
 */
function poleRuns(parts: SeamPart[], poleYs: readonly number[], dir: SeamDir, clear: number): SeamPart[] {
    if (!parts.some((p) => p.kind === 'pole')) return parts;
    const onPole = (p: SeamPart) => p.kind === 'pole' || (p.kind === 'trim' && poleYs.some((y) => p.chain.every((z) => z.controls.every((c) => Math.abs(toFrame(dir, c)[1] - y) <= clear))));
    // Start where a run along the pole does not go on round the loop's end.
    const s0 = parts.findIndex((p, i) => !onPole(p) && onPole(parts[(i + 1) % parts.length]));
    if (s0 < 0) return parts;
    const rot = [...parts.slice(s0 + 1), ...parts.slice(0, s0 + 1)];
    const out: SeamPart[] = [];
    for (let i = 0; i < rot.length;) {
        if (!onPole(rot[i])) { out.push(rot[i++]); continue; }
        let j = i;
        while (j < rot.length && onPole(rot[j])) j++;
        const run = rot.slice(i, j), pole = run.find((p) => p.kind === 'pole');
        if (!pole || pole.kind !== 'pole') pushAll(out, run);
        else {
            const a = run[0].chain[0].controls[0], last = run[run.length - 1].chain, zl = last[last.length - 1];
            const b = zl.controls[zl.controls.length - 1];
            out.push({ kind: 'pole', from: pole.from, to: pole.to, chain: lineChain([a[0], a[1]], [b[0], b[1]]) });
        }
        i = j;
    }
    return out;
}

/** A straight trim from `a` to `b` (`(u, v)`), as one cubic Bézier. */
function lineChain(a: UV, b: UV): TrimChain {
    const at = (f: number): [number, number, number] => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, 0];
    return [{ controls: [at(0), at(1 / 3), at(2 / 3), at(1)], weights: [1, 1, 1, 1] }];
}

/** The pieces of `chain` between `(k0, t0)` and `(k1, t1)` (piece and parameter), in order. */
function subChain(chain: TrimChain, k0: number, t0: number, k1: number, t1: number): TrimChain {
    const out: TrimChain = [];
    for (let k = k0; k <= k1; k++) {
        let z = chain[k];
        const a = k === k0 ? t0 : 0, b = k === k1 ? t1 : 1;
        // Up to the start of a piece (a seam crossing): none of it.
        if (b <= 0) continue;
        if (b < 1) z = splitBezier(z, b)[0];
        if (a > 0) z = splitBezier(z, a / b)[1];
        out.push(z);
    }
    return out;
}

/**
 * Cut a trimmed face's loops along `x = m`. `loops` are the face's trims'
 * chains per loop, in Rhino's order and orientation. `null` when the line
 * grazes a trim or passes through a trim's end (choose another `m`, see
 * {@link chooseSeamCut}), when the crossings do not pair into runs inside
 * the face, or when a side's loops do not make faces with one outer loop
 * each. `poles` are the parameters along the line (`v` for a cut across
 * `u`) of the surface's poles: where a loop winds once round the closed
 * direction, the line and the seam each run from their crossing on to the
 * pole the face reaches, and each side's face runs along the pole between
 * them. `seat`: pieces lying on the seam are first seated on the side of it
 * the face is on ({@link seatedOnSeam}), for a frame known to read the face. `short` as for {@link pieceCrossings}.
 * @internal
 */
export function cutTrimLoops(
    loops: readonly TrimChain[][], dir: SeamDir, m: number, clear: number, seam?: { lo: number; hi: number }, poles: readonly number[] = [], seat = false, short = false,
): { crossings: SeamCrossing[]; faces: SeamCutFace[] } | null {
    if (seam && seat) loops = seatedOnSeam(loops, dir, seam, clear);
    const crossings: SeamCrossing[] = [];
    const rising: boolean[] = [];
    for (let li = 0; li < loops.length; li++) for (let ti = 0; ti < loops[li].length; ti++) {
        const chain = loops[li][ti];
        for (let k = 0; k < chain.length; k++) {
            const c = pieceCrossings(chain[k], dir, m, clear, short);
            if (!c) return null;
            for (const x of c) {
                const p = toFrame(dir, bezierPoint(chain[k], x.t));
                crossings.push({ loop: li, trim: ti, piece: k, t: x.t, uv: fromFrame(dir, [m, p[1]]) });
                rising.push(x.rising);
            }
        }
    }
    // The seam: where a loop's next piece starts at the other end of the
    // domain from where its last one ended (a trim with no pcurve of its own
    // carried round a closed surface, or two trims meeting there). Running
    // from `hi` on into `lo` is a rising crossing, as at the line.
    if (seam) {
        const xLo = seam.lo, half = (seam.hi - seam.lo) / 2;
        for (let li = 0; li < loops.length; li++) {
            const at = loops[li].flatMap((chain, ti) => chain.map((z, k) => ({ ti, k, z })));
            for (let i = 0; i < at.length; i++) {
                const a = at[i], b = at[(i + 1) % at.length];
                const xa = toFrame(dir, bezierPoint(a.z, 1))[0], xb = toFrame(dir, bezierPoint(b.z, 0))[0];
                if (Math.abs(xa - xb) <= half) continue;
                const y = toFrame(dir, bezierPoint(b.z, 0))[1];
                crossings.push({ loop: li, trim: b.ti, piece: b.k, t: 0, uv: fromFrame(dir, [xLo, y]), seam: true });
                rising.push(xa > xb);
            }
        }
    }
    const isSeam = (i: number) => crossings[i].seam === true;
    // Where the face reaches past the last crossing at an end of the line and of the seam, it runs on to a pole of
    // the surface there, a crossing added at the pole: a loop that winds round the closed direction (a dome's rim)
    // crosses each once and the face reaches one end; a loop the face lies outside of on a surface with a pole at
    // each end (ABC 00070288: a spindle less a patch across its seam) the face reaches both, and a line the loop
    // does not cross runs inside the face from pole to pole. Where that last crossing is on the pole itself (the
    // loop runs along the pole there, ABC 00072586), the line meets the face at the pole alone: no run of it is
    // cut, and the crossing pairs with none.
    const lineOrder = (onSeam: boolean) => crossings.map((_, i) => i).filter((i) => isSeam(i) === onSeam)
        .sort((a, b) => toFrame(dir, crossings[a].uv)[1] - toFrame(dir, crossings[b].uv)[1]);
    const poleAt: { i: number; bottom: boolean }[] = [];
    const touch = new Set<number>();
    if (seam && poles.length) {
        // The ends each line's face reaches: below a falling first crossing, above a rising last one.
        const reach = [false, true].map((onSeam) => {
            const order = lineOrder(onSeam);
            return order.length ? { bottom: !rising[order[0]], top: rising[order[order.length - 1]] } : null;
        });
        // A pole is one point: the line and the seam reach it alike, one without crossings as the other does.
        const both = reach[0] ?? reach[1];
        if (both && reach[0] && reach[1] && (reach[0].bottom !== reach[1].bottom || reach[0].top !== reach[1].top)) return null;
        for (const onSeam of both ? [false, true] : []) {
            const order = lineOrder(onSeam), x = onSeam ? seam.lo : m;
            const ys = poles.map((p) => ({ q: (dir === 'u' || dir === '-u' ? [x, p] : [p, x]) as UV })).map((r) => ({ ...r, y: toFrame(dir, r.q)[1] }));
            for (const bottom of [true, false]) {
                if (!(bottom ? both!.bottom : both!.top)) continue;
                const last = order.length ? order[bottom ? 0 : order.length - 1] : undefined;
                const end = last === undefined ? (bottom ? Infinity : -Infinity) : toFrame(dir, crossings[last].uv)[1];
                if (last !== undefined && ys.some((r) => Math.abs(r.y - end) <= clear)) {
                    touch.add(last);
                    poleAt.push({ i: last, bottom });
                    continue;
                }
                const past = ys.filter((r) => (bottom ? r.y < end - clear : r.y > end + clear)).sort((a, b) => (bottom ? a.y - b.y : b.y - a.y))[0];
                if (!past) return null;
                poleAt.push({ i: crossings.push({ loop: -1, trim: -1, piece: 0, t: 0, uv: past.q, seam: onSeam || undefined, pole: true }) - 1, bottom });
                rising.push(bottom);
            }
        }
    }
    // Along each line, the face lies above a rising crossing (to the left of
    // a trim running in +x) and below a falling one: the runs inside it go
    // from each rising crossing up to the falling one after it.
    const partner = new Map<number, number>();
    for (const onSeam of [false, true]) {
        const order = lineOrder(onSeam).filter((i) => !touch.has(i));
        for (let i = 0; i < order.length; i += 2) {
            const a = order[i], b = order[i + 1];
            if (b === undefined || !rising[a] || rising[b]) return null;
            partner.set(a, b);
            partner.set(b, a);
        }
    }
    /** A crossing's point on a side: a seam crossing is on `lo` below the line, on `hi` above it. */
    const pointOn = (i: number, side: 0 | 1): UV => {
        const c = crossings[i];
        if (!c.seam || side === 0 || !seam) return c.uv;
        return fromFrame(dir, [seam.hi, toFrame(dir, c.uv)[1]]);
    };

    // Each loop parted into arcs at its crossings, in loop order.
    type Arc = { side: 0 | 1; from: number; to: number; parts: SeamPart[] };
    const arcs: Arc[] = [];
    const whole: { loop: number; side: 0 | 1 }[] = [];
    for (let li = 0; li < loops.length; li++) {
        const loop = loops[li];
        const own = crossings.map((c, i) => ({ c, i })).filter((x) => x.c.loop === li)
            .sort((a, b) => a.c.trim - b.c.trim || a.c.piece - b.c.piece || a.c.t - b.c.t);
        if (own.length === 0) {
            const p = toFrame(dir, bezierPoint(loop[0][0], 0.5));
            whole.push({ loop: li, side: p[0] < m ? 0 : 1 });
            continue;
        }
        for (let j = 0; j < own.length; j++) {
            const a = own[j].c, b = own[(j + 1) % own.length].c;
            const ai = own[j].i, bi = own[(j + 1) % own.length].i;
            // The trim boundaries the arc passes: all of them back to `a` when it is the loop's last arc and ends in the trim it starts in.
            let steps = (b.trim - a.trim + loop.length) % loop.length;
            if (steps === 0 && j === own.length - 1) steps = loop.length;
            const parts: SeamPart[] = [];
            if (steps === 0) {
                parts.push({ kind: 'trim', loop: li, trim: a.trim, from: ai, to: bi, chain: subChain(loop[a.trim], a.piece, a.t, b.piece, b.t) });
            } else {
                const first = loop[a.trim];
                parts.push({ kind: 'trim', loop: li, trim: a.trim, from: ai, to: null, chain: subChain(first, a.piece, a.t, first.length - 1, 1) });
                for (let s = 1; s < steps; s++) {
                    const ti = (a.trim + s) % loop.length;
                    parts.push({ kind: 'trim', loop: li, trim: ti, from: null, to: null, chain: loop[ti] });
                }
                parts.push({ kind: 'trim', loop: li, trim: b.trim, from: null, to: bi, chain: subChain(loop[b.trim], 0, 0, b.piece, b.t) });
            }
            // Up to a seam crossing at a trim's start: none of that trim.
            const kept = parts.filter((p) => p.chain.length > 0);
            if (!kept.length) return null;
            // Its side: where its middle trim's middle lies.
            const mid = kept[Math.floor(kept.length / 2)].chain;
            const q = toFrame(dir, bezierPoint(mid[Math.floor(mid.length / 2)], 0.5));
            arcs.push({ side: q[0] < m ? 0 : 1, from: ai, to: bi, parts: kept });
        }
    }
    // An arc runs from the side it leaves; below the line it must end where the trim rises across it, above where it falls
    // (across the seam the other way: below the line, it leaves through `lo` falling).
    for (const a of arcs) if (rising[a.to] !== ((a.side === 0) !== isSeam(a.to))) return null;
    // Along each pole the face reaches, on each side between the line and the seam: with the pole at the bottom,
    // from the seam's crossing to the line's below the line, from the line's to the seam's above it; at the top the
    // other way.
    for (const bottom of [true, false]) {
        const at = poleAt.filter((p) => p.bottom === bottom);
        if (!at.length) continue;
        if (at.length !== 2) return null;
        const [onLine, onSeam] = at[0].i === at[1].i ? [] : isSeam(at[0].i) ? [at[1].i, at[0].i] : [at[0].i, at[1].i];
        if (onLine === undefined || onSeam === undefined) return null;
        for (const side of [0, 1] as const) {
            const [from, to] = (side === 0) === bottom ? [onSeam, onLine] : [onLine, onSeam];
            arcs.push({ side, from, to, parts: [{ kind: 'pole', from, to, chain: lineChain(pointOn(from, side), pointOn(to, side)) }] });
        }
    }

    // Each side's loops: an arc, the run of the line from its end to that
    // crossing's partner, the arc that starts there, … until back. From a
    // crossing that pairs with none (on the pole), the next arc on its side.
    const key = (i: number, side: 0 | 1) => `${i}:${side}`;
    const startsAt = new Map<string, Arc>();
    for (const a of arcs) startsAt.set(key(a.from, a.side), a);
    const traced: { side: 0 | 1; parts: SeamPart[] }[] = [];
    const used = new Set<Arc>();
    for (const a0 of arcs) {
        if (used.has(a0)) continue;
        const parts: SeamPart[] = [];
        let a: Arc | undefined = a0;
        for (let guard = 0; a && !used.has(a) && guard <= arcs.length; guard++) {
            if (a.side !== a0.side) return null;
            used.add(a);
            pushAll(parts, a.parts);
            const p = partner.get(a.to);
            if (p === undefined && !touch.has(a.to)) return null;
            if (p !== undefined) parts.push({ kind: 'cut', from: a.to, to: p, chain: lineChain(pointOn(a.to, a.side), pointOn(p, a.side)) });
            a = startsAt.get(key(p ?? a.to, a.side));
        }
        if (a !== a0) return null;
        traced.push({ side: a0.side, parts: poleRuns(parts, poles.map((p) => toFrame(dir, dir === 'u' || dir === '-u' ? [m, p] : [p, m])[1]), dir, clear) });
    }

    // Outer loops and holes, by the sign of their area; each hole in the outer loop of its side around it.
    const rings = [
        ...traced.map((t) => ({ side: t.side, parts: t.parts })),
        ...whole.map((w) => ({ side: w.side, parts: loops[w.loop].map((chain, ti): SeamPart => ({ kind: 'trim', loop: w.loop, trim: ti, from: null, to: null, chain })) })),
    ].map((r) => {
        const poly = r.parts.flatMap((p) => chainPoints(p.chain, dir));
        return { ...r, poly, area: polygonArea(poly) };
    });
    const outers = rings.filter((r) => r.area > 0);
    // `clear` is relative to the span along the line's normal (`x`); across it (`y`) the face may be far narrower
    // (ABC 00077468: a band 4 round and 0.035 across, a hole 3.6e-5 from its outline), so there the clearance is
    // the same fraction of the face's own extent.
    const extent = (k: 0 | 1) => {
        let lo = Infinity, hi = -Infinity;
        for (const r of rings) for (const p of r.poly) { lo = Math.min(lo, p[k]); hi = Math.max(hi, p[k]); }
        return hi - lo;
    };
    const xSpan = seam ? seam.hi - seam.lo : extent(0), ySpan = extent(1);
    const sy = xSpan > 0 && ySpan > 0 ? xSpan / ySpan : 1;
    const faces: SeamCutFace[] = outers.map((o) => ({ side: o.side, loops: [o.parts] }));
    for (const h of rings.filter((r) => !(r.area > 0))) {
        // Inside an outer loop when most of its points are. One that comes within the clearance of that loop touches
        // the outline (at the seam, ABC 00067460): the face would be pinched there, which the kernel refuses, so the
        // cut is refused (another one, or the face's own seam let go, is tried). Read by one point, a hole
        // touching it was inside or out by which way the ray left that point.
        const within = (o: (typeof outers)[number]) => 2 * h.poly.filter(([x, y]) => inPolygon(x, y, o.poly)).length > h.poly.length;
        const around = outers.map((o, i) => ({ o, i })).filter(({ o }) => o.side === h.side && within(o))
            .sort((a, b) => a.o.area - b.o.area)[0];
        if (!around || h.poly.some((p) => nearPolygon(p, around.o.poly, clear, sy))) return null;
        faces[around.i].loops.push(h.parts);
    }
    return { crossings, faces };
}

/**
 * Where to cut a closed direction `[lo, hi]` of a trimmed face, and the
 * cut: the first of `preferred`, the middle and points either side of it
 * where the line crosses the trims cleanly (see {@link cutTrimLoops}),
 * then nearer the seam (a dome whose rim touches its pole along the middle
 * of the closed direction is cut where it does not, ABC 00072586), then
 * midway across each gap between the loops; `null` when none does. `poles` and `seat` as for {@link cutTrimLoops}.
 * @internal
 */
export function chooseSeamCut(
    loops: readonly TrimChain[][], dir: SeamDir, lo: number, hi: number, preferred: number, poles: readonly number[] = [], seat = false,
): { m: number; crossings: SeamCrossing[]; faces: SeamCutFace[] } | null {
    const span = hi - lo;
    const clear = SEAM_CUT_CLEARANCE_REL * span;
    const tries = [preferred, ...[0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7, 0.25, 0.75, 0.2, 0.8, 0.15, 0.85, 0.1, 0.9].map((f) => lo + span * f)];
    // Then between the loops, where the line crosses none but the outline (ABC 0007 00071608: three wide slots round
    // a tube, the gaps between them narrower than the steps above).
    const reach = loops.map((l) => {
        let a = Infinity, b = -Infinity;
        for (const c of l) for (const p of chainPoints(c, dir)) { a = Math.min(a, p[0]); b = Math.max(b, p[0]); }
        return [a, b];
    }).filter(([a, b]) => b - a < span - 2 * clear).sort((a, b) => a[0] - b[0]);
    for (let i = 0, end = -Infinity; i < reach.length; i++) {
        if (reach[i][0] > end && end > -Infinity) tries.push((end + reach[i][0]) / 2);
        end = Math.max(end, reach[i][1]);
    }
    // A line with no sample near it first; where none is (a rim in hundreds of short pieces round a thin wall, ABC
    // 0007 00072172), one that crosses cleanly between them.
    for (const short of [false, true]) for (const m of tries) {
        if (!(m > lo + clear && m < hi - clear)) continue;
        const r = cutTrimLoops(loops, dir, m, clear, { lo, hi }, poles, seat, short);
        if (r) return { m, ...r };
    }
    return null;
}
