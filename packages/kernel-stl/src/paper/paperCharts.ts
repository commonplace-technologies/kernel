/**
 * Charts: the mesh split into few patches that each lie within
 * `gap` of one plane, cylinder or cone (`paperSurface.ts`), so each patch
 * can be one exact developable part. After D-Charts (Julius, Kraevoy and
 * Sheffer, 2005), grown bottom up as in hierarchical face clustering
 * (Garland, Willmott and Heckbert, 2001):
 *
 * 1. Seed small compact clusters inside each sharp-edge region.
 * 2. Repeatedly merge the pair of neighboring clusters whose union fits a
 *    developable with the smallest gap, while that gap is within `gap`.
 *
 * 3. Dissolve charts, smallest first: hand each triangle to a neighboring
 *    chart whose developable it lies near, and keep the move only when
 *    every receiving chart, refit, is still within `gap`.
 *
 * Clusters never merge across a sharp or open edge.
 */
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import { APPROXIMATION_REL } from '@commonplace-technologies/kernel/step-support';
import { liesFlat } from './paperDevelop';
import { distanceTo, fitDevelopable, misfacing, type Developable, type Fit, type Patch } from './paperSurface';
import { holdToGap, MEASURE_SHARE, triangleGap } from './paperMeasure';
import { triNormal, vtx, type MeshTopology } from './paperMesh';
import type { Regions } from './paperMesh';
import type { V3 } from '../stlMath';

/** @internal */
export interface Charts extends Regions {
    /** Each chart's developable and its gap. */
    fits: Fit[];
}

/** @internal */
export interface ChartOptions {
    /** Largest distance from a chart's vertices to its developable, model units. */
    gap: number;
    /** Triangles per seed cluster. Default: enough for about 3000 seeds, at least 8. */
    seedSize?: number;
    /** Most vertices a fit reads; larger clusters are sampled evenly. Default 1500. */
    maxSample?: number;
    /** Largest share of a chart's area that may face away from its surface's normal. Default 1 (off): `liesFlat` catches charts that fold. */
    misfacing?: number;
    /** Passes of the border smoothing. Default 6; 0 skips it. */
    smoothPasses?: number;
    /** Passes of the dissolve step. Default 4; 0 skips it. */
    dissolvePasses?: number;
    /**
     * Per half-edge, 0 to 1: how much a seam is wanted there (a crease the caller marks). Seeds do not
     * cross such edges, and two clusters whose shared border follows them merge after every other pair.
     */
    crease?: Float64Array;
    /** The kinds of surface a chart may be. Default all three. */
    kinds?: readonly Developable['kind'][];
}

type Entry = [number, number, number, number, number];
/** Cost first; at equal cost the smaller union, then the lower pair, so the order never depends on the heap's layout. */
const precedes = (x: Entry, y: Entry): boolean =>
    x[0] !== y[0] ? x[0] < y[0] : x[4] !== y[4] ? x[4] < y[4] : x[1] !== y[1] ? x[1] < y[1] : x[2] < y[2];
/** A min-heap of [cost, a, b, stamp, union size]. */
class Heap {
    private a: Entry[] = [];
    get size(): number { return this.a.length; }
    push(x: Entry): void {
        const a = this.a; a.push(x);
        let i = a.length - 1;
        while (i > 0) { const p = (i - 1) >> 1; if (!precedes(a[i], a[p])) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
    }
    pop(): Entry {
        const a = this.a, top = a[0], last = a.pop()!;
        if (a.length) {
            a[0] = last;
            for (let i = 0; ;) {
                const l = 2 * i + 1, r = l + 1; let m = i;
                if (l < a.length && precedes(a[l], a[m])) m = l;
                if (r < a.length && precedes(a[r], a[m])) m = r;
                if (m === i) break;
                [a[m], a[i]] = [a[i], a[m]]; i = m;
            }
        }
        return top;
    }
}

/** @internal */
export function developableCharts(top: MeshTopology, sharp: Regions, opts: ChartOptions): Charts {
    const nT = top.nT, m = top.mesh;
    const seedSize = opts.seedSize ?? Math.max(1, Math.ceil(nT / 3000));
    const maxSample = opts.maxSample ?? 1500;
    const neighborsOf = (t: number): number[] => {
        const out: number[] = [];
        for (let k = 0; k < 3; k++) { const tw = top.twin[3 * t + k]; if (tw >= 0) out.push(Math.floor(tw / 3)); }
        return out;
    };

    // Seeds stay within 60° of their first triangle's normal, so none wraps a thin edge.
    const facing = (a: number, b: number): number =>
        top.normal[3 * a] * top.normal[3 * b] + top.normal[3 * a + 1] * top.normal[3 * b + 1] + top.normal[3 * a + 2] * top.normal[3 * b + 2];
    // 1. Seeds: breadth-first patches of about seedSize triangles, each within one sharp region.
    const of = new Int32Array(nT).fill(-1);
    let count = 0;
    for (let s = 0; s < nT; s++) {
        if (of[s] >= 0) continue;
        const queue = [s]; of[s] = count;
        let size = 1;
        for (let qi = 0; qi < queue.length && size < seedSize; qi++) {
            for (const u of neighborsOf(queue[qi])) {
                if (of[u] >= 0 || sharp.of[u] !== sharp.of[s] || size >= seedSize || facing(u, s) < 0.5) continue;
                if (opts.crease && [0, 1, 2].some((k) => Math.floor(top.twin[3 * queue[qi] + k] / 3) === u && opts.crease![3 * queue[qi] + k] > 0.3)) continue;
                of[u] = count; queue.push(u); size++;
            }
        }
        count++;
    }
    // Fold seeds of one or two triangles into a neighbor in the same sharp region, so fits are not degenerate.
    const tris: number[][] = Array.from({ length: count }, () => []);
    for (let t = 0; t < nT; t++) tris[of[t]].push(t);
    for (let c = 0; c < count && seedSize > 2; c++) {
        if (tris[c].length > 2) continue;
        let to = -1;
        for (const t of tris[c]) for (const u of neighborsOf(t)) if (of[u] !== c && sharp.of[u] === sharp.of[t]) to = of[u];
        if (to < 0) continue;
        for (const t of tris[c]) { of[t] = to; tris[to].push(t); }
        tris[c] = [];
    }

    // 2. Merge greedily by the union's gap.
    const alive = tris.map((t) => t.length > 0);
    const stamp = new Int32Array(count);
    const patchOf = (ts: number[], limit = maxSample): Patch => {
        const seen = new Set<number>();
        for (const t of ts) for (let k = 0; k < 3; k++) seen.add(m.tri[3 * t + k]);
        let vs = [...seen];
        if (vs.length > limit) { const step = vs.length / limit; vs = Array.from({ length: limit }, (_, i) => vs[Math.floor(i * step)]); }
        let sample = ts;
        if (ts.length > limit) { const step = ts.length / limit; sample = Array.from({ length: limit }, (_, i) => ts[Math.floor(i * step)]); }
        return {
            points: vs.map((v) => vtx(m, v)),
            normals: sample.map((t) => triNormal(top, t)),
            centroids: sample.map((t): V3 => {
                const a = vtx(m, m.tri[3 * t]), b = vtx(m, m.tri[3 * t + 1]), c = vtx(m, m.tri[3 * t + 2]);
                return [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
            }),
            areas: sample.map((t) => top.area[t]),
        };
    };
    /** The largest distance from a point of triangle t to s. */
    const triangleGapOf = (s: Developable, t: number): number =>
        triangleGap(s, vtx(m, m.tri[3 * t]), vtx(m, m.tri[3 * t + 1]), vtx(m, m.tri[3 * t + 2]), opts.gap * MEASURE_SHARE, opts.gap);
    /** Fit on a sample, but measure the gap at every point of every triangle, so charts are held to it between corners too. */
    const fitChart = (ts: number[], refine = true): Fit => {
        const pt = patchOf(ts);
        const f = fitDevelopable(pt, opts.gap, refine, opts.kinds);
        if (f.gap > opts.gap) return f;
        // A chart that folds back on itself is no chart, whatever its gap.
        if (misfacing(f.surface, pt) > (opts.misfacing ?? 1)) return { surface: f.surface, gap: Infinity };
        let g = f.gap;
        for (const t of ts) { g = Math.max(g, triangleGapOf(f.surface, t)); if (g > opts.gap) break; }
        if (g <= opts.gap || !refine) return { surface: f.surface, gap: g };
        // Within the gap at the points it was fitted on, past it between them: refit on those points too.
        const cells: number[] = [];
        for (const t of ts) for (let k = 0; k < 3; k++) cells.push(...vtx(m, m.tri[3 * t + k]));
        const held = holdToGap(f.surface, cells, pt.points, opts.gap, opts.gap * MEASURE_SHARE / CHART_REFIT_SHARE, CHART_REFIT_ROUNDS);
        return held.fits ? { surface: held.surface, gap: held.gap } : { surface: f.surface, gap: g };
    };
    const near: Set<number>[] = Array.from({ length: count }, () => new Set());
    for (let t = 0; t < nT; t++) for (const u of neighborsOf(t)) {
        const a = of[t], b = of[u];
        if (a !== b && sharp.of[t] === sharp.of[u]) { near[a].add(b); near[b].add(a); }
    }
    const heap = new Heap();
    // Offers use the quick least-squares fit; a pair just over the gap is queued
    // behind every pair within it and gets the slower minimax fit only if popped.
    // The share of a pair's shared border that is wanted as a seam, length-weighted.
    const creaseShare = (a: number, b: number): number => {
        if (!opts.crease) return 0;
        const [x, y] = tris[a].length < tris[b].length ? [a, b] : [b, a];
        let want = 0, all = 0;
        for (const t of tris[x]) for (let k = 0; k < 3; k++) {
            const tw = top.twin[3 * t + k];
            if (tw < 0 || of[Math.floor(tw / 3)] !== y) continue;
            const p = vtx(m, m.tri[3 * t + k]), q = vtx(m, m.tri[3 * t + (k + 1) % 3]);
            const l = hypot3(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
            all += l; want += l * opts.crease[3 * t + k];
        }
        return all > 0 ? want / all : 0;
    };
    // An offer reads the two charts' own samples joined (each chart's kept until it grows), not a fresh
    // sample of the union: a large chart is offered to each neighbor in turn, and re-reading it each
    // time makes the merge quadratic. A merge taken is then fit on its own sample, every vertex checked.
    const samples = new Map<number, { stamp: number; patch: Patch }>();
    const sampleOf = (c: number): Patch => {
        const had = samples.get(c);
        if (had && had.stamp === stamp[c]) return had.patch;
        const patch = patchOf(tris[c], OFFER_SAMPLE);
        samples.set(c, { stamp: stamp[c], patch });
        return patch;
    };
    const offerGap = (a: number, b: number): number => {
        const x = sampleOf(a), y = sampleOf(b);
        const pt: Patch = {
            points: x.points.concat(y.points), normals: x.normals.concat(y.normals),
            centroids: x.centroids.concat(y.centroids), areas: x.areas.concat(y.areas),
        };
        const f = fitDevelopable(pt, opts.gap, false, opts.kinds);
        return f.gap <= opts.gap && misfacing(f.surface, pt) > (opts.misfacing ?? 1) ? Infinity : f.gap;
    };
    const offer = (a: number, b: number): void => {
        const g = offerGap(a, b);
        if (g <= 2 * opts.gap) heap.push([(g <= FIT_NOISE * opts.gap ? 0 : g) + 2 * opts.gap * creaseShare(a, b), a, b, stamp[a] * 1e6 + stamp[b], tris[a].length + tris[b].length]);
    };
    for (let a = 0; a < count; a++) if (alive[a]) for (const b of near[a]) if (a < b && alive[b]) offer(a, b);
    while (heap.size) {
        const [, a, b, st] = heap.pop();
        if (!alive[a] || !alive[b] || st !== stamp[a] * 1e6 + stamp[b]) continue;
        // The union must also lie flat as one piece; if not, these two stay apart.
        const union = tris[a].concat(tris[b]);
        const f = fitChart(union);
        if (f.gap > opts.gap || !liesFlat(top, union, f.surface)) continue;
        // b joins a.
        for (const t of tris[b]) of[t] = a;
        tris[a] = tris[a].concat(tris[b]); tris[b] = []; alive[b] = false;
        for (const c of near[b]) { if (c === a) continue; near[c].delete(b); near[c].add(a); near[a].add(c); }
        near[a].delete(b); near[b].clear();
        stamp[a]++;
        for (const c of near[a]) if (alive[c]) offer(Math.min(a, c), Math.max(a, c));
    }

    // 3. Dissolve small charts into their neighbors.
    const fit: (Fit | null)[] = tris.map((ts, c) => (alive[c] ? fitChart(ts) : null));
    const areaOf = (ts: number[]): number => ts.reduce((s, t) => s + top.area[t], 0);
    const near3 = (c: number, t: number): boolean => triangleGapOf(fit[c]!.surface, t) <= opts.gap;
    for (let pass = 0; pass < (opts.dissolvePasses ?? 4); pass++) {
        let removed = 0;
        const order = tris.map((_, c) => c).filter((c) => alive[c]).sort((x, y) => areaOf(tris[x]) - areaOf(tris[y]));
        for (const c of order) {
            if (!alive[c]) continue;
            // Grow the receivers inward from c's boundary.
            const to = new Map<number, number>();
            for (let grew = true; grew && to.size < tris[c].length;) {
                grew = false;
                for (const t of tris[c]) {
                    if (to.has(t)) continue;
                    for (const u of neighborsOf(t)) {
                        if (sharp.of[u] !== sharp.of[t]) continue;
                        const d = of[u] !== c ? of[u] : to.get(u);
                        if (d === undefined || d === c || !near3(d, t)) continue;
                        to.set(t, d); grew = true; break;
                    }
                }
            }
            if (to.size < tris[c].length) continue;
            const gain = new Map<number, number[]>();
            for (const [t, d] of to) { const g = gain.get(d); if (g) g.push(t); else gain.set(d, [t]); }
            const refit = new Map<number, Fit>();
            let ok = true;
            for (const [d, ts] of gain) {
                const f = fitChart(tris[d].concat(ts));
                if (f.gap > opts.gap || !liesFlat(top, tris[d].concat(ts), f.surface)) { ok = false; break; }
                refit.set(d, f);
            }
            if (!ok) continue;
            for (const [d, ts] of gain) { for (const t of ts) of[t] = d; tris[d] = tris[d].concat(ts); fit[d] = refit.get(d)!; }
            for (const e of near[c]) { near[e].delete(c); for (const f of near[c]) if (f !== e) { near[e].add(f); } }
            tris[c] = []; alive[c] = false; near[c].clear(); fit[c] = null;
            removed++;
        }
        if (!removed) break;
    }

    // 4. Smooth the borders: a triangle with two sides on another chart moves
    // there when it lies within the gap of that chart's surface, so the outline
    // a cutter follows does not saw back and forth along the mesh's triangles.
    const before = Int32Array.from(of);
    for (let pass = 0; pass < (opts.smoothPasses ?? 6); pass++) {
        let moved = 0;
        for (let t = 0; t < nT; t++) {
            const c = of[t];
            const ns = neighborsOf(t).filter((u) => sharp.of[u] === sharp.of[t]).map((u) => of[u]);
            for (const d of new Set(ns)) {
                if (d === c || ns.filter((x) => x === d).length < 2 || !fit[d] || tris[c].length <= 1 || !near3(d, t)) continue;
                of[t] = d; moved++;
                break;
            }
        }
        if (!moved) break;
        for (let c = 0; c < count; c++) tris[c] = [];
        for (let t = 0; t < nT; t++) tris[of[t]].push(t);
    }
    // A chart the smoothing left unable to lie flat goes back to how it was, with the triangles it traded.
    for (let round = 0; round < 4; round++) {
        const bad = new Set<number>();
        const touched = new Set<number>();
        for (let t = 0; t < nT; t++) if (of[t] !== before[t]) { touched.add(of[t]); touched.add(before[t]); }
        for (const c of touched) if (tris[c].length && fit[c] && !liesFlat(top, tris[c], fit[c]!.surface)) bad.add(c);
        if (!bad.size) break;
        for (let t = 0; t < nT; t++) if (of[t] !== before[t] && (bad.has(of[t]) || bad.has(before[t]))) of[t] = before[t];
        for (let c = 0; c < count; c++) tris[c] = [];
        for (let t = 0; t < nT; t++) tris[of[t]].push(t);
    }
    for (let c = 0; c < count; c++) if (alive[c] && !tris[c].length) alive[c] = false;

    // Renumber, and fit each chart on all its vertices.
    const map = new Int32Array(count).fill(-1);
    let n = 0;
    for (let c = 0; c < count; c++) if (alive[c] && tris[c].length) map[c] = n++;
    const out = new Int32Array(nT);
    for (let t = 0; t < nT; t++) out[t] = map[of[t]];
    const fits: Fit[] = [];
    for (let c = 0; c < count; c++) {
        if (map[c] < 0) continue;
        // The merge fits read a sample; keep whichever surface is closer over every vertex.
        const all = patchOf(tris[c], Infinity), full = fitDevelopable(all, opts.gap, true, opts.kinds);
        let kept = full;
        const s = fit[c]?.surface;
        if (s && (full.gap > opts.gap || misfacing(full.surface, all) > (opts.misfacing ?? 1) || !liesFlat(top, tris[c], full.surface))) {
            let g = 0;
            for (const p of all.points) g = Math.max(g, distanceTo(s, p));
            if (g <= Math.max(full.gap, opts.gap)) kept = { surface: s, gap: g };
        }
        fits[map[c]] = kept;
    }
    return { of: out, count: n, fits };
}

/** A gap this small a share of the allowed gap is the fit's rounding, not a worse fit: such pairs rank as equal, smaller unions first. */
const FIT_NOISE = APPROXIMATION_REL;
/** A chart past the gap between its corners is refit this many rounds, deciding to this fraction of the measure's margin. */
const CHART_REFIT_ROUNDS = 4;
const CHART_REFIT_SHARE = 8;
/** Points (and triangles) each chart's sample for a merge offer holds: offers only rank the pairs, the merge itself is fit on more. */
const OFFER_SAMPLE = 256;
