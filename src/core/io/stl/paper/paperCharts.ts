/**
 * Charts: the mesh split into the fewest patches that each lie within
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
import { hypot3 } from '../../../math/hypot';
import { APPROXIMATION_REL } from '../../../math/tolerances/basis';
import { liesFlat } from './paperDevelop';
import { distanceTo, fitDevelopable, misfacing, type Developable, type Fit, type Patch } from './paperSurface';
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


/**
 * One fit the chart merge asks for: a merge offer's quick fit on the two
 * charts' joined samples (`offer`), a chart's fit on its sample with every
 * vertex checked and, when `flat`, whether it lies flat as one piece
 * (`chart`), or a chart's last fit on all its vertices beside the surface
 * it had (`final`). A job is plain data, so a worker can answer it.
 * @internal
 */
export type ChartJob =
    | { kind: 'offer'; patch: Patch }
    | { kind: 'chart'; tris: number[]; flat: boolean }
    | { kind: 'final'; tris: number[]; prior: Developable | null };

/**
 * A {@link ChartJob}'s answer: an offer's gap (`Infinity` when the union
 * folds back), a chart's fit and whether it lies flat (`true` when not
 * asked), a final fit.
 * @internal
 */
export type ChartAnswer = number | { fit: Fit; flat: boolean } | Fit;

/**
 * The chart merge's steps: each yields the fits it needs next and is given their answers in order.
 * @internal
 */
export type ChartSteps = Generator<ChartJob[], Charts, ChartAnswer[]>;

/**
 * What answering a {@link ChartJob} reads of the options.
 * @internal
 */
export type ChartFitOptions = Pick<ChartOptions, 'gap' | 'maxSample' | 'misfacing' | 'kinds'>;

/** A patch of `ts`: its vertices and triangles, each sampled evenly to at most `limit`. */
function patchOf(top: MeshTopology, ts: number[], limit: number): Patch {
    const m = top.mesh;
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
}

/**
 * Answer chart jobs on `top`: the same function on the page and on a
 * worker, so a fit is the same wherever it runs.
 * @internal
 */
export function chartFitter(top: MeshTopology, opts: ChartFitOptions): (job: ChartJob) => ChartAnswer {
    const m = top.mesh;
    const maxSample = opts.maxSample ?? 1500;
    /** Fit on a sample, but measure the gap at every vertex, so large charts are held to it too. */
    const fitChart = (ts: number[]): Fit => {
        const pt = patchOf(top, ts, maxSample);
        const f = fitDevelopable(pt, opts.gap, true, opts.kinds);
        if (f.gap > opts.gap) return f;
        // A chart that folds back on itself is no chart, whatever its gap.
        if (misfacing(f.surface, pt) > (opts.misfacing ?? 1)) return { surface: f.surface, gap: Infinity };
        const seen = new Set<number>();
        for (const t of ts) for (let k = 0; k < 3; k++) seen.add(m.tri[3 * t + k]);
        if (seen.size <= maxSample) return f;
        let g = 0;
        for (const v of seen) { g = Math.max(g, distanceTo(f.surface, vtx(m, v))); if (g > opts.gap) break; }
        return { surface: f.surface, gap: g };
    };
    return (job) => {
        if (job.kind === 'offer') {
            const f = fitDevelopable(job.patch, opts.gap, false, opts.kinds);
            return f.gap <= opts.gap && misfacing(f.surface, job.patch) > (opts.misfacing ?? 1) ? Infinity : f.gap;
        }
        if (job.kind === 'chart') {
            const fit = fitChart(job.tris);
            return { fit, flat: !job.flat || (fit.gap <= opts.gap && liesFlat(top, job.tris, fit.surface)) };
        }
        // The merge fits read a sample; keep whichever surface is closer over every vertex.
        const all = patchOf(top, job.tris, Infinity), full = fitDevelopable(all, opts.gap, true, opts.kinds);
        const s = job.prior;
        if (s && (full.gap > opts.gap || misfacing(full.surface, all) > (opts.misfacing ?? 1) || !liesFlat(top, job.tris, full.surface))) {
            let g = 0;
            for (const p of all.points) g = Math.max(g, distanceTo(s, p));
            if (g <= Math.max(full.gap, opts.gap)) return { surface: s, gap: g };
        }
        return full;
    };
}

/**
 * Run steps that ask for chart fits to the end, answering each batch in place.
 * @internal
 */
export function runChartSteps<R>(steps: Generator<ChartJob[], R, ChartAnswer[]>, answer: (job: ChartJob) => ChartAnswer): R {
    for (let r = steps.next(); ; ) {
        if (r.done) return r.value;
        r = steps.next(r.value.map(answer));
    }
}

/** @internal */
export function developableCharts(top: MeshTopology, sharp: Regions, opts: ChartOptions): Charts {
    return runChartSteps(chartSteps(top, sharp, opts), chartFitter(top, opts));
}

/**
 * {@link developableCharts} as steps. With `speculate` above 1, a fit the
 * merge must wait for is asked together with the fits it would likely ask
 * next (up to `speculate` in all), so a caller can work them in parallel.
 * An answer is used only for the very job it answers, so the charts are
 * the same at any `speculate`.
 * @internal
 */
export function* chartSteps(top: MeshTopology, sharp: Regions, opts: ChartOptions & { speculate?: number }): ChartSteps {
    const nT = top.nT, m = top.mesh;
    const seedSize = opts.seedSize ?? Math.max(1, Math.ceil(nT / 3000));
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
    // Each chart's content, by number: a new one whenever its triangles or surface change, and the union of
    // two the same number however it is reached, so a job's key names exactly what it reads.
    const uid = Int32Array.from({ length: count }, (_, c) => c);
    let nextUid = count;
    const unions = new Map<string, number>();
    const unionUid = (a: number, b: number): number => {
        const k = `${uid[a]}+${uid[b]}`;
        let u = unions.get(k);
        if (u === undefined) { u = nextUid++; unions.set(k, u); }
        return u;
    };
    const speculate = Math.max(1, Math.floor(opts.speculate ?? 1));
    type Keyed = { key: string; job: ChartJob };
    const cache = new Map<string, ChartAnswer>();
    /** The answers to `jobs`, asking for those not yet answered (with `guesses()` when speculating). */
    function* ask(jobs: Keyed[], guesses?: () => Keyed[]): Generator<ChartJob[], ChartAnswer[], ChartAnswer[]> {
        const miss = jobs.filter((j) => !cache.has(j.key));
        if (miss.length) {
            const keys = new Set(miss.map((j) => j.key));
            const more = speculate > 1 && guesses ? guesses().filter((g) => !cache.has(g.key) && !keys.has(g.key) && keys.add(g.key)) : [];
            const all = miss.concat(more);
            const answers = yield all.map((j) => j.job);
            all.forEach((j, i) => cache.set(j.key, answers[i]));
        }
        return jobs.map((j) => { const a = cache.get(j.key)!; cache.delete(j.key); return a; });
    }
    const chartJob = (key: string, ts: number[], flat: boolean): Keyed => ({ key, job: { kind: 'chart', tris: ts, flat } });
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
    const samples = new Map<number, Patch>();
    /** The sample of the chart whose content is `u` and triangles `ts`. */
    const sampleOf = (u: number, ts: number[]): Patch => {
        let patch = samples.get(u);
        if (!patch) { patch = patchOf(top, ts, OFFER_SAMPLE); samples.set(u, patch); }
        return patch;
    };
    /** The offer of charts with contents `ua`, `ub` and triangles `ta`, `tb`. */
    const offerOf = (ua: number, ta: number[], ub: number, tb: number[]): Keyed => {
        const x = sampleOf(ua, ta), y = sampleOf(ub, tb);
        const patch: Patch = {
            points: x.points.concat(y.points), normals: x.normals.concat(y.normals),
            centroids: x.centroids.concat(y.centroids), areas: x.areas.concat(y.areas),
        };
        return { key: `o${ua}.${ub}`, job: { kind: 'offer', patch } };
    };
    const offerJob = (a: number, b: number): Keyed => offerOf(uid[a], tris[a], uid[b], tris[b]);
    /** Offer each pair, its gaps all asked at once. */
    function* offerAll(pairs: [number, number][], guesses?: () => Keyed[]): Generator<ChartJob[], void, ChartAnswer[]> {
        const gaps = (yield* ask(pairs.map(([a, b]) => offerJob(a, b)), guesses)) as number[];
        pairs.forEach(([a, b], i) => {
            const g = gaps[i];
            if (g <= 2 * opts.gap) heap.push([(g <= FIT_NOISE * opts.gap ? 0 : g) + 2 * opts.gap * creaseShare(a, b), a, b, stamp[a] * 1e6 + stamp[b], tris[a].length + tris[b].length]);
        });
    }
    const valid = (e: Entry): boolean => alive[e[1]] && alive[e[2]] && e[3] === stamp[e[1]] * 1e6 + stamp[e[2]];
    const mergeJob = (a: number, b: number): Keyed => chartJob(`m${uid[a]}.${uid[b]}`, tris[a].concat(tris[b]), true);
    /** The offers that would follow b joining a, as things stand. */
    const offersAfter = (a: number, b: number): Keyed[] => {
        const u = unionUid(a, b), union = tris[a].concat(tris[b]), out: Keyed[] = [];
        for (const c of new Set([...near[a], ...near[b]])) {
            if (c === a || c === b || !alive[c]) continue;
            out.push(a < c ? offerOf(u, union, uid[c], tris[c]) : offerOf(uid[c], tris[c], u, union));
        }
        return out;
    };
    /**
     * The merges the heap would try next, as it stands, and the offers each would make: taken out
     * and put back, which leaves the heap's order as it was (the order is total).
     */
    const nextMerges = (n: number, after?: [number, number]): Keyed[] => {
        const taken: Entry[] = [], out: Keyed[] = after ? offersAfter(after[0], after[1]) : [];
        while (heap.size && taken.length < n) {
            const e = heap.pop();
            // A pair stale now stays stale: it is dropped as the merge would drop it.
            if (!valid(e)) continue;
            taken.push(e); out.push(mergeJob(e[1], e[2]), ...offersAfter(e[1], e[2]));
        }
        for (const e of taken) heap.push(e);
        return out;
    };
    const first: [number, number][] = [];
    for (let a = 0; a < count; a++) if (alive[a]) for (const b of near[a]) if (a < b && alive[b]) first.push([a, b]);
    yield* offerAll(first);
    while (heap.size) {
        const e = heap.pop();
        if (!valid(e)) continue;
        const [, a, b] = e;
        // The union must also lie flat as one piece; if not, these two stay apart.
        const [r] = (yield* ask([mergeJob(a, b)], () => nextMerges(speculate - 1, [a, b]))) as { fit: Fit; flat: boolean }[];
        if (r.fit.gap > opts.gap || !r.flat) continue;
        // b joins a.
        for (const t of tris[b]) of[t] = a;
        tris[a] = tris[a].concat(tris[b]); tris[b] = []; alive[b] = false;
        for (const c of near[b]) { if (c === a) continue; near[c].delete(b); near[c].add(a); near[a].add(c); }
        near[a].delete(b); near[b].clear();
        uid[a] = unionUid(a, b); uid[b] = nextUid++;
        stamp[a]++;
        const pairs: [number, number][] = [];
        for (const c of near[a]) if (alive[c]) pairs.push([Math.min(a, c), Math.max(a, c)]);
        yield* offerAll(pairs, () => nextMerges(speculate));
    }
    cache.clear();

    // 3. Dissolve small charts into their neighbors.
    const live = tris.map((_, c) => c).filter((c) => alive[c]);
    const fitted = (yield* ask(live.map((c) => chartJob(`c${uid[c]}`, tris[c], false)))) as { fit: Fit }[];
    const fit: (Fit | null)[] = tris.map(() => null);
    live.forEach((c, i) => { fit[c] = fitted[i].fit; });
    const areaOf = (ts: number[]): number => ts.reduce((s, t) => s + top.area[t], 0);
    const near3 = (c: number, t: number): boolean => {
        const s = fit[c]!.surface;
        for (let k = 0; k < 3; k++) if (distanceTo(s, vtx(m, m.tri[3 * t + k])) > opts.gap) return false;
        return true;
    };
    /** Where each of c's triangles would go (the receiving chart and the triangles it gains), or null when some have nowhere. */
    const plan = (c: number): Map<number, number[]> | null => {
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
        if (to.size < tris[c].length) return null;
        const gain = new Map<number, number[]>();
        for (const [t, d] of to) { const g = gain.get(d); if (g) g.push(t); else gain.set(d, [t]); }
        return gain;
    };
    const refitJob = (d: number, ts: number[]): Keyed => chartJob(`d${uid[d]}:${ts.join(',')}`, tris[d].concat(ts), true);
    for (let pass = 0; pass < (opts.dissolvePasses ?? 4); pass++) {
        let removed = 0;
        const order = tris.map((_, c) => c).filter((c) => alive[c]).sort((x, y) => areaOf(tris[x]) - areaOf(tris[y]));
        for (let i = 0; i < order.length; i++) {
            const c = order[i];
            if (!alive[c]) continue;
            const gain = plan(c);
            if (!gain) continue;
            // The refits the next charts in order would ask for, as things stand.
            const guesses = (): Keyed[] => {
                const out: Keyed[] = [];
                for (let j = i + 1; j < order.length && out.length < speculate; j++) {
                    if (!alive[order[j]]) continue;
                    const g = plan(order[j]);
                    if (g) for (const [d, ts] of g) out.push(refitJob(d, ts));
                }
                return out;
            };
            const refit = new Map<number, Fit>();
            let ok = true;
            // One at a time unless speculating, so the first refit that fails spares the rest.
            const asks = speculate > 1 ? [[...gain]] : [...gain].map((x) => [x]);
            for (const part of asks) {
                const rs = (yield* ask(part.map(([d, ts]) => refitJob(d, ts)), guesses)) as { fit: Fit; flat: boolean }[];
                part.forEach(([d], k) => {
                    if (!ok) return;
                    if (rs[k].fit.gap > opts.gap || !rs[k].flat) ok = false;
                    else refit.set(d, rs[k].fit);
                });
                if (!ok) break;
            }
            if (!ok) continue;
            for (const [d, ts] of gain) { for (const t of ts) of[t] = d; tris[d] = tris[d].concat(ts); fit[d] = refit.get(d)!; uid[d] = nextUid++; }
            for (const e of near[c]) { near[e].delete(c); for (const f of near[c]) if (f !== e) { near[e].add(f); } }
            tris[c] = []; alive[c] = false; near[c].clear(); fit[c] = null; uid[c] = nextUid++;
            removed++;
        }
        if (!removed) break;
    }
    cache.clear();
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
    const kept = tris.map((_, c) => c).filter((c) => map[c] >= 0);
    const finals = (yield* ask(kept.map((c) => ({ key: `f${c}`, job: { kind: 'final', tris: tris[c], prior: fit[c]?.surface ?? null } })))) as Fit[];
    const fits: Fit[] = [];
    kept.forEach((c, i) => { fits[map[c]] = finals[i]; });
    return { of: out, count: n, fits };
}

/** A gap this small a share of the allowed gap is the fit's rounding, not a worse fit: such pairs rank as equal, smaller unions first. */
const FIT_NOISE = APPROXIMATION_REL;
/** Points (and triangles) each chart's sample for a merge offer holds: offers only rank the pairs, the merge itself is fit on more. */
const OFFER_SAMPLE = 256;
