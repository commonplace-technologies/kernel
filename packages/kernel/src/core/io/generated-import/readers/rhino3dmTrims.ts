/**
 * A Rhino face's trim curves, ready for the shell (decision
 * 2026-10-18, "Sew and trim", part 2): each trim's 2D curve as rational
 * cubic Béziers in the face's NURBS-form `(u, v)`, cut where the shell's
 * edges along it end, with the distance from the edge's 3D curve to the
 * surface's image of each piece measured and kept as its tolerance.
 *
 * This file holds the chain operations the STEP reader shares (cut,
 * deviation, shell trim). Reading a Rhino archive's trim table into
 * chains is host code, which only the Rhino reader uses, so
 * the kernel's STEP package carries no OpenNURBS reader.
 * @internal
 */

import {
    bezierPoint, bezierPointN, nurbsSurfacePoint, splitBezier, type ImportBezier, type ImportBezierN,
} from '../importNurbs';
import type { ImportNurbsSurface, ImportShellTrim, Vec3 } from '../ImportIR';
import { UNIT_ZERO } from '../../../math/tolerances/basis';
import { SHELL_CURVE_SEEDS } from '../../../math/tolerances/io';
import { hypot3 } from '../../../math/hypot';
import { maxOf } from '../../../lists';

const dist = (a: readonly number[], b: readonly number[]) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * A trim's curve: Bézier pieces in the NURBS form's `(u, v)` (`z = 0`), in the trim's direction.
 * @internal
 */
export type TrimChain = ImportBezier[];

/** Where along a chain: a piece and its parameter. */
interface ChainAt { k: number; t: number }

/** Samples per piece the nearest-point search starts from, at the least: four per point a piece holds on average (a thread's helix, one straight trim along a side, cut at its edge's 70 joints, ABC 00074548). */
const SEARCH = 24;

/**
 * Cut a chain where the surface's image of it passes nearest each of
 * `points` (in order along it): the chain's run between consecutive
 * points. `null` when a point is farther than `tol` from the image, or
 * the points do not come in order. `lengths` are the runs' own: a run of no
 * length on the image though its edge has one, within `tol` (an edge ending
 * in a hair past its surface's side, ABC 0007 00075507), takes that much of
 * the run beside it.
 * @internal
 */
export function cutChain(chain: TrimChain, s: ImportNurbsSurface, points: readonly Vec3[], tol: number, lengths?: readonly number[]): TrimChain[] | null {
    const S = (z: ImportBezier, t: number) => { const q = bezierPoint(z, t); return nurbsSurfacePoint(s, q[0], q[1]); };
    const ats: ChainAt[] = [];
    let from: ChainAt = { k: 0, t: 0 };
    const n = Math.max(SEARCH, Math.ceil((4 * points.length) / chain.length));
    // Each piece's samples on the surface, once: every point's search reads them.
    const on: Vec3[][] = [];
    const sampleAt = (k: number, i: number) => (on[k] ??= Array.from({ length: n + 1 }, (_, j) => S(chain[k], j / n)))[i];
    for (const p of points) {
        // The samples from the last point on, in order along the chain: the `j`th is piece `k`'s `i`th.
        let i0 = 0;
        while (i0 <= n && i0 / n < from.t) i0++;
        const first = n + 1 - i0, count = first + (chain.length - 1 - from.k) * (n + 1);
        if (count <= 0) return null;
        const sampleOf = (j: number): ChainAt => {
            const k = j < first ? from.k : from.k + 1 + Math.floor((j - first) / (n + 1)), i = j < first ? i0 + j : (j - first) % (n + 1);
            return { k, t: i / n };
        };
        const ds = new Float64Array(count);
        let jb = 0;
        for (let j = 0; j < count; j++) {
            const { k, t } = sampleOf(j);
            ds[j] = dist(sampleAt(k, Math.round(t * n)), p);
            if (ds[j] < ds[jb]) jb = j;
        }
        // Refined on its piece, and on the next (or the one before) when the sample is the joint between
        // them: the nearest point may lie just past it, closer than the next piece's first inner sample.
        const refine = (k: number, lo: number, hi: number): ChainAt => {
            for (let it = 0; it < 50; it++) {
                const m1 = lo + (hi - lo) * 0.381966, m2 = hi - (hi - lo) * 0.381966;
                if (dist(S(chain[k], m1), p) < dist(S(chain[k], m2), p)) hi = m2; else lo = m1;
            }
            return { k, t: (lo + hi) / 2 };
        };
        const near = (best: ChainAt): ChainAt => {
            const tries = [refine(best.k, Math.max(best.k === from.k ? from.t : 0, best.t - 1 / n), Math.min(1, best.t + 1 / n))];
            if (best.t === 1 && best.k + 1 < chain.length) tries.push(refine(best.k + 1, 0, 1 / n));
            if (best.t === 0 && best.k > from.k) tries.push(refine(best.k - 1, 1 - 1 / n, 1));
            return tries.reduce((a, b) => (dist(S(chain[b.k], b.t), p) < dist(S(chain[a.k], a.t), p) ? b : a));
        };
        const within = (x: ChainAt) => dist(S(chain[x.k], x.t), p) <= tol;
        // The nearest sample; where the chain's image comes back past the point (a thread's helix, a turn on,
        // ABC 00074548), the first nearest-in-its-neighborhood after the last point that is on it.
        let at: ChainAt | undefined = near(sampleOf(jb));
        if (!within(at)) {
            at = undefined;
            for (let j = 0; j < count && !at; j++) {
                if ((j > 0 && ds[j - 1] < ds[j]) || (j + 1 < count && ds[j + 1] < ds[j])) continue;
                const x = near(sampleOf(j));
                if (within(x)) at = x;
            }
        }
        if (!at) return null;
        ats.push(at);
        from = at;
    }
    // Cut each piece at its points, in order.
    const cuts = new Map<number, number[]>();
    for (const at of ats) { const l = cuts.get(at.k) ?? []; l.push(at.t); cuts.set(at.k, l); }
    const out: TrimChain[] = [];
    let cur: TrimChain = [];
    for (let k = 0; k < chain.length; k++) {
        let z: ImportBezier | null = chain[k], from = 0;
        for (const t of cuts.get(k) ?? []) {
            if (z) {
                const local = (t - from) / (1 - from);
                if (local >= 1 - UNIT_ZERO) { cur.push(z); z = null; from = 1; }
                else if (local > UNIT_ZERO) { const [a, b] = splitBezier(z, local); cur.push(a); z = b; from = t; }
            }
            out.push(cur);
            cur = [];
        }
        if (z) cur.push(z);
    }
    out.push(cur);
    out.forEach((c, i) => {
        const want = lengths?.[i] ?? 0;
        if (c.length || !(want > 0 && want <= tol)) return;
        // Of the next run's start, or of the last one's end.
        const next = out[i + 1]?.length ? out[i + 1] : null, beside = next ?? out[i - 1];
        if (!beside?.length) return;
        const z = next ? next[0] : beside[beside.length - 1], end = S(z, next ? 0 : 1);
        if (dist(S(z, next ? 1 : 0), end) <= 2 * want) return;
        let lo = 0, hi = 1;
        for (let it = 0; it < 50; it++) { const m = (lo + hi) / 2; if (dist(S(z, next ? m : 1 - m), end) < want) lo = m; else hi = m; }
        const [a, b] = splitBezier(z, next ? hi : 1 - hi);
        if (next) { c.push(a); next[0] = b; } else { beside[beside.length - 1] = a; c.push(b); }
    });
    if (out.some((c) => c.length === 0)) return null;
    return out;
}

/**
 * The distance between the surface's image of a chain and a 3D curve
 * (Bézier pieces, or a segment), both ways (a Hausdorff distance): each
 * of `n` samples a piece of either, against its nearest point of the
 * other, refined on it.
 * @internal
 */
export function chainDeviation(chain: TrimChain, s: ImportNurbsSurface, curve: readonly ImportBezierN[] | readonly [Vec3, Vec3], n = 16): number {
    const line = curve.length === 2 && Array.isArray(curve[0]) && typeof curve[0][0] === 'number';
    const curvePieces: ((t: number) => Vec3)[] = line
        ? [(t) => { const [a, b] = curve as readonly [Vec3, Vec3]; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }]
        : (curve as readonly ImportBezierN[]).map((z) => (t: number) => bezierPointN(z, t));
    const imagePieces = chain.map((z) => (t: number) => { const q = bezierPoint(z, t); return nurbsSurfacePoint(s, q[0], q[1]); });
    return Math.max(oneWay(imagePieces, curvePieces, n), oneWay(curvePieces, imagePieces, n));
}

/** The largest distance from a sample of `from` to its nearest point of `to`. */
function oneWay(from: ((t: number) => Vec3)[], to: ((t: number) => Vec3)[], n: number): number {
    const N = 32;
    // Each piece of `to` sampled once, with the longest step between its samples: no point of the piece is nearer
    // a point than its nearest sample less that step, so a piece whose nearest sample is farther than that from
    // the best found is passed by. Searched from the piece the last sample of `from` was nearest.
    const samples = to.map((f) => Array.from({ length: N + 1 }, (_, j) => f(j / N)));
    const step = samples.map((q) => maxOf(q.slice(1).map((x, j) => dist(x, q[j]))));
    const ds = new Float64Array(N + 1);
    let worst = 0, last = 0;
    for (const g of from) for (let i = 0; i <= n; i++) {
        const p = g(i / n);
        let bd = Infinity;
        const start = last;
        for (let r = 0; r < to.length && bd > worst; r++) {
            const k = (start + r) % to.length, f = to[k];
            let d0 = Infinity;
            for (let j = 0; j <= N; j++) { ds[j] = dist(samples[k][j], p); d0 = Math.min(d0, ds[j]); }
            if (d0 - step[k] >= bd) continue;
            if (d0 < bd) { bd = d0; last = k; }
            // Refined on the curve itself about each of the nearest few samples nearer than those beside them:
            // a piece that runs unevenly may pass nearest beside a sample that is not the nearest (ABC 00073209).
            const minima: number[] = [];
            for (let j = 0; j <= N; j++) if (!(ds[j - 1] < ds[j]) && !(ds[j + 1] < ds[j])) minima.push(j);
            minima.sort((a, b) => ds[a] - ds[b]);
            for (const bi of minima.slice(0, SHELL_CURVE_SEEDS)) {
                let lo = Math.max(0, (bi - 1) / N), hi = Math.min(1, (bi + 1) / N);
                for (let it = 0; it < 40; it++) {
                    const m1 = lo + (hi - lo) * 0.381966, m2 = hi - (hi - lo) * 0.381966;
                    if (dist(f(m1), p) < dist(f(m2), p)) hi = m2; else lo = m1;
                }
                const d = dist(f((lo + hi) / 2), p);
                if (d < bd) { bd = d; last = k; }
            }
        }
        // (Nearer than the worst already found, a sample cannot raise it: the search stops there.)
        worst = Math.max(worst, bd);
    }
    return worst;
}

/**
 * A chain as the IR's trim, its controls 2D.
 * @internal
 */
export function toShellTrim(chain: TrimChain, tolerance: number): ImportShellTrim {
    return {
        pieces: chain.map((z) => ({ controls: z.controls.map((q) => [q[0], q[1]]) as ImportShellTrim['pieces'][number]['controls'], weights: [...z.weights] as ImportShellTrim['pieces'][number]['weights'] })),
        tolerance,
    };
}

/**
 * The same trim the other way round, `u` and `v` exchanged when `transpose`.
 * @internal
 */
export function turnShellTrim(t: ImportShellTrim, transpose: boolean): ImportShellTrim {
    const sw = (q: [number, number]): [number, number] => (transpose ? [q[1], q[0]] : q);
    return {
        pieces: [...t.pieces].reverse().map((p) => ({
            controls: [sw(p.controls[3]), sw(p.controls[2]), sw(p.controls[1]), sw(p.controls[0])],
            weights: [p.weights[3], p.weights[2], p.weights[1], p.weights[0]],
        })),
        tolerance: t.tolerance,
    };
}
