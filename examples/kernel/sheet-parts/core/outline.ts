/**
 * Outlines: each region's border as one closed polygon of points on the
 * model, ready to be spanned by a flat part.
 *
 * A region must be a disc to lie flat as one piece. Its border loops are
 * traced through the region's own half-edges (rotating about each vertex
 * through the region's triangles), so the polygon runs counterclockwise
 * seen from outside. A region with several loops (a band, or a face with
 * a hole) is cut from one loop to the next along the shortest path
 * between them (Dijkstra's algorithm on the mesh edges); a closed region
 * with no loop at all is slit along its longest shortest path. A region
 * with a handle is refused.
 *
 * Each border run between corners (where the neighbor changes) is thinned
 * by Ramer–Douglas–Peucker simplification within a tolerance. A run is
 * thinned in one canonical direction and the kept vertices are shared, so
 * the two parts on either side of a seam get the same points.
 */
import { heFrom, heNext, heTo, triNormal, vtx, type MeshTopology } from './mesh';
import { regionMembers, type Regions } from './regions';
import { add, cross, dist, dot, len, scale, sub, unit, type V3 } from './vec';

export interface OutlinePoint {
    /** Mesh vertex. */
    v: number;
    p: V3;
    /** The region's normal at the vertex (area-weighted over its triangles there). */
    n: V3;
    /** Seam of the side from this point to the next: an index into `Outlines.seams`, or -1 on an open edge. */
    seam: number;
}

export interface Seam {
    /** The two regions it joins (the same region twice for a slit). */
    regions: [number, number];
    /** Its number on the parts, from 1. */
    label: number;
}

export interface RegionOutline {
    region: number;
    tris: number[];
    points: OutlinePoint[];
    /** Why this region cannot become one part, if it cannot. */
    problem?: string;
    /** Edges cut to make it a disc (vertex pairs), for drawing. */
    cuts: [number, number][];
}

export interface Outlines {
    regions: RegionOutline[];
    seams: Seam[];
    tolerance: number;
}

const edgeKey = (top: MeshTopology, a: number, b: number): number => Math.min(a, b) * top.nV + Math.max(a, b);

interface Traced {
    loops: number[][];
    boundary: (h: number) => boolean;
}

function trace(top: MeshTopology, of: Int32Array, r: number, tris: number[], cut: Set<number>): Traced {
    const boundary = (h: number): boolean => {
        const tw = top.twin[h];
        return tw < 0 || of[Math.floor(tw / 3)] !== r || cut.has(edgeKey(top, heFrom(top, h), heTo(top, h)));
    };
    const nextB = (h: number): number => {
        let g = heNext(h);
        for (let guard = 0; guard < 4096; guard++) {
            if (boundary(g)) return g;
            g = heNext(top.twin[g]);
        }
        throw new Error('Could not trace a region border.');
    };
    const seen = new Set<number>();
    const loops: number[][] = [];
    for (const t of tris) for (let k = 0; k < 3; k++) {
        const h0 = 3 * t + k;
        if (seen.has(h0) || !boundary(h0)) continue;
        const loop: number[] = [];
        let h = h0;
        do { seen.add(h); loop.push(h); h = nextB(h); } while (h !== h0 && loop.length < 1e6);
        loops.push(loop);
    }
    return { loops, boundary };
}

/** Shortest path over the region's inner edges from any `from` vertex to the nearest `to` vertex (or the farthest vertex when `to` is null). */
function dijkstra(top: MeshTopology, tris: number[], from: Set<number>, to: Set<number> | null, blocked: (h: number) => boolean): number[] | null {
    const adj = new Map<number, [number, number][]>();
    for (const t of tris) for (let k = 0; k < 3; k++) {
        const h = 3 * t + k;
        if (blocked(h)) continue;
        const a = heFrom(top, h), b = heTo(top, h), w = dist(vtx(top.mesh, a), vtx(top.mesh, b));
        (adj.get(a) ?? adj.set(a, []).get(a)!).push([b, w]);
        (adj.get(b) ?? adj.set(b, []).get(b)!).push([a, w]);
    }
    const d = new Map<number, number>(), prev = new Map<number, number>();
    const open: [number, number][] = [];
    for (const v of from) { d.set(v, 0); open.push([0, v]); }
    const done = new Set<number>();
    let last = -1;
    while (open.length) {
        let bi = 0;
        for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
        const [dv, v] = open.splice(bi, 1)[0];
        if (done.has(v)) continue;
        done.add(v); last = v;
        if (to && to.has(v) && !from.has(v)) break;
        for (const [u, w] of adj.get(v) ?? []) {
            const nd = dv + w;
            if (nd < (d.get(u) ?? Infinity)) { d.set(u, nd); prev.set(u, v); open.push([nd, u]); }
        }
    }
    if (last < 0 || (to && !to.has(last))) return null;
    const path = [last];
    while (prev.has(path[path.length - 1])) path.push(prev.get(path[path.length - 1])!);
    return path.reverse();
}

/** Ramer–Douglas–Peucker: indices of `pts` kept within `tol`. */
function rdp(pts: V3[], tol: number): number[] {
    const keep = new Uint8Array(pts.length);
    keep[0] = 1; keep[pts.length - 1] = 1;
    const stack: [number, number][] = [[0, pts.length - 1]];
    while (stack.length) {
        const [i, j] = stack.pop()!;
        if (j <= i + 1) continue;
        const a = pts[i], ab = sub(pts[j], a), l = len(ab);
        let worst = -1, at = -1;
        for (let k = i + 1; k < j; k++) {
            const ap = sub(pts[k], a);
            const d = l > 0 ? len(cross(ab, ap)) / l : len(ap);
            if (d > worst) { worst = d; at = k; }
        }
        if (worst > tol) { keep[at] = 1; stack.push([i, at], [at, j]); }
    }
    const out: number[] = [];
    keep.forEach((k, i) => { if (k) out.push(i); });
    return out;
}

interface RegionTrace {
    r: number;
    tris: number[];
    loop: number[];
    labels: string[];
    cuts: [number, number][];
    problem?: string;
}

export function buildOutlines(top: MeshTopology, regions: Regions, tolerance: number, maxPoints: number): Outlines {
    const members = regionMembers(regions, top.nT);
    const traces: RegionTrace[] = [];
    for (let r = 0; r < regions.count; r++) {
        const tris = members[r];
        const cut = new Set<number>();
        const cuts: [number, number][] = [];
        const addPath = (path: number[]): void => {
            for (let i = 0; i + 1 < path.length; i++) { cut.add(edgeKey(top, path[i], path[i + 1])); cuts.push([path[i], path[i + 1]]); }
        };
        const verts = new Set<number>(), edges = new Set<number>();
        for (const t of tris) for (let k = 0; k < 3; k++) {
            const h = 3 * t + k;
            verts.add(heFrom(top, h)); edges.add(edgeKey(top, heFrom(top, h), heTo(top, h)));
        }
        const chi = verts.size - edges.size + tris.length;
        let traced = trace(top, regions.of, r, tris, cut);
        const loops0 = traced.loops.length;
        let problem: string | undefined;
        const genus = (2 - chi - loops0) / 2;
        if (genus > 0) problem = 'This region has a handle. Split it into more parts.';
        if (!problem && loops0 === 0) {
            const any = new Set([heFrom(top, 3 * tris[0])]);
            const far = dijkstra(top, tris, any, null, traced.boundary);
            const back = far && dijkstra(top, tris, new Set([far[far.length - 1]]), null, traced.boundary);
            if (back && back.length > 1) addPath(back); else problem = 'This closed region could not be slit open.';
            traced = trace(top, regions.of, r, tris, cut);
        }
        while (!problem && traced.loops.length > 1) {
            const vertsOf = (loop: number[]): Set<number> => new Set(loop.map((h) => heFrom(top, h)));
            const first = vertsOf(traced.loops[0]);
            const rest = new Set<number>();
            for (const loop of traced.loops.slice(1)) for (const v of vertsOf(loop)) rest.add(v);
            const path = dijkstra(top, tris, first, rest, traced.boundary);
            if (!path) { problem = 'Could not join this region\'s borders with a cut.'; break; }
            addPath(path);
            traced = trace(top, regions.of, r, tris, cut);
        }
        const loop = traced.loops[0] ?? [];
        const labels = loop.map((h) => {
            const tw = top.twin[h];
            if (cut.has(edgeKey(top, heFrom(top, h), heTo(top, h)))) return `c${r}`;
            return tw < 0 ? 'o' : `r${regions.of[Math.floor(tw / 3)]}`;
        });
        traces.push({ r, tris, loop, labels, cuts, problem });
    }

    // Corners, everywhere: where a loop's neighbor changes, or where it turns back at a slit's tip.
    const corners = new Set<number>();
    for (const tr of traces) {
        const { loop, labels } = tr;
        let any = false;
        for (let i = 0; i < loop.length; i++) {
            const j = (i + loop.length - 1) % loop.length;
            if (labels[i] !== labels[j] || heFrom(top, loop[j]) === heTo(top, loop[i])) { corners.add(heFrom(top, loop[i])); any = true; }
        }
        if (!any && loop.length) {
            const v0 = heFrom(top, loop[0]), p0 = vtx(top.mesh, v0);
            let far = v0, fd = -1;
            for (const h of loop) { const d = dist(vtx(top.mesh, heFrom(top, h)), p0); if (d > fd) { fd = d; far = heFrom(top, h); } }
            corners.add(v0); corners.add(far);
        }
    }

    // Thin every run, in one direction, sharing what is kept; widen the tolerance until every part is small enough.
    let tol = tolerance;
    let kept = new Set<number>();
    for (let attempt = 0; attempt < 24; attempt++) {
        kept = new Set(corners);
        for (const tr of traces) {
            const verts = tr.loop.map((h) => heFrom(top, h));
            const starts: number[] = [];
            verts.forEach((v, i) => { if (corners.has(v)) starts.push(i); });
            for (let s = 0; s < starts.length; s++) {
                const i0 = starts[s], i1 = starts[(s + 1) % starts.length] + (s + 1 === starts.length ? verts.length : 0);
                let run: number[] = [];
                for (let i = i0; i <= i1; i++) run.push(verts[i % verts.length]);
                const flip = run[0] > run[run.length - 1] || (run[0] === run[run.length - 1] && run.length > 2 && run[1] > run[run.length - 2]);
                if (flip) run = run.reverse();
                for (const i of rdp(run.map((v) => vtx(top.mesh, v)), tol)) kept.add(run[i]);
            }
        }
        const biggest = Math.max(0, ...traces.map((tr) => tr.loop.filter((h) => kept.has(heFrom(top, h))).length));
        if (biggest <= maxPoints) break;
        tol *= 1.5;
    }

    // Seams: one per run between corners, numbered in order of discovery.
    const seams: Seam[] = [];
    const seamOf = new Map<string, number>();
    const out: RegionOutline[] = [];
    for (const tr of traces) {
        const normals = new Map<number, V3>();
        for (const t of tr.tris) for (let k = 0; k < 3; k++) {
            const v = top.mesh.tri[3 * t + k];
            normals.set(v, add(normals.get(v) ?? [0, 0, 0], scale(triNormal(top, t), top.area[t])));
        }
        const points: OutlinePoint[] = [];
        const loop = tr.loop;
        // The run (seam) of each half-edge: keyed by the corner it starts from and ends at, and its regions.
        let runStart = loop.findIndex((h) => corners.has(heFrom(top, h)));
        if (runStart < 0) runStart = 0;
        const n = loop.length;
        let seamHere = -1;
        let runVerts: number[] = [];
        const runSeam: number[] = new Array(n).fill(-1);
        const closeRun = (from: number, count: number, label: string): void => {
            if (label === 'o') return;
            const a = runVerts[0], b = runVerts[runVerts.length - 1];
            const fwd = a < b || (a === b && runVerts[1] <= runVerts[runVerts.length - 2]);
            const seq = fwd ? runVerts : [...runVerts].reverse();
            const other = label.startsWith('r') ? Number(label.slice(1)) : tr.r;
            const key = `${Math.min(tr.r, other)}:${Math.max(tr.r, other)}:${seq.join(',')}`;
            let id = seamOf.get(key);
            if (id === undefined) { id = seams.length; seamOf.set(key, id); seams.push({ regions: [tr.r, other], label: seams.length + 1 }); }
            for (let k = 0; k < count; k++) runSeam[(from + k) % n] = id;
        };
        let from = runStart, count = 0;
        for (let k = 0; k <= n; k++) {
            const i = (runStart + k) % n;
            const v = heFrom(top, loop[i]);
            if (k > 0 && (corners.has(v) || tr.labels[i] !== tr.labels[(i + n - 1) % n] || k === n)) {
                runVerts.push(v);
                closeRun(from, count, tr.labels[(i + n - 1) % n]);
                from = i; count = 0; runVerts = [];
            }
            if (k < n) { runVerts.push(v); count++; }
        }
        seamHere = -1;
        for (let k = 0; k < n; k++) {
            const i = (runStart + k) % n;
            const v = heFrom(top, loop[i]);
            if (k === 0 || kept.has(v)) {
                seamHere = runSeam[i];
                points.push({ v, p: vtx(top.mesh, v), n: unit(normals.get(v) ?? [0, 0, 1]), seam: seamHere });
            }
        }
        let problem = tr.problem;
        if (!problem && points.length < 3) problem = 'This region is too small to make a part.';
        out.push({ region: tr.r, tris: tr.tris, points, problem, cuts: tr.cuts });
    }
    return { regions: out, seams, tolerance: tol };
}

/** Mean of a set of unit normals, for tests. */
export const meanOf = (ns: V3[]): V3 => unit(ns.reduce((a, b) => add(a, b), [0, 0, 0] as V3));
export const facing = (a: V3, b: V3): number => dot(a, b);
