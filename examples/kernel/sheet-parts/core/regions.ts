/**
 * Regions: the patches of the model, each to become one flat part.
 *
 * First the model is split at its sharp edges (two triangles meeting at
 * more than the given angle) and at its open edges, by flood fill. Then,
 * while there are fewer regions than asked for, the region that strays
 * most from flat is split in two by Variational Shape Approximation
 * (Cohen-Steiner, Alliez and Desbrun, 2004): two normal proxies, each
 * grown over the region by a priority-queue flood (Lloyd iteration), so
 * each half is one connected piece facing one way.
 */
import { heNext, triNormal, type MeshTopology } from './mesh';
import { dot, unit, type V3 } from './vec';

export interface Regions {
    /** Region of each triangle. */
    of: Int32Array;
    count: number;
}

/** Split at sharp and open edges. */
export function sharpRegions(top: MeshTopology, sharpDeg: number): Regions {
    const cosLimit = Math.cos((sharpDeg * Math.PI) / 180);
    const of = new Int32Array(top.nT).fill(-1);
    let count = 0;
    const stack: number[] = [];
    for (let s = 0; s < top.nT; s++) {
        if (of[s] >= 0) continue;
        of[s] = count; stack.push(s);
        while (stack.length) {
            const t = stack.pop()!;
            for (let k = 0; k < 3; k++) {
                const tw = top.twin[3 * t + k];
                if (tw < 0) continue;
                const u = Math.floor(tw / 3);
                if (of[u] >= 0) continue;
                if (dot(triNormal(top, t), triNormal(top, u)) < cosLimit) continue;
                of[u] = count; stack.push(u);
            }
        }
        count++;
    }
    return { of, count };
}

/** Area-weighted mean normal of a set of triangles. */
function meanNormal(top: MeshTopology, tris: number[]): V3 {
    const n: V3 = [0, 0, 0];
    for (const t of tris) for (let k = 0; k < 3; k++) n[k] += top.normal[3 * t + k] * top.area[t];
    return unit(n);
}

/** How far a set of triangles is from flat: Σ area · |n − proxy|² (the L²,¹ metric of VSA). */
function flatnessError(top: MeshTopology, tris: number[], proxy: V3): number {
    let e = 0;
    for (const t of tris) e += top.area[t] * 2 * (1 - dot(triNormal(top, t), proxy));
    return e;
}

/** A binary heap of (cost, triangle, label). */
class Heap {
    private items: [number, number, number][] = [];
    get size(): number { return this.items.length; }
    push(x: [number, number, number]): void {
        const a = this.items; a.push(x);
        let i = a.length - 1;
        while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
    }
    pop(): [number, number, number] {
        const a = this.items; const top = a[0]; const last = a.pop()!;
        if (a.length) {
            a[0] = last; let i = 0;
            for (;;) {
                const l = 2 * i + 1, r = l + 1; let m = i;
                if (l < a.length && a[l][0] < a[m][0]) m = l;
                if (r < a.length && a[r][0] < a[m][0]) m = r;
                if (m === i) break;
                [a[m], a[i]] = [a[i], a[m]]; i = m;
            }
        }
        return top;
    }
}

/** Split one region in two by VSA; null when it will not split. */
function splitTwo(top: MeshTopology, of: Int32Array, region: number, tris: number[]): [number[], number[]] | null {
    if (tris.length < 4) return null;
    const mean = meanNormal(top, tris);
    let seedA = tris[0], worst = Infinity;
    for (const t of tris) { const d = dot(triNormal(top, t), mean); if (d < worst) { worst = d; seedA = t; } }
    let seedB = tris[0]; worst = Infinity;
    const nA = triNormal(top, seedA);
    for (const t of tris) { const d = dot(triNormal(top, t), nA); if (d < worst) { worst = d; seedB = t; } }
    if (seedA === seedB) return null;
    let proxies: V3[] = [nA, triNormal(top, seedB)];
    let seeds = [seedA, seedB];
    let label = new Map<number, number>();
    for (let iter = 0; iter < 6; iter++) {
        label = new Map();
        const heap = new Heap();
        seeds.forEach((s, i) => heap.push([0, s, i]));
        while (heap.size) {
            const [, t, i] = heap.pop();
            if (label.has(t)) continue;
            label.set(t, i);
            for (let k = 0; k < 3; k++) {
                const tw = top.twin[3 * t + k];
                if (tw < 0) continue;
                const u = Math.floor(tw / 3);
                if (of[u] !== region || label.has(u)) continue;
                heap.push([top.area[u] * (1 - dot(triNormal(top, u), proxies[i])), u, i]);
            }
        }
        const parts: number[][] = [[], []];
        for (const [t, i] of label) parts[i].push(t);
        if (parts[0].length === 0 || parts[1].length === 0) return null;
        proxies = parts.map((p) => meanNormal(top, p));
        seeds = parts.map((p, i) => {
            let best = p[0], c = Infinity;
            for (const t of p) { const d = 1 - dot(triNormal(top, t), proxies[i]); if (d < c) { c = d; best = t; } }
            return best;
        });
    }
    const parts: [number[], number[]] = [[], []];
    for (const [t, i] of label) parts[i].push(t);
    // A triangle the floods never reached (cut off by the region's own shape) stays with the first half.
    if (label.size < tris.length) for (const t of tris) if (!label.has(t)) parts[0].push(t);
    return parts[0].length && parts[1].length ? parts : null;
}

/** Refine the sharp-edge regions until there are `target` of them (or none will split further). */
export function refineRegions(top: MeshTopology, base: Regions, target: number): Regions {
    const of = Int32Array.from(base.of);
    let count = base.count;
    const stuck = new Set<number>();
    while (count < target) {
        const members: number[][] = Array.from({ length: count }, () => []);
        for (let t = 0; t < top.nT; t++) members[of[t]].push(t);
        let pick = -1, worst = 1e-12;
        for (let r = 0; r < count; r++) {
            if (stuck.has(r)) continue;
            const e = flatnessError(top, members[r], meanNormal(top, members[r]));
            if (e > worst) { worst = e; pick = r; }
        }
        if (pick < 0) break;
        const halves = splitTwo(top, of, pick, members[pick]);
        if (!halves) { stuck.add(pick); continue; }
        for (const t of halves[1]) of[t] = count;
        count++;
    }
    return { of, count };
}

/** The triangles of each region. */
export function regionMembers(regions: Regions, nT: number): number[][] {
    const members: number[][] = Array.from({ length: regions.count }, () => []);
    for (let t = 0; t < nT; t++) members[regions.of[t]].push(t);
    return members;
}

/** The half-edge leaving `v` in triangle `t`. */
export function outOf(top: MeshTopology, t: number, v: number): number {
    for (let k = 0; k < 3; k++) if (top.mesh.tri[3 * t + k] === v) return 3 * t + k;
    return -1;
}
export { heNext };

/** Split one region in two by VSA, in place on a copy; returns the same regions when it will not split. */
export function splitRegion(top: MeshTopology, regions: Regions, r: number): Regions {
    const tris: number[] = [];
    for (let t = 0; t < top.nT; t++) if (regions.of[t] === r) tris.push(t);
    const halves = splitTwo(top, regions.of, r, tris);
    if (!halves) return regions;
    const of = Int32Array.from(regions.of);
    for (const t of halves[1]) of[t] = regions.count;
    return { of, count: regions.count + 1 };
}

/**
 * Fold slivers into a neighbor: a region under `minShare` of the model's
 * area joins the neighbor it shares the longest border with. Fine fillets cross the sharp-edge angle in many
 * small steps; this keeps them from becoming parts of their own.
 */
export function mergeSmall(top: MeshTopology, regions: Regions, minShare: number): Regions {
    const of = Int32Array.from(regions.of);
    let total = 0;
    for (let t = 0; t < top.nT; t++) total += top.area[t];
    for (let pass = 0; pass < 8; pass++) {
        const area = new Float64Array(regions.count), count = new Int32Array(regions.count);
        for (let t = 0; t < top.nT; t++) { area[of[t]] += top.area[t]; count[of[t]]++; }
        let changed = false;
        const order = [...area.keys()].filter((r) => count[r] > 0).sort((a, b) => area[a] - area[b]);
        for (const r of order) {
            if (count[r] === 0 || area[r] >= minShare * total) continue;
            const shared = new Map<number, number>();
            for (let t = 0; t < top.nT; t++) {
                if (of[t] !== r) continue;
                for (let k = 0; k < 3; k++) {
                    const tw = top.twin[3 * t + k];
                    if (tw < 0) continue;
                    const s = of[Math.floor(tw / 3)];
                    if (s === r) continue;
                    const a = top.mesh.tri[3 * t + k], b = top.mesh.tri[3 * t + (k + 1) % 3];
                    const l = Math.hypot(top.mesh.pos[3 * a] - top.mesh.pos[3 * b], top.mesh.pos[3 * a + 1] - top.mesh.pos[3 * b + 1], top.mesh.pos[3 * a + 2] - top.mesh.pos[3 * b + 2]);
                    shared.set(s, (shared.get(s) ?? 0) + l);
                }
            }
            let to = -1, most = 0;
            for (const [s, l] of shared) if (l > most) { most = l; to = s; }
            if (to < 0) continue;
            for (let t = 0; t < top.nT; t++) if (of[t] === r) of[t] = to;
            area[to] += area[r]; count[to] += count[r]; area[r] = 0; count[r] = 0;
            changed = true;
        }
        if (!changed) break;
    }
    // Renumber densely.
    const map = new Map<number, number>();
    for (let t = 0; t < top.nT; t++) { if (!map.has(of[t])) map.set(of[t], map.size); of[t] = map.get(of[t])!; }
    return { of, count: map.size };
}
