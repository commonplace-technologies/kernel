/**
 * Repairs of the triangle soups `halfEdgeToMeshGL` hands the composer
 * (`MeshGLConverter.ts`), before manifold sees them: fins (two faces that
 * each cut the same chord across a bend of a shared rim). T-junctions are
 * healed in `TJunctionHeal.ts`, loaded with the manifold bridge.
 * @internal
 */

/**
 * Remove every pair of triangles on the same three vertices with opposite
 * winding (a fin: two coincident triangles back to back), in place.
 * `faceIds`, when given, is kept aligned.
 * @internal
 */
export function cancelFins(tris: number[], faceIds: number[] | null, numVerts: number): void {
    const n = tris.length / 3;
    // Runs on every soup, so every key is a number: `(lo, mid, hi)` where
    // `V³` is exact; past that the triangles are taken by `lo` (a counting
    // sort) and keyed `(mid, hi)` within each. Each key holds the first
    // triangle not yet paired, with its winding parity.
    const open = new Map<number, number>();
    const dead = new Set<number>();
    const lowest = (t: number): number => Math.min(tris[3 * t], tris[3 * t + 1], tris[3 * t + 2]);
    const pair = (t: number, wide: boolean): void => {
        const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
        const lo = Math.min(a, b, c), hi = Math.max(a, b, c), mid = a + b + c - lo - hi;
        // Winding parity: 1 iff (a, b, c) is a rotation of (lo, mid, hi).
        const parity = +((a === lo && b === mid) || (b === lo && c === mid) || (c === lo && a === mid));
        const key = wide ? mid * numVerts + hi : (lo * numVerts + mid) * numVerts + hi;
        const other = open.get(key);
        if (other === undefined) open.set(key, 2 * t + parity);
        else if ((other & 1) !== parity) { dead.add(other >> 1).add(t); open.delete(key); }
    };
    if (numVerts < 2 ** 17) {
        for (let t = 0; t < n; t++) pair(t, false);
    } else {
        const start = new Int32Array(numVerts + 1);
        for (let t = 0; t < n; t++) start[lowest(t) + 1]++;
        for (let v = 0; v < numVerts; v++) start[v + 1] += start[v];
        const order = new Int32Array(n);
        const fill = start.slice(0, numVerts);
        for (let t = 0; t < n; t++) order[fill[lowest(t)]++] = t;
        for (let v = 0; v < numVerts; v++) {
            if (start[v] === start[v + 1]) continue;
            open.clear();
            for (let k = start[v]; k < start[v + 1]; k++) pair(order[k], true);
        }
    }
    if (dead.size === 0) return;
    let w = 0;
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
}
