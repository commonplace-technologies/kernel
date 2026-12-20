/**
 * Chart borders fitted globally. Charts are grown triangle by triangle, so where
 * two surfaces both lie within the gap of the model their border wanders: it
 * follows the order the triangles were taken, not the shape. Here each chart's
 * surface stays fixed and the triangles are relabeled to make the borders as
 * short as they can be, every triangle still within the gap of its chart's
 * surface: a Potts labeling, solved by alpha-expansion (Boykov, Veksler and
 * Zabih 2001) with a max-flow per move, each pair of neighbors that differ
 * costing the length of the edge they share, times the caller's seam cost
 * there (below 1 lets a border settle into a crease).
 *
 * A triangle may take a chart only when every point of it lies within the gap
 * of its surface, it is in the chart's sharp region, and it faces the way the
 * chart faces (so a thin ear's far side never joins the near side's chart).
 * A chart that no longer lies flat afterwards takes back what it had.
 */
import { UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import { liesFlat } from './paperDevelop';
import { distanceTo, normalAt, type Developable } from './paperSurface';
import { MEASURE_SHARE, triangleGap } from './paperMeasure';
import { triNormal, vtx, type MeshTopology } from './paperMesh';
import type { V3 } from '../stlMath';

/** @internal */
export interface BorderOptions {
    /** Largest distance from a triangle's corners to its chart's surface, model units. */
    gap: number;
    /** Each chart's sharp region; a triangle `t` may only take a chart of region `region[t]`. */
    chartRegion: Int32Array;
    triRegion: Int32Array;
    /** Passes over every chart. Default 2. */
    passes?: number;
    /**
     * Weight of closeness against seam length. A triangle costs `fit × area × d / gap²` on a chart whose surface
     * lies `d` from it on average, so a border settles where the two surfaces cross, where their flat images agree.
     */
    fit?: number;
    /** Per half-edge factor on a seam's cost there (1 by default): below 1 along feature curves, so borders follow them. */
    seamCost?: Float64Array;
}

/**
 * New chart labels for `of`, borders shortened; `of` is left as it was.
 * @internal
 */
export function fitBorders(top: MeshTopology, of: Int32Array, count: number, surface: (c: number) => Developable, opts: BorderOptions): Int32Array {
    const m = top.mesh, nT = top.nT;
    const label = Int32Array.from(of);
    const P = (v: number): V3 => vtx(m, v);
    // Each side's length, and each triangle's neighbor across it.
    const edgeLen = new Float64Array(3 * nT);
    for (let t = 0; t < nT; t++) for (let k = 0; k < 3; k++) {
        const a = P(m.tri[3 * t + k]), b = P(m.tri[3 * t + (k + 1) % 3]);
        edgeLen[3 * t + k] = hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * (opts.seamCost?.[3 * t + k] ?? 1);
    }
    const nb = (t: number, k: number): number => { const tw = top.twin[3 * t + k]; return tw < 0 ? -1 : Math.floor(tw / 3); };
    const normal = Array.from({ length: nT }, (_, t) => triNormal(top, t));
    const center = (t: number): V3 => {
        const a = P(m.tri[3 * t]), b = P(m.tri[3 * t + 1]), c = P(m.tri[3 * t + 2]);
        return [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    };
    // Which way each chart faces its surface's normal (the gradient of distance points either way).
    const facing = new Float64Array(count);
    for (let t = 0; t < nT; t++) {
        const s = surface(label[t]), n = normalAt(s, center(t)), d = normal[t];
        facing[label[t]] += n[0] * d[0] + n[1] * d[1] + n[2] * d[2];
    }
    const ok = (t: number, c: number): boolean => {
        if (opts.triRegion[t] !== opts.chartRegion[c]) return false;
        const s = surface(c);
        if (triangleGap(s, P(m.tri[3 * t]), P(m.tri[3 * t + 1]), P(m.tri[3 * t + 2]), opts.gap * MEASURE_SHARE, opts.gap) > opts.gap) return false;
        const n = normalAt(s, center(t)), d = normal[t];
        return Math.sign(facing[c]) * (n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) > 0.5;
    };

    const area = Float64Array.from({ length: nT }, (_, t) => {
        const a = P(m.tri[3 * t]), b = P(m.tri[3 * t + 1]), c = P(m.tri[3 * t + 2]);
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        return hypot3(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    });
    const weight = (opts.fit ?? 0) / (opts.gap * opts.gap);
    const cost = (t: number, c: number): number => {
        if (weight === 0) return 0;
        const s = surface(c);
        let d = 0;
        for (let k = 0; k < 3; k++) d += distanceTo(s, P(m.tri[3 * t + k]));
        return (weight * area[t] * d) / 3;
    };
    const flow = new MaxFlow();
    for (let pass = 0; pass < (opts.passes ?? 2); pass++) {
        let changed = 0;
        for (let alpha = 0; alpha < count; alpha++) changed += expand(alpha);
        if (changed === 0) break;
    }

    // A chart left in several pieces keeps its largest; the other pieces go back to their charts of before.
    for (const [c, ts] of groups(label, count).entries()) {
        if (ts.length === 0) continue;
        const comp = new Map<number, number>();
        let best = -1, bestSize = 0;
        const sizes: number[] = [];
        for (const t0 of ts) {
            if (comp.has(t0)) continue;
            const id = sizes.length, stack = [t0];
            comp.set(t0, id);
            let n = 0;
            while (stack.length) {
                const t = stack.pop()!; n++;
                for (let k = 0; k < 3; k++) { const u = nb(t, k); if (u >= 0 && label[u] === c && !comp.has(u)) { comp.set(u, id); stack.push(u); } }
            }
            sizes.push(n);
            if (n > bestSize) { bestSize = n; best = id; }
        }
        if (sizes.length > 1) for (const t of ts) if (comp.get(t) !== best) label[t] = of[t];
    }
    // A chart that no longer lies flat as one piece takes back what it had, and gives back what it took.
    const before = groups(of, count), lay = (c: number, ts: number[]): boolean => ts.length === 0 || liesFlat(top, ts, surface(c));
    const flatBefore = before.map((ts, c) => lay(c, ts));
    for (let round = 0; round < 4; round++) {
        const after = groups(label, count);
        const bad = after.map((ts, c) => flatBefore[c] && !lay(c, ts));
        if (!bad.some(Boolean)) break;
        for (let t = 0; t < nT; t++) if (bad[label[t]] || bad[of[t]]) label[t] = of[t];
    }
    return label;

    /** One alpha-expansion move: the triangles that may take `alpha` and lie in reach of it either take it or keep their label. */
    function expand(alpha: number): number {
        // The candidates: not yet alpha, allowed alpha, joined to alpha through other candidates.
        const id = new Map<number, number>();
        const nodes: number[] = [];
        const queue: number[] = [];
        for (let t = 0; t < nT; t++) if (label[t] === alpha) queue.push(t);
        if (queue.length === 0) return 0;
        const seen = new Uint8Array(nT);
        for (const t of queue) seen[t] = 1;
        while (queue.length) {
            const t = queue.pop()!;
            for (let k = 0; k < 3; k++) {
                const u = nb(t, k);
                if (u < 0 || seen[u]) continue;
                seen[u] = 1;
                if (label[u] !== alpha && ok(u, alpha)) { id.set(u, nodes.length); nodes.push(u); queue.push(u); }
            }
        }
        if (nodes.length === 0) return 0;
        // x = 1: take alpha (sink side); x = 0: keep (source side).
        flow.reset(nodes.length);
        const c0 = new Float64Array(nodes.length), c1 = new Float64Array(nodes.length);
        nodes.forEach((p, i) => {
            c0[i] += cost(p, label[p]);
            c1[i] += cost(p, alpha);
            for (let k = 0; k < 3; k++) {
                const q = nb(p, k);
                if (q < 0) continue;
                const w = edgeLen[3 * p + k];
                const j = id.get(q);
                if (j === undefined) {
                    if (label[q] === alpha) c0[i] += w;
                    else { c1[i] += w; if (label[p] !== label[q]) c0[i] += w; }
                    continue;
                }
                if (j < i) continue; // each pair once
                // E(0,0) = w [lp != lq], E(0,1) = E(1,0) = w, E(1,1) = 0.
                const A = label[p] !== label[q] ? w : 0, B = w, C = w, D = 0;
                // A + (C − A) xp + (D − C) xq + (B + C − A − D)(1 − xp) xq; the constant A drops out.
                c1[i] += C - A;
                c1[j] += D - C;
                flow.addEdge(i, j, B + C - A - D, 0);
            }
        });
        for (let i = 0; i < nodes.length; i++) {
            const lo = Math.min(c0[i], c1[i]);
            // A negative x=1 cost from the reparametrization is moved onto x=0.
            if (c1[i] - lo > 0) flow.addSource(i, c1[i] - lo);
            if (c0[i] - lo > 0) flow.addSink(i, c0[i] - lo);
        }
        flow.run();
        let moved = 0;
        nodes.forEach((p, i) => { if (!flow.sourceSide(i)) { label[p] = alpha; moved++; } });
        return moved;
    }
}

function groups(of: Int32Array, count: number): number[][] {
    const g: number[][] = Array.from({ length: count }, () => []);
    for (let t = 0; t < of.length; t++) g[of[t]].push(t);
    return g;
}

/** Dinic's max-flow on nodes 0..n−1 plus a source and a sink; capacities are real. */
class MaxFlow {
    private n = 0;
    private head: number[] = [];
    private to: number[] = [];
    private cap: number[] = [];
    private next: number[] = [];
    private level = new Int32Array(0);
    private it = new Int32Array(0);
    private get S(): number { return this.n; }
    private get T(): number { return this.n + 1; }

    reset(n: number): void {
        this.n = n;
        this.head = new Array(n + 2).fill(-1);
        this.to = []; this.cap = []; this.next = [];
        this.level = new Int32Array(n + 2); this.it = new Int32Array(n + 2);
    }
    addEdge(u: number, v: number, c: number, back: number): void {
        this.to.push(v); this.cap.push(c); this.next.push(this.head[u]); this.head[u] = this.to.length - 1;
        this.to.push(u); this.cap.push(back); this.next.push(this.head[v]); this.head[v] = this.to.length - 1;
    }
    addSource(u: number, c: number): void { this.addEdge(this.S, u, c, 0); }
    addSink(u: number, c: number): void { this.addEdge(u, this.T, c, 0); }

    run(): void {
        const eps = UNIT_ZERO;
        while (this.bfs(eps)) {
            this.it.set(this.head.map((h) => h));
            while (this.push(eps) > eps) { /* augment along level paths */ }
        }
    }
    /** After `run`: whether node u is reachable from the source in the residual graph. */
    sourceSide(u: number): boolean { return this.level[u] >= 0; }

    private bfs(eps: number): boolean {
        this.level.fill(-1);
        const q = [this.S];
        this.level[this.S] = 0;
        for (let h = 0; h < q.length; h++) {
            const u = q[h];
            for (let e = this.head[u]; e >= 0; e = this.next[e]) {
                const v = this.to[e];
                if (this.cap[e] > eps && this.level[v] < 0) { this.level[v] = this.level[u] + 1; q.push(v); }
            }
        }
        return this.level[this.T] >= 0;
    }
    /** One augmenting path along the level graph, iteratively; the flow pushed. */
    private push(eps: number): number {
        const path: number[] = [];
        let u = this.S;
        for (;;) {
            if (u === this.T) {
                let f = Infinity;
                for (const e of path) f = Math.min(f, this.cap[e]);
                for (const e of path) { this.cap[e] -= f; this.cap[e ^ 1] += f; }
                return f;
            }
            let e = this.it[u];
            for (; e >= 0; e = this.next[e]) {
                const v = this.to[e];
                if (this.cap[e] > eps && this.level[v] === this.level[u] + 1) break;
            }
            this.it[u] = e;
            if (e < 0) {
                if (path.length === 0) return 0;
                // Dead end: retire u from this phase and step back.
                this.level[u] = -1;
                const back = path.pop()!;
                u = this.to[back ^ 1];
                this.it[u] = this.next[this.it[u]];
                continue;
            }
            path.push(e);
            u = this.to[e];
        }
    }
}
