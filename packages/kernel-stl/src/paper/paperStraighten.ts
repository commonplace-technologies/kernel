/**
 * Straight seams. A chart owns whole triangles, so on a coarse mesh its border
 * steps along triangle edges (a staircase across the grid). Here each border
 * between two charts is thinned to a few runs, and each run is cut straight
 * through the triangles it crosses: the triangles are split along the cut and
 * the slivers between the old border and the cut change hands. A run whose
 * slivers would leave their new chart's gap is left as it was.
 */
import { RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import type { Developable } from './paperSurface';
import { projectTo } from './paperSurface';
import { developChart } from './paperDevelop';
import { topology, vtx, type MeshTopology, type TriMesh } from './paperMesh';
import { len, cross, dot, sub, type V3 } from '../stlMath';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

const unit = (a: V3): V3 => { const l = hypot3(a[0], a[1], a[2]); return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; };
const dist = (a: V3, b: V3): number => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** A point of a cut: a mesh vertex, or a point `t` of the way along edge a→b (a < b). */
type CutPoint = { v: number } | { a: number; b: number; t: number };
/** One triangle a cut crosses, and where it enters and leaves it. */
interface Crossing { t: number; from: CutPoint; to: CutPoint }

/** @internal */
export interface Straightened { top: MeshTopology; of: Int32Array; runs: number; cut: number; /** Each triangle's triangle in the input `top`. */ parent: Int32Array }

/**
 * `of`: the chart of each triangle; `surface(c)`, `gap(c)`: chart c's developable and gap.
 * `keep(a, b)`: false where charts a and b meet along an edge that must stay (a sharp edge).
 * @internal
 */
export function straightenSeams(top: MeshTopology, of: Int32Array, surface: (c: number) => Developable, gap: number,
    keep: (a: number, b: number) => boolean, onCurve?: (a: number, b: number) => boolean): Straightened {
    const m = top.mesh, nV = top.nV, nT = top.nT;
    const same = Int32Array.from({ length: nT }, (_, t) => t);
    // Triangles about each vertex.
    const start = new Int32Array(nV + 1);
    for (let h = 0; h < 3 * nT; h++) start[m.tri[h] + 1]++;
    for (let v = 0; v < nV; v++) start[v + 1] += start[v];
    const fill = start.slice(0, nV), around = new Int32Array(3 * nT);
    for (let h = 0; h < 3 * nT; h++) around[fill[m.tri[h]]++] = h;
    const P = (v: number): V3 => vtx(m, v);

    // Border edges between charts, and the border's graph.
    const edgeKey = (a: number, b: number): number => Math.min(a, b) * nV + Math.max(a, b);
    const border = new Map<number, number>(); // edge key → half-edge on one side
    const deg = new Int32Array(nV);
    let edgeLen = 0;
    for (let h = 0; h < 3 * nT; h++) {
        const tw = top.twin[h];
        if (tw < 0 || tw < h) continue;
        const A = of[Math.floor(h / 3)], B = of[Math.floor(tw / 3)];
        if (A === B) continue;
        const a = m.tri[h], b = m.tri[3 * Math.floor(h / 3) + (h % 3 + 1) % 3];
        border.set(edgeKey(a, b), h);
        deg[a]++; deg[b]++;
        edgeLen += dist(P(a), P(b));
    }
    if (!border.size) return { top, of, runs: 0, cut: 0, parent: same };
    edgeLen /= border.size;
    const openV = new Uint8Array(nV);
    for (let h = 0; h < 3 * nT; h++) if (top.twin[h] < 0) { openV[m.tri[h]] = 1; openV[m.tri[3 * Math.floor(h / 3) + (h % 3 + 1) % 3]] = 1; }
    const pairOf = (h: number): [number, number] => { const A = of[Math.floor(h / 3)], B = of[Math.floor(top.twin[h] / 3)]; return [Math.min(A, B), Math.max(A, B)]; };
    const nbrs = new Map<number, number[]>();
    for (const [k] of border) {
        const a = Math.floor(k / nV), b = k % nV;
        (nbrs.get(a) ?? nbrs.set(a, []).get(a)!).push(b);
        (nbrs.get(b) ?? nbrs.set(b, []).get(b)!).push(a);
    }
    // A vertex ends a border run where the border branches, meets the mesh's edge, or changes pair of charts.
    const isEnd = (v: number): boolean => {
        if (deg[v] !== 2 || openV[v]) return true;
        const [x, y] = nbrs.get(v)!;
        const p = pairOf(border.get(edgeKey(v, x))!), q = pairOf(border.get(edgeKey(v, y))!);
        return p[0] !== q[0] || p[1] !== q[1];
    };
    // Border chains, end to end (a closed loop is split at its farthest point from its start).
    const used = new Set<number>(), chains: { verts: number[]; A: number; B: number }[] = [];
    const walk = (v0: number, v1: number): number[] => {
        const vs = [v0, v1]; used.add(edgeKey(v0, v1));
        let prev = v0, cur = v1;
        while (!isEnd(cur)) {
            const next = nbrs.get(cur)!.find((w) => w !== prev && !used.has(edgeKey(cur, w)));
            if (next === undefined) break;
            used.add(edgeKey(cur, next)); vs.push(next); prev = cur; cur = next;
        }
        return vs;
    };
    for (const [v] of nbrs) if (isEnd(v)) for (const w of nbrs.get(v)!) if (!used.has(edgeKey(v, w))) {
        const [A, B] = pairOf(border.get(edgeKey(v, w))!);
        chains.push({ verts: walk(v, w), A, B });
    }
    for (const [k] of border) if (!used.has(k)) {
        const a = Math.floor(k / nV), b = k % nV, [A, B] = pairOf(border.get(k)!);
        const loop = walk(a, b);
        let far = 1;
        for (let i = 1; i < loop.length; i++) if (dist(P(loop[i]), P(a)) > dist(P(loop[far]), P(a))) far = i;
        chains.push({ verts: loop.slice(0, far + 1), A, B }, { verts: loop.slice(far), A, B });
    }

    // Each chain thinned to runs (Ramer–Douglas–Peucker in space); each run a straight cut.
    // Each chain cut as one straight run where every vertex along it is within the gap of both
    // charts' surfaces and the cut can be marched; otherwise split at the vertex farthest from
    // the line and tried again on each half (Ramer–Douglas–Peucker, with the gap deciding).
    const tol = edgeLen;
    const near = (v: number, c: number): boolean => { const p = P(v); return dist(p, projectTo(surface(c), p)) <= gap; };
    interface Run { A: number; B: number; cross: Crossing[]; along: [number, number][]; chain: number; i: number; j: number }
    // Where two charts overlap within the gap, their seam may go anywhere in the band of vertices
    // near both surfaces: it goes by the shortest path through that band, between the same ends.
    const onPath = new Uint8Array(nV);
    // A border that mostly follows a crease the caller marks stays where it is.
    const onFeature = chains.map((ch) => {
        if (!onCurve) return false;
        let on = 0, all = 0;
        for (let i = 1; i < ch.verts.length; i++) { const l = dist(P(ch.verts[i - 1]), P(ch.verts[i])); all += l; if (onCurve(ch.verts[i - 1], ch.verts[i])) on += l; }
        return on >= 0.5 * all;
    });
    const paths = chains.map((ch, c) => {
        if (!keep(ch.A, ch.B) || onFeature[c]) return ch.verts;
        const p = ch.verts[0], q = ch.verts[ch.verts.length - 1];
        const ok = (v: number): boolean => {
            if (v === p || v === q) return true;
            if (onPath[v] || openV[v]) return false;
            for (let i = start[v]; i < start[v + 1]; i++) { const l = of[Math.floor(around[i] / 3)]; if (l !== ch.A && l !== ch.B) return false; }
            return near(v, ch.A) && near(v, ch.B);
        };
        const best = new Map<number, number>([[p, 0]]), from = new Map<number, number>();
        const heap: [number, number][] = [[0, p]];
        const pop = (): [number, number] => { let m = 0; for (let i = 1; i < heap.length; i++) if (heap[i][0] < heap[m][0]) m = i; const x = heap[m]; heap[m] = heap[heap.length - 1]; heap.pop(); return x; };
        let found = p === q;
        for (let steps = 0; heap.length && steps < 20000 && !found; steps++) {
            const [dv, v] = pop();
            if (dv > (best.get(v) ?? Infinity)) continue;
            if (v === q) { found = true; break; }
            for (let i = start[v]; i < start[v + 1]; i++) {
                const t = Math.floor(around[i] / 3);
                if (of[t] !== ch.A && of[t] !== ch.B) continue;
                for (let k = 0; k < 3; k++) {
                    const w = m.tri[3 * t + k];
                    if (w === v || !ok(w)) continue;
                    const dw = dv + dist(P(v), P(w));
                    if (dw < (best.get(w) ?? Infinity)) { best.set(w, dw); from.set(w, v); heap.push([dw, w]); }
                }
            }
        }
        if (!found || p === q) return ch.verts;
        const path = [q];
        while (path[path.length - 1] !== p) path.push(from.get(path[path.length - 1])!);
        path.reverse();
        for (const v of path.slice(1, -1)) onPath[v] = 1;
        return path;
    });
    /** Runs covering path `c` between its vertices i and j: straight cuts where they may go, mesh edges elsewhere. */
    const runsOf = (c: number, i: number, j: number, force = false): Run[] => {
        const ch = chains[c], vs = paths[c];
        const edges = (): Run[] => [{ A: ch.A, B: ch.B, cross: [], along: vs.slice(i, j).map((v, k): [number, number] => [v, vs[i + k + 1]]), chain: c, i, j }];
        if (j <= i + 1 || onFeature[c]) return edges();
        const a = P(vs[i]), d = sub(P(vs[j]), a), dl = len(d);
        let worst = -1, wi = -1, inside = true;
        for (let k = i + 1; k < j; k++) {
            const q = sub(P(vs[k]), a);
            const e = dl > 0 ? len(cross(q, d)) / dl : len(q);
            if (e > worst) { worst = e; wi = k; }
            if (inside && !(near(vs[k], ch.A) && near(vs[k], ch.B))) inside = false;
        }
        if (!force && (worst <= tol || inside)) {
            const r = march(vs.slice(i, j + 1), ch.A, ch.B);
            if (r) return [{ A: ch.A, B: ch.B, ...r, chain: c, i, j }];
            if (worst <= tol) return edges();
        }
        if (force && worst <= tol) return edges();
        return [...runsOf(c, i, wi), ...runsOf(c, wi, j)];
    };
    const runs: Run[] = [];
    chains.forEach((ch, c) => { if (keep(ch.A, ch.B)) pushAll(runs, runsOf(c, 0, paths[c].length - 1)); });

    /** The straight cut from the run's first vertex to its last, through charts A and B only. */
    function march(seg: number[], A: number, B: number): { cross: Crossing[]; along: [number, number][] } | null {
        const p = seg[0], q = seg[seg.length - 1], pp = P(p), qq = P(q), pq = sub(qq, pp), L2 = dot(pq, pq);
        // The cut's plane: through p and q, square to the surface along the run.
        const n: V3 = [0, 0, 0];
        for (const v of seg) for (let i = start[v]; i < start[v + 1]; i++) {
            const t = Math.floor(around[i] / 3);
            if (of[t] === A || of[t] === B) for (let k = 0; k < 3; k++) n[k] += top.normal[3 * t + k] * top.area[t];
        }
        const np = unit(cross(pq, n));
        if (!np[0] && !np[1] && !np[2]) return null;
        const eps = RESOLUTION_REL * Math.sqrt(L2);
        const d = (v: number): number => { const x = dot(sub(P(v), pp), np); return Math.abs(x) < eps ? 0 : x; };
        const s = (x: V3): number => dot(sub(x, pp), pq) / L2;
        const at = (c: CutPoint): V3 => ('v' in c ? P(c.v) : ((a, b, t) => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])] as V3)(P(c.a), P(c.b), c.t));
        const inAB = (t: number): boolean => of[t] === A || of[t] === B;
        const onEdge = (a: number, b: number): CutPoint => {
            const da = d(a), db = d(b), t = da / (da - db);
            if (t < 0.1) return { v: a };
            if (t > 0.9) return { v: b };
            return a < b ? { a, b, t } : { a: b, b: a, t: 1 - t };
        };
        const crossings: Crossing[] = [], along: [number, number][] = [];
        let cur: CutPoint = { v: p }, enter = -1; // enter: the half-edge we came in by, from an edge point
        let length = 0;
        const chainLen = seg.slice(1).reduce((x, v, i) => x + dist(P(seg[i]), P(v)), 0);
        for (let step = 0; step < 8 * seg.length + 20; step++) {
            if ('v' in cur && cur.v === q) return length <= 1.5 * chainLen ? { cross: crossings, along } : null;
            let best: { next: CutPoint; tri: number; hin: number; s: number } | null = null;
            const sNow = s(at(cur));
            if ('v' in cur) {
                const v: number = cur.v;
                for (let i: number = start[v]; i < start[v + 1]; i++) {
                    const h: number = around[i], t: number = Math.floor(h / 3), k: number = h % 3;
                    if (!inAB(t)) continue;
                    const b = m.tri[3 * t + (k + 1) % 3], c = m.tri[3 * t + (k + 2) % 3];
                    for (const w of [b, c]) if (w === q || (d(w) === 0 && s(P(w)) > sNow)) {
                        const sc = w === q ? 2 : s(P(w));
                        if (!best || sc > best.s) best = { next: { v: w }, tri: -1, hin: -1, s: sc };
                    }
                    if (d(b) * d(c) < 0) {
                        const x = onEdge(b, c), sx = s(at(x));
                        if (sx > sNow + RESOLUTION_REL && (!best || sx > best.s)) best = { next: x, tri: 'v' in x ? -1 : t, hin: 3 * t + (k + 1) % 3, s: sx };
                    }
                }
            } else {
                const h = top.twin[enter];
                if (h < 0) return null;
                const t = Math.floor(h / 3);
                if (!inAB(t)) return null;
                const a = m.tri[h], b = m.tri[3 * t + (h % 3 + 1) % 3], c = m.tri[3 * t + (h % 3 + 2) % 3];
                if (c === q || d(c) === 0) best = { next: { v: c }, tri: t, hin: -1, s: s(P(c)) };
                else {
                    // Out by the side whose ends straddle the plane.
                    const [x0, x1, he]: [number, number, number] = d(a) * d(c) < 0 ? [c, a, 3 * t + (h % 3 + 2) % 3] : [b, c, 3 * t + (h % 3 + 1) % 3];
                    let x = onEdge(x0, x1);
                    if ('v' in x && x.v !== c) { const da = d(x0), db = d(x1), tt = da / (da - db); x = x0 < x1 ? { a: x0, b: x1, t: tt } : { a: x1, b: x0, t: 1 - tt }; }
                    best = { next: x, tri: t, hin: he, s: s(at(x)) };
                }
                if (best.s < sNow - RESOLUTION_REL) return null;
            }
            if (!best) return null;
            length += dist(at(cur), at(best.next));
            if (best.tri >= 0) crossings.push({ t: best.tri, from: cur, to: best.next });
            else if ('v' in cur && 'v' in best.next) along.push([cur.v, best.next.v]);
            if (!('v' in best.next)) enter = best.hin;
            cur = best.next;
        }
        return null;
    }

    // Runs that would split the same triangle or the same edge twice: the longer stays.
    const pointKey = (c: CutPoint): string => ('v' in c ? `v${c.v}` : `e${c.a}_${c.b}`);
    const take = (list: Run[]): Run[] => {
        const triUsed = new Set<number>(), edgeUsed = new Set<string>(), out: Run[] = [];
        for (const r of [...list].sort((x, y) => y.cross.length - x.cross.length)) {
            const es = r.cross.flatMap((c) => [c.from, c.to]).filter((c) => !('v' in c)).map(pointKey);
            if (r.cross.some((c) => triUsed.has(c.t)) || es.some((e) => edgeUsed.has(e))) continue;
            r.cross.forEach((c) => triUsed.add(c.t)); es.forEach((e) => edgeUsed.add(e));
            out.push(r);
        }
        return out;
    };

    // Pieces per chart before any cut.
    const before = new Map<number, number>();
    const pieces = (ch: number): number => {
        let n = before.get(ch);
        if (n === undefined) {
            const ts: number[] = [];
            for (let t = 0; t < nT; t++) if (of[t] === ch) ts.push(t);
            before.set(ch, (n = developChart(top, ts, surface(ch)).length));
        }
        return n;
    };
    let accepted = take(runs);
    // A run that fails is tried again as two halves, split where the border strays farthest; a
    // chain that keeps failing goes back to its old border.
    const strikes = new Map<number, number>();
    for (let round = 0; round < 16; round++) {
        const res = cut(accepted);
        if (!res.bad.size) return { top: res.top, of: res.of, runs: accepted.length, cut: res.cutTris, parent: res.parent };
        const failed = accepted.filter((_, i) => res.bad.has(i));
        const back = new Set<number>();
        for (const r of failed) { const n = (strikes.get(r.chain) ?? 0) + 1; strikes.set(r.chain, n); if (n >= 2) back.add(r.chain); }
        const halves = failed.filter((r) => !back.has(r.chain)).flatMap((r) => runsOf(r.chain, r.i, r.j, true));
        accepted = take([...accepted.filter((r, i) => !res.bad.has(i) && !back.has(r.chain)), ...halves]);
    }
    const res = cut(accepted);
    return res.bad.size ? { top, of, runs: 0, cut: 0, parent: same } : { top: res.top, of: res.of, runs: accepted.length, cut: res.cutTris, parent: res.parent };

    /** The mesh with `list`'s cuts made, its charts, and the runs whose slivers leave their new chart's gap. */
    function cut(list: Run[]): { top: MeshTopology; of: Int32Array; bad: Set<number>; cutTris: number; parent: Int32Array } {
        const pos = Array.from(m.pos), newV = new Map<string, number>();
        const vOf = (c: CutPoint): number => {
            if ('v' in c) return c.v;
            const k = pointKey(c);
            let v = newV.get(k);
            if (v === undefined) {
                const a = P(c.a), b = P(c.b);
                v = pos.length / 3; pos.push(a[0] + c.t * (b[0] - a[0]), a[1] + c.t * (b[1] - a[1]), a[2] + c.t * (b[2] - a[2]));
                newV.set(k, v);
            }
            return v;
        };
        const split = new Map<number, { from: CutPoint; to: CutPoint; run: number }>();
        const wall = new Map<number, number>(); // cut edge (new vertex pair) → run
        list.forEach((r, i) => {
            for (const c of r.cross) split.set(c.t, { from: c.from, to: c.to, run: i });
            for (const [a, b] of r.along) wall.set(Math.min(a, b) * 1e7 + Math.max(a, b), i);
        });
        // Edge points also split the neighboring triangle that a cut only touches at a vertex: none
        // here, since a cut through an edge always crosses both its triangles.
        const tri: number[] = [], lab: number[] = [], par: number[] = [];
        for (let t = 0; t < nT; t++) {
            const sp = split.get(t), v = [m.tri[3 * t], m.tri[3 * t + 1], m.tri[3 * t + 2]];
            if (!sp) { pushAll(tri, v); lab.push(of[t]); par.push(t); continue; }
            const x = vOf(sp.from), y = vOf(sp.to);
            wall.set(Math.min(x, y) * 1e7 + Math.max(x, y), sp.run);
            const sideOf = (c: CutPoint): number => ('v' in c ? -1 - v.indexOf(c.v) : [0, 1, 2].find((k) => (Math.min(v[k], v[(k + 1) % 3]) === c.a && Math.max(v[k], v[(k + 1) % 3]) === c.b))!);
            const sx = sideOf(sp.from), sy = sideOf(sp.to);
            const push = (a: number, b: number, c: number): void => { tri.push(a, b, c); lab.push(of[t]); par.push(t); };
            if (sx >= 0 && sy >= 0) {
                // In by one side, out by another: the corner between them, and the rest in two.
                const [i, xi, yi] = (sy === (sx + 1) % 3) ? [sx, x, y] : [sy, y, x];
                push(xi, v[(i + 1) % 3], yi); push(v[i], xi, yi); push(v[i], yi, v[(i + 2) % 3]);
            } else {
                // From a corner to the far side.
                const [k, e] = sx < 0 ? [-1 - sx, y] : [-1 - sy, x];
                push(v[k], v[(k + 1) % 3], e); push(v[k], e, v[(k + 2) % 3]);
            }
        }
        const mesh: TriMesh = { pos: Float64Array.from(pos), tri: Uint32Array.from(tri) };
        const t2 = topology(mesh), n2 = t2.nT, o2 = Int32Array.from(lab);
        // Pockets: pieces of a chart cut off from its body by a cut. Each goes to the chart across the old border.
        const isWall = (h: number): boolean => { const a = mesh.tri[h], b = mesh.tri[3 * Math.floor(h / 3) + (h % 3 + 1) % 3]; return wall.has(Math.min(a, b) * 1e7 + Math.max(a, b)); };
        const comp = new Int32Array(n2).fill(-1), comps: { tris: number[]; label: number; area: number; run: number; across: Map<number, number> }[] = [];
        const touched = new Set<number>(); list.forEach((r) => { touched.add(r.A); touched.add(r.B); });
        for (let t0 = 0; t0 < n2; t0++) {
            if (comp[t0] >= 0 || !touched.has(o2[t0])) continue;
            const c = { tris: [] as number[], label: o2[t0], area: 0, run: -1, across: new Map<number, number>() }, id = comps.length;
            comps.push(c); comp[t0] = id;
            const stack = [t0];
            while (stack.length) {
                const t = stack.pop()!; c.tris.push(t); c.area += t2.area[t];
                for (let k = 0; k < 3; k++) {
                    const h = 3 * t + k, tw = t2.twin[h];
                    if (tw < 0) continue;
                    const u = Math.floor(tw / 3);
                    if (isWall(h)) { const a = mesh.tri[h], b = mesh.tri[3 * t + (k + 1) % 3]; c.run = wall.get(Math.min(a, b) * 1e7 + Math.max(a, b))!; continue; }
                    if (o2[u] !== c.label) { c.across.set(o2[u], (c.across.get(o2[u]) ?? 0) + 1); continue; }
                    if (comp[u] < 0) { comp[u] = id; stack.push(u); }
                }
            }
        }
        const biggest = new Map<number, number>();
        comps.forEach((c, i) => { const b = biggest.get(c.label); if (b === undefined || c.area > comps[b].area) biggest.set(c.label, i); });
        const bad = new Set<number>(), moved = new Map<number, number>();
        const badChain = (c: number): void => list.forEach((r, i) => { if (r.chain === c) bad.add(i); });
        let cutTris = 0;
        comps.forEach((c, i) => {
            if (biggest.get(c.label) === i || c.run < 0) return;
            const r = list[c.run], to = c.label === r.A ? r.B : r.A;
            // Within the new chart's gap at every corner.
            const s = surface(to);
            for (const t of c.tris) for (let k = 0; k < 3; k++) {
                const p = vtx(mesh, mesh.tri[3 * t + k]);
                if (dist(p, projectTo(s, p)) > gap) { badChain(r.chain); return; }
            }
            for (const t of c.tris) o2[t] = to;
            cutTris += c.tris.length;
            moved.set(r.chain, (moved.get(r.chain) ?? 0) + c.area);
        });
        // Every chart a cut touched must still lie flat in as few pieces as before.
        if (!bad.size) {
            const byNew = new Map<number, number[]>();
            for (let t = 0; t < n2; t++) if (touched.has(o2[t])) (byNew.get(o2[t]) ?? byNew.set(o2[t], []).get(o2[t])!).push(t);
            for (const ch of touched) {
                if (developChart(t2, byNew.get(ch) ?? [], surface(ch)).length <= pieces(ch)) continue;
                // The chain that moved the most of this chart's border goes back first.
                let worst = -1, most = -1;
                for (const r of list) if ((r.A === ch || r.B === ch) && (moved.get(r.chain) ?? 0) > most) { most = moved.get(r.chain) ?? 0; worst = r.chain; }
                if (worst >= 0) badChain(worst);
            }
        }
        return { top: t2, of: o2, bad, cutTris, parent: Int32Array.from(par) };
    }
}
