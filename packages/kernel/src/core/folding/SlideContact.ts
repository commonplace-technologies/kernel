/**
 * Sliding contact for a flexible fold (`fold` with `contact: 'slide'`):
 * panels that meet slide along each other and never pass through. Each
 * place two panels meet is a one-sided condition on the sheet's vertex
 * positions, the signed distance across the contact kept at least a gap:
 *
 * - **corner on face**: a vertex of one panel against a triangle of
 *   another, the distance along the triangle's normal;
 * - **edge on edge**: two panel sides crossing like an X, the distance
 *   along their common normal, between their closest points.
 *
 * The side each pair keeps is the side it stood on before it met. The
 * conditions form an active set (Nocedal and Wright, *Numerical
 * Optimization*, 2006, ch. 16): a condition joins when a step would
 * break it ({@link SlideContact.find}), is held in the flexible solver's
 * exact projection only while the step's trial position breaks it (so a
 * pair the fold pulls apart leaves, the Karush–Kuhn–Tucker sign test for
 * a projection), and is dropped once its pair stands apart or slides off
 * the other's edge. Frictionless: nothing holds a pair from sliding.
 *
 * The contact check (`PanelContact`) still runs after every step as the
 * safety net: a step that ends crossed is refused, never kept.
 *
 * Pure arithmetic on typed arrays.
 *
 * @module
 */
import type { FoldSheet } from './FoldSheet';
import { hypot3 } from '../math/hypot';
import { appendFileSync } from 'node:fs';
/** Phase 0 debug log. */
export function slipLog(...a: unknown[]): void { if (process.env.SLIDE_DEBUG) appendFileSync('/tmp/slip.log', a.map(String).join(' ') + '\n'); }

/**
 * One contact condition. `kind` 0: vertex `v[0]` against triangle
 * `v[1] v[2] v[3]`; 1: edge `v[0] v[1]` against edge `v[2] v[3]`.
 * `side` is the sign of the distance the pair keeps.
 * @internal
 */
export interface SlideRow {
    readonly kind: 0 | 1 | 2;
    readonly v: readonly [number, number, number, number];
    readonly side: number;
    readonly key: number;
}

/** How far outside a triangle (barycentric) or past a side's end (a part of it) a contact still holds. */
const INSIDE = 1e-3;
/** Sides crossing nearer an end than this part of them are left to the corner there against the other's face. */
const EDGE_INSIDE = +(process.env.SLIP_EDGE_INSIDE ?? 0.02);
/** A pair standing apart by more than this part of the sheet's size leaves the active set. */
const APART = 1e-2;

/**
 * The contact conditions of one sheet.
 * @internal
 */
export class SlideContact {
    /** Every triangle a vertex may meet, 3 vertex indices each (a four-sided panel both ways, it may twist). */
    private readonly tris: Int32Array;
    /** Each triangle's panel. */
    private readonly triPanel: Int32Array;
    /** Panel sides, 2 vertex indices each, and the panels each belongs to (one or two). */
    private readonly edges: Int32Array;
    /** For each vertex, the panels it may not meet: its own and those across a crease from them. */
    private readonly near: Set<number>[];
    /** For each edge, the panels it may not meet, and its own panels. */
    private readonly edgeNear: Set<number>[];
    private readonly edgePanels: number[][];
    private readonly restPos: ArrayLike<number>;
    /** Each vertex's neighbors along panel sides. */
    private readonly sideOf: Set<number>[];
    private readonly loops: number[][];
    /** Each vertex's panels. */
    private own: number[][] = [];
    /** Each panel's first triangle (its front, by its loop's turn). */
    private readonly panelTri: Int32Array;
    /** Each panel and those across a crease from it. */
    private readonly near2: Set<number>[];
    private readonly nv: number;
    readonly gap: number;
    private readonly scale: number;
    /** The side each pair stood on when last apart, by key. */
    private readonly sides = new Map<number, number>();
    /** The conditions in the active set. */
    rows: SlideRow[] = [];

    /** `gap`: the least distance a pair keeps, model units. */
    constructor(sheet: FoldSheet, gap: number) {
        this.nv = sheet.vertexIds.length;
        this.loops = sheet.panelVertices.map((l) => [...l]);
        this.restPos = sheet.positions;
        this.gap = gap;
        this.scale = sheet.scale;
        const tris: number[] = [], triPanel: number[] = [];
        sheet.panelVertices.forEach((loop, p) => {
            if (loop.length === 4) {
                tris.push(loop[0], loop[1], loop[2], loop[0], loop[2], loop[3], loop[1], loop[2], loop[3], loop[1], loop[3], loop[0]);
                triPanel.push(p, p, p, p);
                return;
            }
            for (let k = 1; k + 1 < loop.length; k++) { tris.push(loop[0], loop[k], loop[k + 1]); triPanel.push(p); }
        });
        this.tris = Int32Array.from(tris);
        this.panelTri = new Int32Array(sheet.panelVertices.length).fill(-1);
        triPanel.forEach((p, t) => { if (this.panelTri[p] < 0) this.panelTri[p] = t; });
        this.triPanel = Int32Array.from(triPanel);
        const joined: Set<number>[] = sheet.panelVertices.map((_, p) => new Set([p]));
        for (const c of sheet.creases) { joined[c.out].add(c.in); joined[c.in].add(c.out); }
        this.near2 = joined;
        // A vertex may meet panel q when one of its panels is neither q nor across a crease from it.
        const own: number[][] = this.own = Array.from({ length: this.nv }, () => []);
        sheet.panelVertices.forEach((loop, p) => { for (const v of loop) own[v].push(p); });
        this.near = own.map((ps) => {
            const out = new Set<number>();
            for (let q = 0; q < sheet.panelVertices.length; q++) if (ps.includes(q) || ps.every((p) => joined[p].has(q))) out.add(q);
            return out;
        });
        const edgeAt = new Map<number, number>();
        const edges: number[] = [];
        this.edgeNear = [];
        this.edgePanels = [];
        sheet.panelVertices.forEach((loop, p) => {
            for (let k = 0; k < loop.length; k++) {
                const a = loop[k], b = loop[(k + 1) % loop.length];
                const key = a < b ? a * this.nv + b : b * this.nv + a;
                let e = edgeAt.get(key);
                if (e === undefined) { e = edges.length / 2; edgeAt.set(key, e); edges.push(a, b); this.edgeNear.push(new Set()); this.edgePanels.push([]); }
                this.edgePanels[e].push(p);
                for (const q of joined[p]) this.edgeNear[e].add(q);
            }
        });
        this.edges = Int32Array.from(edges);
        this.sideOf = Array.from({ length: this.nv }, () => new Set<number>());
        for (let e = 0; e < edges.length; e += 2) { this.sideOf[edges[e]].add(edges[e + 1]); this.sideOf[edges[e + 1]].add(edges[e]); }
    }

    /**
     * The conditions a step from `x0` to `x1` breaks that are not yet in
     * the active set, added to it; how many.
     */
    find(x0: Float64Array, x1: Float64Array): number {
        const held = new Set(this.rows.map((r) => r.key));
        const mid = new Float64Array(x0.length);
        let added = 0;
        const g = new Float64Array(12);
        const dbg = process.env.SLIDE_DEBUG ? [] as string[] : null;
        const consider = (kind: 0 | 1 | 2, v: [number, number, number, number], key: number, excluded = false) => {
            if (held.has(key)) return;
            if (dbg) {
                const a0 = distance(kind, v, x0, g), a1 = distance(kind, v, x1, g);
                if (a1.inside >= -INSIDE && Math.sign(a0.d) !== Math.sign(a1.d) && Math.abs(a0.d) < 0.1 * this.scale) dbg.push(`${excluded ? 'X' : ''}${kind}:${v.join('/')} d0 ${a0.d.toExponential(2)} d1 ${a1.d.toExponential(2)} in0 ${a0.inside.toFixed(3)} in1 ${a1.inside.toFixed(3)}`);
            }
            if (excluded) return;
            const f0 = distance(kind, v, x0, g);
            const side = Math.abs(f0.d) > this.gap / 100 ? Math.sign(f0.d) : this.sides.get(key) ?? (process.env.SLIP_ORDER ? this.ordered(kind, v, x0) : 0);
            if (!side) return;
            const f1 = distance(kind, v, x1, g);
            if (side * f1.d >= this.gap) return;
            const floor = kind === 1 ? EDGE_INSIDE : -INSIDE;
            if (!(f1.inside >= floor)) {
                // Crossed within the step and slid off since: read where it crossed (linearly between the ends).
                if (!(side * f0.d >= this.gap / 2) || !Number.isFinite(f1.d)) return;
                const t = (side * f0.d - this.gap) / (side * f0.d - side * f1.d);
                for (const i of v) for (let a = 0; a < 3; a++) mid[i * 3 + a] = x0[i * 3 + a] + t * (x1[i * 3 + a] - x0[i * 3 + a]);
                if (!(distance(kind, v, mid, g).inside >= floor)) return;
            }
            this.rows.push({ kind, v, side, key });
            if (process.env.SLIDE_DEBUG) slipLog('rest', v.map((i) => [this.restPos[i * 3], this.restPos[i * 3 + 1]].map((c) => c.toFixed(3)).join(',')).join(' | '), 'now', v.map((i) => [x1[i * 3], x1[i * 3 + 1], x1[i * 3 + 2]].map((c) => c.toFixed(4)).join(',')).join(' | '), 'panels', v.map((i) => this.own[i].join('.')).join(' '));
            if (process.env.SLIDE_DEBUG) slipLog('add', kind, v.join('/'), 'side', side, 'f0', f0.d.toExponential(2), 'f1', f1.d.toExponential(2), 'in', f1.inside.toFixed(3), 'gap', this.gap.toExponential(2));
            held.add(key);
            added++;
        };
        const nt = this.tris.length / 3;
        for (let v = 0; v < this.nv; v++) {
            for (let t = 0; t < nt; t++) {
                const tv = [this.tris[t * 3], this.tris[t * 3 + 1], this.tris[t * 3 + 2]];
                if (tv.includes(v)) continue;
                const excluded = this.near[v].has(this.triPanel[t]);
                consider(0, [v, tv[0], tv[1], tv[2]], v * nt + t, excluded);
                // Panels that share a corner turn through each other about it: v against the wedge at a corner it shares a side with.
                for (let c = 0; c < 3; c++) {
                    if (!this.sideOf[v].has(tv[c])) continue;
                    consider(2, [v, tv[c], tv[(c + 1) % 3], tv[(c + 2) % 3]], this.nv * nt + v * nt * 3 + t * 3 + c, excluded);
                }
            }
        }
        const ne = this.edges.length / 2;
        const joined = (p: number, q: number) => this.near2[p].has(q);
        for (let i = 0; i < ne; i++) {
            for (let j = i + 1; j < ne; j++) {
                const a = this.edges[i * 2], b = this.edges[i * 2 + 1], c = this.edges[j * 2], d = this.edges[j * 2 + 1];
                if (a === c || a === d || b === c || b === d) continue;
                consider(1, [a, b, c, d], -1 - (i * ne + j), this.edgePanels[j].some((q) => this.edgePanels[i].includes(q)) || !this.edgePanels[j].some((q) => this.edgePanels[i].some((p) => !joined(p, q))));
            }
        }
        if (dbg) slipLog('find', dbg.length, dbg.slice(0, 12).join('\n'));
        if (dbg && !added) {
            const met: number[] = (globalThis as any).__slipMet ?? [];
            slipLog('met panels', met.join(','), met.map((p) => this.loops[p].join('/')).join(' ; '));
            for (const p of met) for (const q of met) {
                if (p >= q) continue;
                const pl = this.loops[p], ql = this.loops[q];
                for (let i = 0; i < pl.length; i++) for (let j = 0; j < ql.length; j++) {
                    const vv = [pl[i], pl[(i + 1) % pl.length], ql[j], ql[(j + 1) % ql.length]];
                    if (new Set(vv).size < 4) continue;
                    const a0 = distance(1, vv, x0, g), a1 = distance(1, vv, x1, g);
                    slipLog('  ee', p, q, vv.join('/'), 'd0', a0.d.toExponential(2), 'd1', a1.d.toExponential(2), 'in0', a0.inside.toFixed(3), 'in1', a1.inside.toFixed(3));
                }
                const pv = this.loops[p], qv = this.loops[q];
                for (const v of pv) {
                    if (qv.includes(v)) continue;
                    for (let t = 0; t < this.triPanel.length; t++) {
                        if (this.triPanel[t] !== q) continue;
                        const vv = [v, this.tris[t * 3], this.tris[t * 3 + 1], this.tris[t * 3 + 2]];
                        const a0 = distance(0, vv, x0, g), a1 = distance(0, vv, x1, g);
                        slipLog('  vf', vv.join('/'), 'd0', a0.d.toExponential(2), 'd1', a1.d.toExponential(2), 'in0', a0.inside.toFixed(3), 'in1', a1.inside.toFixed(3), 'near', this.near[v].has(q));
                    }
                }
            }
        }
        return added;
    }

    /** Phase 0 stand-in for a stated over/under: the lower-numbered panel lies in front of the other. */
    private ordered(kind: 0 | 1 | 2, v: readonly number[], x: Float64Array): number {
        const g = new Float64Array(12);
        if (kind === 0) {
            // Vertex v[0] against a triangle of panel q, whose normal the distance is measured along.
            const t = this.tris; let q = -1;
            for (let k = 0; k < this.triPanel.length; k++) if (t[k * 3] === v[1] && t[k * 3 + 1] === v[2] && t[k * 3 + 2] === v[3]) { q = this.triPanel[k]; break; }
            const p = Math.min(...this.own[v[0]].filter((a) => !this.near2[a].has(q)));
            return p < q ? 1 : -1;
        }
        if (!process.env.SLIP_ORDER_EDGES) return 0;
        const e = this.edgePairPanels(v);
        if (!e) return 0;
        const [p, q] = e;
        const tq = this.panelTri[q];
        distance(0, [v[0], this.tris[tq * 3], this.tris[tq * 3 + 1], this.tris[tq * 3 + 2]], x, g);
        // g[0..2] is q's unit normal; n is the edges' common normal.
        const n = edgeNormal(v, x);
        const along = n[0] * g[0] + n[1] * g[1] + n[2] * g[2];
        if (Math.abs(along) < 1e-3) return 0;
        // Edge v[0]v[1] (panel p) in front of v[2]v[3] (panel q) when p < q: (r − p)·N_q < 0.
        return (p < q ? -1 : 1) * Math.sign(along);
    }

    private edgePairPanels(v: readonly number[]): [number, number] | null {
        const pe = this.own[v[0]].filter((a) => this.own[v[1]].includes(a));
        const pf = this.own[v[2]].filter((a) => this.own[v[3]].includes(a));
        for (const a of pe) for (const b of pf) if (a !== b && !this.near2[a].has(b)) return [a, b];
        return null;
    }

    /**
     * At an accepted state: keep the side of every pair in the active set
     * that stands clear, and drop the pairs apart or slid off each other.
     */
    accept(x: Float64Array): void {
        const g = new Float64Array(12);
        this.rows = this.rows.filter((r) => {
            const f = distance(r.kind, r.v, x, g);
            if (r.side * f.d > APART * this.scale || f.inside < -INSIDE) return false;
            return true;
        });
    }

    /**
     * Remember which side of each other close pairs stand on now (`x` an
     * accepted state), for pairs that come to touch before they cross.
     */
    remember(x: Float64Array): void {
        // Only pairs in the active set need it: a pair found by find()
        // stood clear at the step's start, and its side is read there.
        const g = new Float64Array(12);
        for (const r of this.rows) {
            const f = distance(r.kind, r.v, x, g);
            if (Math.abs(f.d) > this.gap) this.sides.set(r.key, Math.sign(f.d));
        }
    }

    /**
     * Row `r`'s value at `x`: the distance kept past the gap (negative:
     * broken), its gradient into `g` (12 numbers: the four vertices'),
     * and whether the pair still meets (inside the triangle, between the
     * sides' ends).
     */
    value(r: SlideRow, x: Float64Array, g: Float64Array): { value: number; meets: boolean } {
        const f = distance(r.kind, r.v, x, g);
        for (let k = 0; k < 12; k++) g[k] *= r.side;
        return { value: r.side * f.d - this.gap, meets: f.inside >= (r.kind === 1 ? EDGE_INSIDE / 2 : -INSIDE) };
    }
}

/**
 * The signed distance of a contact pair at `x`, its gradient into `g`
 * (the normal held fixed, the usual contact Jacobian), and how far inside
 * the pair meets (least barycentric weight, or least of the closest
 * points' parameters from either end).
 */
function distance(kind: 0 | 1 | 2, v: readonly number[], x: Float64Array, g: Float64Array): { d: number; inside: number } {
    g.fill(0);
    if (kind !== 1) {
        const p = v[0] * 3, a = v[1] * 3, b = v[2] * 3, c = v[3] * 3;
        const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
        const wx = x[c] - x[a], wy = x[c + 1] - x[a + 1], wz = x[c + 2] - x[a + 2];
        let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
        const n = hypot3(nx, ny, nz);
        if (!(n > 0)) return { d: Infinity, inside: -Infinity };
        nx /= n; ny /= n; nz /= n;
        const px = x[p] - x[a], py = x[p + 1] - x[a + 1], pz = x[p + 2] - x[a + 2];
        const d = nx * px + ny * py + nz * pz;
        // Barycentric weights of the foot of the perpendicular.
        const qx = px - d * nx, qy = py - d * ny, qz = pz - d * nz;
        const uu = ux * ux + uy * uy + uz * uz, uw = ux * wx + uy * wy + uz * wz, ww = wx * wx + wy * wy + wz * wz;
        const qu = qx * ux + qy * uy + qz * uz, qw = qx * wx + qy * wy + qz * wz;
        const det = uu * ww - uw * uw;
        const wb = (qu * ww - qw * uw) / det, wc = (qw * uu - qu * uw) / det, wa = 1 - wb - wc;
        const ws = [1, -wa, -wb, -wc];
        for (let s = 0; s < 4; s++) { g[s * 3] = ws[s] * nx; g[s * 3 + 1] = ws[s] * ny; g[s * 3 + 2] = ws[s] * nz; }
        // Kind 2: the triangle's first corner is a corner the vertex shares a side with; it meets anywhere in the wedge there.
        return { d, inside: kind === 2 ? Math.min(wb, wc) : Math.min(wa, wb, wc) };
    }
    const p = v[0] * 3, q = v[1] * 3, r = v[2] * 3, t = v[3] * 3;
    const ux = x[q] - x[p], uy = x[q + 1] - x[p + 1], uz = x[q + 2] - x[p + 2];
    const wx = x[t] - x[r], wy = x[t + 1] - x[r + 1], wz = x[t + 2] - x[r + 2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const n = hypot3(nx, ny, nz);
    const lu = hypot3(ux, uy, uz), lw = hypot3(wx, wy, wz);
    if (!(n > 1e-9 * lu * lw)) return { d: Infinity, inside: -Infinity };
    nx /= n; ny /= n; nz /= n;
    const sx = x[r] - x[p], sy = x[r + 1] - x[p + 1], sz = x[r + 2] - x[p + 2];
    const d = nx * sx + ny * sy + nz * sz;
    // Closest points: p + α u, r + β w.
    const uu = lu * lu, ww = lw * lw, uw = ux * wx + uy * wy + uz * wz;
    const su = sx * ux + sy * uy + sz * uz, sw = sx * wx + sy * wy + sz * wz;
    const det = uu * ww - uw * uw;
    const alpha = (su * ww - sw * uw) / det, beta = (su * uw - sw * uu) / det;
    const ws = [-(1 - alpha), -alpha, 1 - beta, beta];
    for (let s = 0; s < 4; s++) { g[s * 3] = ws[s] * nx; g[s * 3 + 1] = ws[s] * ny; g[s * 3 + 2] = ws[s] * nz; }
    return { d, inside: Math.min(alpha, 1 - alpha, beta, 1 - beta) };
}

function edgeNormal(v: readonly number[], x: Float64Array): [number, number, number] {
    const p = v[0] * 3, q = v[1] * 3, r = v[2] * 3, t = v[3] * 3;
    const ux = x[q] - x[p], uy = x[q + 1] - x[p + 1], uz = x[q + 2] - x[p + 2];
    const wx = x[t] - x[r], wy = x[t + 1] - x[r + 1], wz = x[t + 2] - x[r + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const n = hypot3(nx, ny, nz) || 1;
    return [nx / n, ny / n, nz / n];
}
