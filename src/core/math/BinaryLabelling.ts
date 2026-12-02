/**
 * Exact-where-possible minimization of a pairwise binary energy
 * (ADR-004 Phase 3, the grain labeling's solver; nothing in it is
 * specific to grain).
 *
 *     E(x) = Σ_p θ_p(x_p) + Σ_(p,q) θ_pq(x_p, x_q),   x_p ∈ {0, 1}
 *
 * with some nodes fixed (a user's pinned faces).
 *
 * ## Method
 *
 * 1. **Roof duality / QPBO** (Hammer, Hansen & Simeone 1984; Boros &
 *    Hammer 2002; Kolmogorov & Rother 2007). Every node `p` gets a twin
 *    `p̄` meaning `1 − x_p`; each pairwise term is written over the
 *    doubled variables so that every piece is submodular (a non-
 *    submodular term is written against the twin of one end), and that
 *    submodular function of `2n` variables is minimized exactly by one
 *    s–t minimum cut. Its minimum is a LOWER BOUND on `min E`. A node
 *    whose two copies agree (`x_p = 1 − x_p̄`) is labeled; the labeled
 *    part is an autarky: overwriting any labeling's labeled nodes with
 *    QPBO's values does not raise its energy, so fixing them and
 *    minimizing the rest still reaches the global minimum.
 *
 *    When the energy is submodular up to relabeling some nodes (every
 *    cycle crosses an even number of "prefer different" terms: the
 *    energy is *balanced*), QPBO labels every node and the cut is the
 *    exact optimum — the s–t min-cut case; roof duality finds the
 *    relabeling by itself.
 *
 * 2. **The unlabeled remainder** splits into components, independent
 *    given the labeled nodes. One of at most
 *    {@link EXHAUSTIVE_COMPONENT_LIMIT} nodes is enumerated in Gray-code
 *    order (exact). A larger one starts from a greedy sweep plus
 *    iterated conditional modes (ICM), then takes **block min-cut moves**:
 *    each round grows a random spanning forest, 2-colors it by the
 *    terms' preferences, fixes one end of every pair that breaks the
 *    coloring at its current label, and re-solves everything else by
 *    QPBO — which is exact there, because the coloring makes the rest
 *    balanced. A round is kept only when it lowers the energy (by the
 *    autarky it cannot raise it). The result is reported against the
 *    better of QPBO's bound and an odd-cycle packing bound, not claimed
 *    optimal.
 *
 * The max-flow is Boykov–Kolmogorov (2004) on flat typed arrays.
 *
 * @see ADR-004
 */
import { TOLERANCES } from './KernelTolerances';

/**
 * A pairwise binary energy. Pair `k` joins `pairI[k]` and `pairJ[k]`
 * with costs `e00[k]` (both 0), `e01[k]` (`i` = 0, `j` = 1), `e10[k]`,
 * `e11[k]`. `fixed[p]` is `-1` for a free node, or the label it keeps.
 * @internal
 */
export interface BinaryEnergy {
    readonly nodeCount: number;
    readonly unary0: Float64Array;
    readonly unary1: Float64Array;
    readonly pairI: Int32Array;
    readonly pairJ: Int32Array;
    readonly e00: Float64Array;
    readonly e01: Float64Array;
    readonly e10: Float64Array;
    readonly e11: Float64Array;
    readonly fixed?: Int8Array;
}

/** @internal */
export interface BinaryLabellingOptions {
    /** Seed for the block moves' random forests (default 1); the result is deterministic. */
    readonly seed?: number;
    /** Most block min-cut rounds per solve (default 60). */
    readonly blockRounds?: number;
    /** Rounds without improvement before the block moves stop (default 6). */
    readonly blockPatience?: number;
}

/** @internal */
export interface BinaryLabellingResult {
    readonly labels: Uint8Array;
    readonly energy: number;
    /** No labeling has a lower energy. */
    readonly lowerBound: number;
    /** True when `energy` is proved minimal (all labeled, or the rest enumerated). */
    readonly optimal: boolean;
    /** Free nodes QPBO left unlabeled. */
    readonly unlabelledCount: number;
    /** How the unlabeled remainder was settled. */
    readonly method: 'min-cut' | 'qpbo+exhaustive' | 'qpbo+block-cut';
    /** Block min-cut rounds run (0 unless `method` is `qpbo+block-cut`). */
    readonly blockRounds: number;
}

/**
 * Largest component of QPBO-unlabeled nodes enumerated exhaustively
 * (2^20 states, each one bit-flip from the last).
 * @internal
 */
export const EXHAUSTIVE_COMPONENT_LIMIT = 20;

/** `e01 + e10 − e00 − e11`: > 0 prefers equal labels (submodular), < 0 different. */
function preference(energy: BinaryEnergy, k: number): number {
    return energy.e01[k] + energy.e10[k] - energy.e00[k] - energy.e11[k];
}

/**
 * Whether pair `k` is submodular: `e00 + e11 ≤ e01 + e10`.
 * @internal
 */
export function isPairSubmodular(energy: BinaryEnergy, k: number): boolean {
    return preference(energy, k) >= 0;
}

/** @internal */
export interface SubmodularityReport {
    /** Pairs between two free nodes whose preference is not a tie. */
    readonly pairCount: number;
    /** Of those, how many are submodular as labeled. */
    readonly submodularAsLabelled: number;
    /**
     * Pairs off a breadth-first spanning forest that break its
     * 2-coloring by preference: each closes an odd ("frustrated") cycle.
     * Zero ⇔ the energy is balanced — submodular after relabeling some
     * nodes — so one min cut is exact.
     */
    readonly conflictingPairs: number;
    readonly balanced: boolean;
}

/** Adjacency of the pairs between included nodes whose preference is not a tie. */
interface PairGraph {
    start: Int32Array;
    node: Int32Array;
    pair: Int32Array;
}

function pairGraph(energy: BinaryEnergy, include: (p: number) => boolean): PairGraph {
    const n = energy.nodeCount;
    const start = new Int32Array(n + 1);
    const keep: number[] = [];
    for (let k = 0; k < energy.pairI.length; k++) {
        const i = energy.pairI[k], j = energy.pairJ[k];
        if (i === j || !include(i) || !include(j)) continue;
        if (Math.abs(preference(energy, k)) <= TOLERANCES.grainCutResidual) continue;
        keep.push(k);
        start[i + 1]++;
        start[j + 1]++;
    }
    for (let p = 0; p < n; p++) start[p + 1] += start[p];
    const node = new Int32Array(start[n]);
    const pair = new Int32Array(start[n]);
    const cursor = start.slice(0, n);
    for (const k of keep) {
        const i = energy.pairI[k], j = energy.pairJ[k];
        node[cursor[i]] = j; pair[cursor[i]++] = k;
        node[cursor[j]] = i; pair[cursor[j]++] = k;
    }
    return { start, node, pair };
}

interface Forest {
    colour: Int8Array;
    parentPair: Int32Array;
    depth: Int32Array;
    /** Non-forest pairs that break the coloring. */
    conflicts: number[];
}

/**
 * Breadth-first spanning forest over the graph (roots tried in `roots`
 * order; neighbors shuffled when `shuffle` is given), 2-colored so
 * every forest pair's colors match its preference.
 */
function colourForest(energy: BinaryEnergy, g: PairGraph, roots: ArrayLike<number>, shuffle?: () => number): Forest {
    const n = energy.nodeCount;
    const colour = new Int8Array(n).fill(-1);
    const parentPair = new Int32Array(n).fill(-1);
    const depth = new Int32Array(n);
    const conflicts: number[] = [];
    const queue = new Int32Array(n);
    const nbr: number[] = [];
    for (let r = 0; r < roots.length; r++) {
        const root = roots[r];
        if (colour[root] >= 0) continue;
        colour[root] = 0;
        let qh = 0, qt = 0;
        queue[qt++] = root;
        while (qh < qt) {
            const p = queue[qh++];
            nbr.length = 0;
            for (let a = g.start[p]; a < g.start[p + 1]; a++) nbr.push(a);
            if (shuffle) {
                for (let s = nbr.length - 1; s > 0; s--) {
                    const t = Math.floor(shuffle() * (s + 1));
                    const tmp = nbr[s]; nbr[s] = nbr[t]; nbr[t] = tmp;
                }
            }
            for (const a of nbr) {
                const q = g.node[a], k = g.pair[a];
                const want = colour[p] ^ (preference(energy, k) < 0 ? 1 : 0);
                if (colour[q] < 0) {
                    colour[q] = want; parentPair[q] = k; depth[q] = depth[p] + 1; queue[qt++] = q;
                } else if (k !== parentPair[p] && k !== parentPair[q] && colour[q] !== want && p < q) conflicts.push(k);
            }
        }
    }
    return { colour, parentPair, depth, conflicts };
}

/**
 * Settle tractability for an energy: submodular as labeled, balanced
 * (submodular after relabeling), or frustrated.
 * @internal
 */
export function analyseSubmodularity(energy: BinaryEnergy): SubmodularityReport {
    const fixed = energy.fixed;
    const g = pairGraph(energy, p => !fixed || fixed[p] < 0);
    let pairCount = 0, submodular = 0;
    for (let p = 0; p < energy.nodeCount; p++) {
        for (let a = g.start[p]; a < g.start[p + 1]; a++) {
            if (g.node[a] < p) continue;
            pairCount++;
            if (preference(energy, g.pair[a]) > 0) submodular++;
        }
    }
    const all = Int32Array.from({ length: energy.nodeCount }, (_, p) => p);
    const { conflicts } = colourForest(energy, g, all);
    return { pairCount, submodularAsLabelled: submodular, conflictingPairs: conflicts.length, balanced: conflicts.length === 0 };
}

/**
 * The energy of a labeling.
 * @internal
 */
export function evaluateBinaryEnergy(energy: BinaryEnergy, labels: Uint8Array): number {
    let e = 0;
    for (let p = 0; p < energy.nodeCount; p++) e += labels[p] ? energy.unary1[p] : energy.unary0[p];
    for (let k = 0; k < energy.pairI.length; k++) {
        const a = labels[energy.pairI[k]], b = labels[energy.pairJ[k]];
        e += a ? (b ? energy.e11[k] : energy.e10[k]) : (b ? energy.e01[k] : energy.e00[k]);
    }
    return e;
}

// ─── The conditioned problem: fixed nodes folded into unaries ─────────

interface Conditioned {
    n: number;
    constant: number;
    u0: Float64Array;
    u1: Float64Array;
    /** Pairs between two free nodes, as indices into the energy. */
    pairs: Int32Array;
    free: Uint8Array;
}

function condition(energy: BinaryEnergy, fixed: Int8Array | undefined): Conditioned {
    const n = energy.nodeCount;
    const u0 = Float64Array.from(energy.unary0);
    const u1 = Float64Array.from(energy.unary1);
    const free = new Uint8Array(n);
    let constant = 0;
    for (let p = 0; p < n; p++) {
        const f = fixed ? fixed[p] : -1;
        if (f >= 0) { constant += f ? u1[p] : u0[p]; u0[p] = 0; u1[p] = 0; } else free[p] = 1;
    }
    const pairs: number[] = [];
    for (let k = 0; k < energy.pairI.length; k++) {
        const i = energy.pairI[k], j = energy.pairJ[k];
        const fi = free[i] ? -1 : fixed![i], fj = free[j] ? -1 : fixed![j];
        if (i === j) {
            // A pair on one node: only the diagonal can occur.
            if (fi >= 0) constant += fi ? energy.e11[k] : energy.e00[k];
            else { u0[i] += energy.e00[k]; u1[i] += energy.e11[k]; }
        } else if (fi >= 0 && fj >= 0) {
            constant += fi ? (fj ? energy.e11[k] : energy.e10[k]) : (fj ? energy.e01[k] : energy.e00[k]);
        } else if (fi >= 0) {
            u0[j] += fi ? energy.e10[k] : energy.e00[k];
            u1[j] += fi ? energy.e11[k] : energy.e01[k];
        } else if (fj >= 0) {
            u0[i] += fj ? energy.e01[k] : energy.e00[k];
            u1[i] += fj ? energy.e11[k] : energy.e10[k];
        } else pairs.push(k);
    }
    return { n, constant, u0, u1, pairs: Int32Array.from(pairs), free };
}

// ─── Boykov–Kolmogorov max-flow ──────────────────────────────────────

const TERMINAL = -2;
const ORPHAN = -3;
const NONE = -1;
const FREE = 0, SOURCE = 1, SINK = 2;

/**
 * Max-flow / min-cut in Boykov & Kolmogorov's search-tree form ("An
 * Experimental Comparison of Min-Cut/Max-Flow Algorithms", PAMI 2004):
 * two trees grow from the terminals, meet, augment, and re-adopt their
 * orphans. Terminal capacities are one signed residual per node.
 */
class FlowGraph {
    private readonly head: Int32Array;
    private readonly next: Int32Array;
    private readonly to: Int32Array;
    private readonly cap: Float64Array;
    private arcCount = 0;
    private readonly tr: Float64Array;
    private readonly tag: Int8Array;
    private readonly parent: Int32Array;
    private readonly ts: Int32Array;
    private readonly dist: Int32Array;
    private time = 0;
    readonly nodeCount: number;

    constructor(nodeCount: number, maxArcs: number) {
        this.nodeCount = nodeCount;
        this.head = new Int32Array(nodeCount).fill(-1);
        this.next = new Int32Array(maxArcs);
        this.to = new Int32Array(maxArcs);
        this.cap = new Float64Array(maxArcs);
        this.tr = new Float64Array(nodeCount);
        this.tag = new Int8Array(nodeCount);
        this.parent = new Int32Array(nodeCount).fill(NONE);
        this.ts = new Int32Array(nodeCount);
        this.dist = new Int32Array(nodeCount);
    }

    addArc(u: number, v: number, c: number): void {
        if (!(c > 0)) return;
        const a = this.arcCount;
        this.to[a] = v; this.cap[a] = c; this.next[a] = this.head[u]; this.head[u] = a;
        this.to[a + 1] = u; this.cap[a + 1] = 0; this.next[a + 1] = this.head[v]; this.head[v] = a + 1;
        this.arcCount += 2;
    }

    /** `w > 0`: source → v of capacity w; `w < 0`: v → sink of capacity −w. */
    addTerminal(v: number, w: number): void {
        this.tr[v] += w;
    }

    maxFlow(eps: number): number {
        const { head, next, to, cap, tr, tag, parent, ts, dist } = this;
        const n = this.nodeCount;
        const active: number[] = [];
        const inActive = new Uint8Array(n);
        const activate = (v: number): void => { if (!inActive[v]) { inActive[v] = 1; active.push(v); } };
        for (let v = 0; v < n; v++) {
            if (tr[v] > eps) { tag[v] = SOURCE; parent[v] = TERMINAL; ts[v] = 0; dist[v] = 1; activate(v); }
            else if (tr[v] < -eps) { tag[v] = SINK; parent[v] = TERMINAL; ts[v] = 0; dist[v] = 1; activate(v); }
        }
        let flow = 0;
        const orphans: number[] = [];
        let ah = 0;
        while (ah < active.length) {
            const p = active[ah++];
            inActive[p] = 0;
            if (tag[p] === FREE) continue;
            // Grow p's tree until it meets the other one.
            let mid = -1;
            for (let a = head[p]; a >= 0; a = next[a]) {
                const q = to[a];
                if (tag[p] === SOURCE) {
                    if (!(cap[a] > eps)) continue;
                    if (tag[q] === FREE) {
                        tag[q] = SOURCE; parent[q] = a ^ 1; ts[q] = ts[p]; dist[q] = dist[p] + 1; activate(q);
                    } else if (tag[q] === SINK) { mid = a; break; }
                } else {
                    if (!(cap[a ^ 1] > eps)) continue;
                    if (tag[q] === FREE) {
                        tag[q] = SINK; parent[q] = a ^ 1; ts[q] = ts[p]; dist[q] = dist[p] + 1; activate(q);
                    } else if (tag[q] === SOURCE) { mid = a ^ 1; break; }
                }
            }
            if (mid < 0) continue;
            // p stays active: it may meet the other tree again.
            activate(p);
            this.time++;
            // Augment along source-root … u → v … sink-root.
            const u = to[mid ^ 1], v = to[mid];
            let f = cap[mid];
            for (let x = u; ; ) {
                const a = parent[x];
                if (a === TERMINAL) { if (tr[x] < f) f = tr[x]; break; }
                if (cap[a ^ 1] < f) f = cap[a ^ 1];
                x = to[a];
            }
            for (let x = v; ; ) {
                const a = parent[x];
                if (a === TERMINAL) { if (-tr[x] < f) f = -tr[x]; break; }
                if (cap[a] < f) f = cap[a];
                x = to[a];
            }
            cap[mid] -= f; cap[mid ^ 1] += f;
            for (let x = u; ; ) {
                const a = parent[x];
                if (a === TERMINAL) {
                    tr[x] -= f;
                    if (!(tr[x] > eps)) { parent[x] = ORPHAN; orphans.push(x); }
                    break;
                }
                cap[a ^ 1] -= f; cap[a] += f;
                const up = to[a];
                if (!(cap[a ^ 1] > eps)) { parent[x] = ORPHAN; orphans.push(x); }
                x = up;
            }
            for (let x = v; ; ) {
                const a = parent[x];
                if (a === TERMINAL) {
                    tr[x] += f;
                    if (!(tr[x] < -eps)) { parent[x] = ORPHAN; orphans.push(x); }
                    break;
                }
                cap[a] -= f; cap[a ^ 1] += f;
                const up = to[a];
                if (!(cap[a] > eps)) { parent[x] = ORPHAN; orphans.push(x); }
                x = up;
            }
            flow += f;
            // Adopt the orphans.
            while (orphans.length > 0) {
                const o = orphans.pop()!;
                const side = tag[o];
                let best = NONE;
                let bestDist = Number.MAX_SAFE_INTEGER;
                for (let a = head[o]; a >= 0; a = next[a]) {
                    const q = to[a];
                    if (tag[q] !== side) continue;
                    // Residual q → o for the source tree, o → q for the sink tree.
                    if (!((side === SOURCE ? cap[a ^ 1] : cap[a]) > eps)) continue;
                    // Is q still rooted at a terminal?
                    let d = 0;
                    let x = q;
                    for (;;) {
                        if (ts[x] === this.time) { d += dist[x]; break; }
                        const pa = parent[x];
                        d++;
                        if (pa === TERMINAL) { ts[x] = this.time; dist[x] = 1; break; }
                        if (pa === ORPHAN || pa === NONE) { d = Number.MAX_SAFE_INTEGER; break; }
                        x = to[pa];
                    }
                    if (d === Number.MAX_SAFE_INTEGER) continue;
                    if (d < bestDist) { best = a; bestDist = d; }
                    // Stamp the path so later walks stop early.
                    for (let y = q, dy = d; ts[y] !== this.time; y = to[parent[y]], dy--) {
                        ts[y] = this.time; dist[y] = dy;
                    }
                }
                if (best !== NONE) {
                    parent[o] = best; ts[o] = this.time; dist[o] = bestDist + 1;
                    continue;
                }
                // No parent: o leaves its tree; its children are orphaned.
                for (let a = head[o]; a >= 0; a = next[a]) {
                    const q = to[a];
                    if (tag[q] !== side) continue;
                    if ((side === SOURCE ? cap[a ^ 1] : cap[a]) > eps) activate(q);
                    const pa = parent[q];
                    if (pa >= 0 && to[pa] === o) { parent[q] = ORPHAN; orphans.push(q); }
                }
                tag[o] = FREE;
                parent[o] = NONE;
            }
        }
        return flow;
    }

    /** After `maxFlow`: whether `v` is on the source side of the minimum cut. */
    isSourceSide(v: number): boolean {
        return this.tag[v] === SOURCE;
    }
}

// ─── QPBO ────────────────────────────────────────────────────────────

/**
 * Roof duality on a conditioned problem. Returns per free node 0, 1,
 * or -1 (unlabeled), and the lower bound on the energy.
 */
function qpbo(c: Conditioned, energy: BinaryEnergy): { partial: Int8Array; lowerBound: number } {
    const n = c.n;
    const net = new Float64Array(2 * n); // cost of var = 1, relative to var = 0
    let constant = 0;
    const graph = new FlowGraph(2 * n, 4 * c.pairs.length);
    const eps = TOLERANCES.grainCutResidual;

    // Unary: θ_p(x_p) on var p, θ_p(1 − y_p) on var n + p, each halved.
    for (let p = 0; p < n; p++) {
        if (!c.free[p]) continue;
        const a = c.u0[p] / 2, b = c.u1[p] / 2;
        constant += a + b;
        net[p] += b - a;
        net[n + p] += a - b;
    }
    // A submodular two-variable term (A, B, C, D) on (u, v) — Kolmogorov
    // & Zabih 2004: A + (C − A)·u + (D − C)·v + (B + C − A − D)·(1 − u)·v.
    const term = (u: number, v: number, A: number, B: number, C: number, D: number): void => {
        constant += A;
        net[u] += C - A;
        net[v] += D - C;
        graph.addArc(u, v, Math.max(0, B + C - A - D));
    };
    for (const k of c.pairs) {
        const i = energy.pairI[k], j = energy.pairJ[k];
        const A = energy.e00[k] / 2, B = energy.e01[k] / 2, C = energy.e10[k] / 2, D = energy.e11[k] / 2;
        if (A + D <= B + C) {
            term(i, j, A, B, C, D);           // θ(x_i, x_j)
            term(n + i, n + j, D, C, B, A);   // θ(1 − y_i, 1 − y_j)
        } else {
            term(i, n + j, B, A, D, C);       // θ(x_i, 1 − y_j)
            term(n + i, j, C, D, A, B);       // θ(1 − y_i, x_j)
        }
    }
    // A variable that costs `w` more at 1 cuts source → var (source side ⇔ 0).
    for (let v = 0; v < 2 * n; v++) {
        const w = net[v];
        if (w < 0) constant += w;
        if (w !== 0) graph.addTerminal(v, w);
    }
    const flow = graph.maxFlow(eps);
    const partial = new Int8Array(n).fill(-1);
    for (let p = 0; p < n; p++) {
        if (!c.free[p]) continue;
        const x = graph.isSourceSide(p) ? 0 : 1;
        const y = graph.isSourceSide(n + p) ? 0 : 1;
        if (x === 1 - y) partial[p] = x;
    }
    return { partial, lowerBound: c.constant + constant + flow };
}

// ─── Helpers for the unlabeled remainder ────────────────────────────

/** Deterministic 32-bit generator (mulberry32). */
function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Cost of pair `k` with `p` at `xp` and the other end at `y`. */
function pairCostAt(energy: BinaryEnergy, k: number, p: number, xp: number, y: number): number {
    if (energy.pairI[k] === p) return xp ? (y ? energy.e11[k] : energy.e10[k]) : (y ? energy.e01[k] : energy.e00[k]);
    return y ? (xp ? energy.e11[k] : energy.e10[k]) : (xp ? energy.e01[k] : energy.e00[k]);
}

/**
 * A lower bound from edge-disjoint odd cycles: every labeling pays at
 * least each pair's least cost and each node's least unary, and on a
 * cycle with an odd number of "prefer different" pairs at least one
 * pair sits in the relation it does not prefer.
 */
function oddCycleBound(energy: BinaryEnergy, c: Conditioned): number {
    let bound = c.constant;
    for (let p = 0; p < c.n; p++) if (c.free[p]) bound += Math.min(c.u0[p], c.u1[p]);
    const excess = new Float64Array(energy.pairI.length);
    for (const k of c.pairs) {
        const m = Math.min(energy.e00[k], energy.e01[k], energy.e10[k], energy.e11[k]);
        bound += m;
        const disliked = preference(energy, k) >= 0
            ? Math.min(energy.e01[k], energy.e10[k])
            : Math.min(energy.e00[k], energy.e11[k]);
        excess[k] = disliked - m;
    }
    const g = pairGraph(energy, p => c.free[p] === 1);
    const all = Int32Array.from({ length: c.n }, (_, p) => p);
    const forest = colourForest(energy, g, all);
    const cycles: number[][] = [];
    for (const k of forest.conflicts) {
        let i = energy.pairI[k], j = energy.pairJ[k];
        const cycle = [k];
        while (i !== j) {
            if (forest.depth[i] >= forest.depth[j]) {
                const pk = forest.parentPair[i]; cycle.push(pk);
                i = energy.pairI[pk] === i ? energy.pairJ[pk] : energy.pairI[pk];
            } else {
                const pk = forest.parentPair[j]; cycle.push(pk);
                j = energy.pairI[pk] === j ? energy.pairJ[pk] : energy.pairI[pk];
            }
        }
        cycles.push(cycle);
    }
    cycles.sort((a, b) => a.length - b.length);
    const used = new Uint8Array(energy.pairI.length);
    for (const cycle of cycles) {
        if (cycle.some(k => used[k])) continue;
        let m = Infinity;
        for (const k of cycle) { used[k] = 1; if (excess[k] < m) m = excess[k]; }
        bound += m;
    }
    return bound;
}

/**
 * Minimum labeling of a binary energy, with a lower bound and whether
 * it is proved optimal. Fixed nodes keep their labels.
 * @internal
 */
export function solveBinaryLabelling(
    energy: BinaryEnergy,
    options?: BinaryLabellingOptions,
): BinaryLabellingResult {
    const n = energy.nodeCount;
    const eps = TOLERANCES.grainCutResidual;
    const c = condition(energy, energy.fixed);
    const { partial, lowerBound: roofBound } = qpbo(c, energy);

    const labels = new Uint8Array(n);
    const open = new Uint8Array(n);
    let unlabelledCount = 0;
    for (let p = 0; p < n; p++) {
        if (!c.free[p]) labels[p] = energy.fixed![p];
        else if (partial[p] >= 0) labels[p] = partial[p];
        else { open[p] = 1; unlabelledCount++; }
    }
    if (unlabelledCount === 0) {
        return {
            labels, energy: evaluateBinaryEnergy(energy, labels), lowerBound: roofBound,
            optimal: true, unlabelledCount, method: 'min-cut', blockRounds: 0,
        };
    }

    // Unaries of the open nodes conditioned on every labeled node, and
    // the pairs among open nodes.
    const cu0 = Float64Array.from(c.u0);
    const cu1 = Float64Array.from(c.u1);
    const adjStart = new Int32Array(n + 1);
    const openPairs: number[] = [];
    for (const k of c.pairs) {
        const i = energy.pairI[k], j = energy.pairJ[k];
        if (open[i] && open[j]) { openPairs.push(k); adjStart[i + 1]++; adjStart[j + 1]++; }
        else if (open[i]) { const b = labels[j]; cu0[i] += b ? energy.e01[k] : energy.e00[k]; cu1[i] += b ? energy.e11[k] : energy.e10[k]; }
        else if (open[j]) { const a = labels[i]; cu0[j] += a ? energy.e10[k] : energy.e00[k]; cu1[j] += a ? energy.e11[k] : energy.e01[k]; }
    }
    for (let p = 0; p < n; p++) adjStart[p + 1] += adjStart[p];
    const adjPair = new Int32Array(adjStart[n]);
    const cursor = adjStart.slice(0, n);
    for (const k of openPairs) {
        adjPair[cursor[energy.pairI[k]]++] = k;
        adjPair[cursor[energy.pairJ[k]]++] = k;
    }
    const other = (k: number, p: number): number => (energy.pairI[k] === p ? energy.pairJ[k] : energy.pairI[k]);
    /** Energy change of flipping open node `p` given the current labels. */
    const flipDelta = (p: number): number => {
        const x = labels[p];
        let d = x ? cu0[p] - cu1[p] : cu1[p] - cu0[p];
        for (let a = adjStart[p]; a < adjStart[p + 1]; a++) {
            const k = adjPair[a];
            const y = labels[other(k, p)];
            d += pairCostAt(energy, k, p, 1 - x, y) - pairCostAt(energy, k, p, x, y);
        }
        return d;
    };

    let method: BinaryLabellingResult['method'] = 'qpbo+exhaustive';
    let optimal = true;
    const seen = new Uint8Array(n);
    const large: number[] = [];
    for (let root = 0; root < n; root++) {
        if (!open[root] || seen[root]) continue;
        const comp: number[] = [root];
        seen[root] = 1;
        for (let h = 0; h < comp.length; h++) {
            const p = comp[h];
            for (let a = adjStart[p]; a < adjStart[p + 1]; a++) {
                const q = other(adjPair[a], p);
                if (!seen[q]) { seen[q] = 1; comp.push(q); }
            }
        }
        if (comp.length > EXHAUSTIVE_COMPONENT_LIMIT) { large.push(...comp); continue; }
        // All-zero start: every pair inside the component sits at e00.
        let cur = 0;
        for (const p of comp) {
            labels[p] = 0;
            cur += cu0[p];
            for (let a = adjStart[p]; a < adjStart[p + 1]; a++) if (energy.pairI[adjPair[a]] === p) cur += energy.e00[adjPair[a]];
        }
        let best = cur, bestCode = 0, code = 0;
        for (let s = 1; s < 1 << comp.length; s++) {
            // Gray code: flip the lowest set bit of s.
            const bit = 31 - Math.clz32(s & -s);
            cur += flipDelta(comp[bit]);
            labels[comp[bit]] ^= 1;
            code ^= 1 << bit;
            if (cur < best) { best = cur; bestCode = code; }
        }
        for (let b = 0; b < comp.length; b++) labels[comp[b]] = (bestCode >> b) & 1;
    }

    let rounds = 0;
    let lowerBound = roofBound;
    if (large.length > 0) {
        method = 'qpbo+block-cut';
        optimal = false;
        const random = rng(options?.seed ?? 1);
        const icm = (): void => {
            for (let improved = true; improved;) {
                improved = false;
                for (const p of large) if (flipDelta(p) < -eps) { labels[p] ^= 1; improved = true; }
            }
        };
        // Greedy sweep: breadth-first from the most anchored node of each
        // component, each node taking its cheaper label given the nodes
        // already set.
        const set = new Uint8Array(n);
        const order = [...large].sort((a, b) => Math.abs(cu1[b] - cu0[b]) - Math.abs(cu1[a] - cu0[a]));
        for (const root of order) {
            if (set[root]) continue;
            const queue = [root];
            set[root] = 1;
            for (let h = 0; h < queue.length; h++) {
                const p = queue[h];
                let e0 = cu0[p], e1 = cu1[p];
                for (let a = adjStart[p]; a < adjStart[p + 1]; a++) {
                    const k = adjPair[a], q = other(k, p);
                    if (set[q] === 2) { e0 += pairCostAt(energy, k, p, 0, labels[q]); e1 += pairCostAt(energy, k, p, 1, labels[q]); }
                    else if (!set[q]) { set[q] = 1; queue.push(q); }
                }
                labels[p] = e1 < e0 ? 1 : 0;
                set[p] = 2;
            }
        }
        icm();

        // Block min-cut moves.
        const inLarge = new Uint8Array(n);
        for (const p of large) inLarge[p] = 1;
        const g = pairGraph(energy, p => inLarge[p] === 1);
        const maxRounds = options?.blockRounds ?? 60;
        const patience = options?.blockPatience ?? 6;
        let current = evaluateBinaryEnergy(energy, labels);
        const fixedRound = new Int8Array(n);
        const roots = Int32Array.from(large);
        for (let stall = 0; rounds < maxRounds && stall < patience; rounds++) {
            for (let s = roots.length - 1; s > 0; s--) {
                const t = Math.floor(random() * (s + 1));
                const tmp = roots[s]; roots[s] = roots[t]; roots[t] = tmp;
            }
            const forest = colourForest(energy, g, roots, random);
            for (let p = 0; p < n; p++) fixedRound[p] = inLarge[p] ? -1 : labels[p];
            for (const k of forest.conflicts) {
                const i = energy.pairI[k], j = energy.pairJ[k];
                if (fixedRound[i] >= 0 || fixedRound[j] >= 0) continue;
                const pick = random() < 0.5 ? i : j;
                fixedRound[pick] = labels[pick];
            }
            const block = qpbo(condition(energy, fixedRound), energy).partial;
            const candidate = Uint8Array.from(labels);
            for (const p of large) if (block[p] >= 0) candidate[p] = block[p];
            const e = evaluateBinaryEnergy(energy, candidate);
            if (e < current - eps) { labels.set(candidate); current = e; stall = 0; } else stall++;
        }
        icm();
        lowerBound = Math.max(roofBound, oddCycleBound(energy, c));
    }

    return {
        labels,
        energy: evaluateBinaryEnergy(energy, labels),
        lowerBound,
        optimal,
        unlabelledCount,
        method,
        blockRounds: rounds,
    };
}
