/**
 * Heals the T-junctions of a composer soup (`halfEdgeToMeshGL`): two faces
 * that sample a shared curved edge differently (a trimmed patch splits its
 * rim at its own cell lines; the face across may not take every split), so
 * one side's triangle runs straight past samples the other side's stop at,
 * which manifold rejects as non-manifold.
 *
 * Loaded with the manifold WASM bridge, which installs it in
 * the converter (`installSoupRepair`): only manifold needs the soup closed,
 * and this keeps it off first paint. Every soup built once the bridge is
 * ready is healed.
 * @internal
 */

import { cancelFins } from './SoupRepair';

/** The longest run of samples one T-junction is split at. */
const T_JUNCTION_MAX_CHAIN = 256;

/**
 * Close every T-junction of a triangle soup, in place: a directed edge
 * `a → b` used once with no `b → a`, where the edges used once with no
 * reverse run `b → x₁ → … → a`, each `xᵢ` further along `a → b` than the
 * last (the samples the face across stopped at). The triangle on `a → b`
 * is fanned from its third corner through `x₁ … xₖ`, so each piece meets
 * the face across edge for edge. An open boundary has no such chain (its
 * edges all run one way), so it is left as it is. `faceIds`, when given,
 * is kept aligned (each piece keeps its triangle's id).
 * @internal
 */
export function healTJunctions(tris: number[], faceIds: number[] | null, positions: ArrayLike<number>): void {
    const V = positions.length / 3;
    // Numeric keys (`V²` is exact well past any soup this sees). The soup's
    // own edges are one sorted array (a closed soup, the common case, costs
    // that sort and one pass); the triangles the heal adds and drops are a
    // small delta on it.
    const key = (a: number, b: number) => a * V + b;
    const m0 = tris.length;
    const sorted = new Float64Array(m0);
    for (let t = 0; t < m0; t += 3) {
        sorted[t] = key(tris[t], tris[t + 1]);
        sorted[t + 1] = key(tris[t + 1], tris[t + 2]);
        sorted[t + 2] = key(tris[t + 2], tris[t]);
    }
    sorted.sort();
    const baseCount = (e: number): number => {
        let lo = 0, hi = m0;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < e) lo = mid + 1; else hi = mid; }
        let n = 0;
        while (lo + n < m0 && sorted[lo + n] === e) n++;
        return n;
    };
    // Edges used once with no reverse, at the start.
    const loneKeys: number[] = [];
    for (let i = 0; i < m0;) {
        let j = i + 1;
        while (j < m0 && sorted[j] === sorted[i]) j++;
        if (j - i === 1) {
            const a = Math.floor(sorted[i] / V), b = sorted[i] - a * V;
            if (baseCount(key(b, a)) === 0) loneKeys.push(sorted[i]);
        }
        i = j;
    }
    if (loneKeys.length === 0) return;
    const delta = new Map<number, number>();
    const count = (e: number): number => baseCount(e) + (delta.get(e) ?? 0);
    const triOf = new Map<number, number>();
    const loneSet = new Set(loneKeys);
    const at = (t: number, k: number) => tris[3 * t + k];
    const n0 = m0 / 3;
    for (let t = 0; t < n0; t++) {
        for (let k = 0; k < 3; k++) {
            const e = key(at(t, k), at(t, (k + 1) % 3));
            if (loneSet.has(e)) triOf.set(e, t);
        }
    }
    const addTri = (t: number) => {
        for (let k = 0; k < 3; k++) {
            const e = key(at(t, k), at(t, (k + 1) % 3));
            delta.set(e, (delta.get(e) ?? 0) + 1);
            triOf.set(e, t);
        }
    };
    const dropTri = (t: number) => {
        for (let k = 0; k < 3; k++) {
            const e = key(at(t, k), at(t, (k + 1) % 3));
            delta.set(e, (delta.get(e) ?? 0) - 1);
            if (triOf.get(e) === t) triOf.delete(e);
        }
    };
    const lone = (a: number, b: number) => count(key(a, b)) === 1 && count(key(b, a)) === 0;
    // Outgoing lone edges, by start vertex.
    const out = new Map<number, number[]>();
    for (const e of loneKeys) {
        const a = Math.floor(e / V), b = e - a * V;
        let list = out.get(a);
        if (!list) out.set(a, (list = []));
        list.push(b);
    }
    const P = (i: number) => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
    /** The chain `b → … → a` of lone edges along `a → b`, its inner vertices in order from `a`; null when there is none. */
    const chainAcross = (a: number, b: number): number[] | null => {
        const pa = P(a), pb = P(b);
        const d = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
        const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        if (!(len2 > 0)) return null;
        const along = (x: number) => {
            const p = P(x);
            const v = [p[0] - pa[0], p[1] - pa[1], p[2] - pa[2]];
            const t = (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) / len2;
            return { x, t, off2: v[0] * v[0] + v[1] * v[1] + v[2] * v[2] - t * t * len2 };
        };
        const inner: number[] = [];
        let cur = b, last = 1;
        while (inner.length <= T_JUNCTION_MAX_CHAIN) {
            const next = (out.get(cur) ?? []).filter((x) => lone(cur, x));
            if (next.includes(a)) return inner.length > 0 ? inner.reverse() : null;
            // Further along the chord than the last, and beside it, not off
            // across the face; of several (an open rim beside the crack),
            // the one nearest the chord.
            const step = next.map(along).filter((c) => c.t > 0 && c.t < last && c.off2 <= len2);
            if (step.length === 0) return null;
            const best = step.reduce((m, c) => (c.off2 < m.off2 ? c : m));
            inner.push(best.x);
            last = best.t;
            cur = best.x;
        }
        return null;
    };
    const dead = new Set<number>();
    const queue = [...out.entries()].flatMap(([a, bs]) => bs.map((b) => [a, b] as const));
    while (queue.length) {
        const [a, b] = queue.pop()!;
        if (!lone(a, b)) continue;
        const t = triOf.get(key(a, b));
        if (t === undefined || dead.has(t)) continue;
        const chain = chainAcross(a, b);
        if (!chain) continue;
        const k = [0, 1, 2].find((j) => at(t, j) === a && at(t, (j + 1) % 3) === b)!;
        const c = at(t, (k + 2) % 3);
        if (chain.includes(c)) continue;
        dropTri(t);
        dead.add(t);
        const ring = [a, ...chain, b];
        const id = faceIds ? faceIds[t] : 0;
        for (let i = 0; i + 1 < ring.length; i++) {
            const nt = tris.length / 3;
            tris.push(ring[i], ring[i + 1], c);
            if (faceIds) faceIds.push(id);
            addTri(nt);
            // The fan's other sides may themselves be T-junctions.
            queue.push([ring[i + 1], c], [c, ring[i]]);
        }
    }
    if (dead.size === 0) return;
    let w = 0;
    const n = tris.length / 3;
    for (let t = 0; t < n; t++) {
        if (dead.has(t)) continue;
        tris[3 * w] = tris[3 * t];
        tris[3 * w + 1] = tris[3 * t + 1];
        tris[3 * w + 2] = tris[3 * t + 2];
        if (faceIds) faceIds[w] = faceIds[t];
        w++;
    }
    tris.length = 3 * w;
    if (faceIds) faceIds.length = w;
    // A fan can put back a fin: the face across cut the chord the split
    // triangle ran past, so a piece of the fan is that face's sliver back
    // to back.
    cancelFins(tris, faceIds, V);
}
