import { hypot3 } from '../math/hypot';
/**
 * ADR-110 — a Boolean whose result is two
 * closed shells that share an edge.
 *
 * The recombined triangle soup of such a result holds that edge four times
 * (twice each way), welded onto one pair of vertices: two boxes that touch
 * along one edge after a union, or the two halves of an L that a
 * difference cuts through its reflex corner. `meshGLToHalfEdge` twins
 * directed edges by their vertex pair, so it cannot hold four, and the
 * result came back open.
 *
 * {@link separateSharedEdges} gives each shell its own copy of every
 * vertex at the ends of such an edge: at each such vertex the triangles
 * are grouped into fans, two triangles joining when they share an edge
 * from the vertex that has exactly two triangles (one each way), and each
 * fan after the first gets a new vertex at the same point. The soup is
 * then a two-manifold whose shells meet at coincident vertices only, the
 * form manifold-3d returns them in (ADR-110 "Not decided here"); the
 * Boolean joins the shared edge again as two uses of one edge afterwards
 * (`RadialEdgeOps.joinCoincidentShells`).
 *
 * A vertex where shells touch with no edge in common (two boxes meeting at
 * a corner) is left as it is: ADR-034 property 4 stands (decision),
 * and that soup still assembles open and is refused.
 *
 * @module
 */

/**
 * The key of the undirected edge between two of `n` vertex indices:
 * `lo·n + hi`, exact below 2^53 (~9e7 vertices, as `MeshGLConverter`
 * keys its edges). A number, not a `"lo|hi"` string: building those was
 * most of this pass.
 */
function edgeKey(a: number, b: number, n: number): number {
    return a < b ? a * n + b : b * n + a;
}

/**
 * Give each shell of the soup its own copy of every vertex where two
 * shells share an edge, in place: a vertex whose triangles fall into more
 * than one fan (two triangles join when they share an edge from the
 * vertex that has exactly two triangles, one each way) where two fans
 * leave it along one line, the same way (an edge both shells hold, or a
 * stretch of one: a box against a taller box). Each fan after the first
 * gets a new vertex at the same point. `positions` gets the copies'
 * coordinates appended (three numbers each); `tris` is rewritten. `eps`
 * is the weld tolerance: two edges are along one line when the shorter's
 * far end is within it of the longer's line.
 *
 * Returns the groups of vertex indices that are copies of one vertex (the
 * original first), or `null` when there is nothing to separate or the
 * split would not leave every edge used once each way (both arrays are
 * then left as they were). A vertex where fans meet along no common line
 * (two boxes touching at a corner) is never split.
 *
 * @internal
 */
export function separateSharedEdges(positions: number[], tris: number[], eps: number): number[][] | null {
    const n = tris.length / 3;
    let numVerts = positions.length / 3;
    for (const i of tris) if (i >= numVerts) numVerts = i + 1;
    const uses = new Map<number, Array<{ from: number; to: number }>>();
    const corners = new Map<number, Array<{ t: number; k: number }>>();
    for (let t = 0; t < n; t++) {
        for (let k = 0; k < 3; k++) {
            const from = tris[3 * t + k], to = tris[3 * t + ((k + 1) % 3)];
            const key = edgeKey(from, to, numVerts);
            let list = uses.get(key);
            if (!list) uses.set(key, (list = []));
            list.push({ from, to });
            let at = corners.get(from);
            if (!at) corners.set(from, (at = []));
            at.push({ t, k });
        }
    }
    /** Whether the edge is used by exactly two triangles, one each way. */
    const manifold = (a: number, b: number): boolean => {
        const list = uses.get(edgeKey(a, b, numVerts));
        return !!list && list.length === 2 && list[0].from === list[1].to && list[0].to === list[1].from;
    };
    const P = (i: number): [number, number, number] => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
    /** Whether `v → a` and `v → b` run along one line the same way. */
    const alongOneLine = (v: number, a: number, b: number): boolean => {
        const [vx, vy, vz] = P(v);
        const [ax, ay, az] = P(a);
        const [bx, by, bz] = P(b);
        const d1 = [ax - vx, ay - vy, az - vz], d2 = [bx - vx, by - vy, bz - vz];
        if (d1[0] * d2[0] + d1[1] * d2[1] + d1[2] * d2[2] <= 0) return false;
        const cx = d1[1] * d2[2] - d1[2] * d2[1], cy = d1[2] * d2[0] - d1[0] * d2[2], cz = d1[0] * d2[1] - d1[1] * d2[0];
        const longer = Math.max(hypot3(d1[0], d1[1], d1[2]), hypot3(d2[0], d2[1], d2[2]));
        return longer > 0 && hypot3(cx, cy, cz) / longer <= eps;
    };

    const rewrites: Array<{ t: number; k: number; to: number }> = [];
    const groups: number[][] = [];
    let next = positions.length / 3;
    const added: number[] = [];
    for (const [v, at] of [...corners.entries()].sort((x, y) => x[0] - y[0])) {
        const parent = at.map((_, i) => i);
        const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
        const byNeighbor = new Map<number, number[]>();
        at.forEach(({ t, k }, i) => {
            for (const w of [tris[3 * t + ((k + 1) % 3)], tris[3 * t + ((k + 2) % 3)]]) {
                if (!manifold(v, w)) continue;
                let list = byNeighbor.get(w);
                if (!list) byNeighbor.set(w, (list = []));
                list.push(i);
            }
        });
        for (const list of byNeighbor.values()) for (let i = 1; i < list.length; i++) parent[find(list[i])] = find(list[0]);
        const roots: number[] = [];
        at.forEach((_, i) => { const r = find(i); if (!roots.includes(r)) roots.push(r); });
        if (roots.length < 2) continue;
        // The far ends of each fan's edges from v.
        const ends = roots.map((r) => {
            const out = new Set<number>();
            at.forEach(({ t, k }, i) => {
                if (find(i) !== r) return;
                out.add(tris[3 * t + ((k + 1) % 3)]);
                out.add(tris[3 * t + ((k + 2) % 3)]);
            });
            return [...out];
        });
        let shares = false;
        for (let i = 0; i < ends.length && !shares; i++) {
            for (let j = i + 1; j < ends.length && !shares; j++) {
                shares = ends[i].some((a) => ends[j].some((b) => alongOneLine(v, a, b)));
            }
        }
        if (!shares) continue;
        const group = [v];
        for (const r of roots.slice(1)) {
            const copy = next++;
            group.push(copy);
            added.push(...P(v));
            at.forEach(({ t, k }, i) => { if (find(i) === r) rewrites.push({ t, k, to: copy }); });
        }
        groups.push(group);
    }
    if (groups.length === 0) return null;

    const out = tris.slice();
    for (const { t, k, to } of rewrites) out[3 * t + k] = to;
    // Every edge used once each way now, or nothing changes.
    const directed = new Set<number>();
    const keyBase = Math.max(next, numVerts);
    for (let t = 0; t < n; t++) {
        for (let k = 0; k < 3; k++) {
            const key = out[3 * t + k] * keyBase + out[3 * t + ((k + 1) % 3)];
            if (directed.has(key)) return null;
            directed.add(key);
        }
    }
    for (let i = 0; i < out.length; i++) tris[i] = out[i];
    for (const x of added) positions.push(x);
    return groups;
}
