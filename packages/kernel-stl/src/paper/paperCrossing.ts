/**
 * Seams where the surfaces cross. A chart owns whole triangles, so its
 * border with a neighbor steps along triangle edges. The place the two
 * pieces agree is the curve where their surfaces cross: there a point of
 * the mesh stands as far from one surface as from the other, measured
 * along the mesh's normal, so the two sides of the seam meet on the page
 * and in space. Here each border between two charts of one sharp region is
 * moved onto that curve: on the triangles near the border, the difference
 * of the two signed distances is interpolated linearly over each triangle,
 * and its zero set (traced by marching triangles) is the new border; the
 * triangles it crosses are split along it. On a sphere fitted by cones the
 * seams come out as smooth curves; on a ring of cylinders, the planes
 * where neighbors meet.
 *
 * Near a corner where three charts meet the border stays where it was
 * (the triangles there are left whole), so the curve runs to that corner.
 * A border whose triangles would leave their new chart's gap, or that
 * leaves a chart in more flat pieces than before, goes back to where it
 * was, for `paperStraighten` to cut straight.
 * @internal
 */
import { ANGULAR_RESOLUTION, RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import { normalAt, projectTo, type Developable } from './paperSurface';
import { developChart } from './paperDevelop';
import { topology, vtx, type MeshTopology, type TriMesh } from './paperMesh';
import type { V3 } from '../stlMath';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export interface Crossed {
    top: MeshTopology;
    of: Int32Array;
    /** Each triangle's triangle in the input `top`. */
    parent: Int32Array;
    /** The pairs of charts whose border was moved onto the crossing, as `min * count + max`. */
    pairs: Set<number>;
}

/** How many rings of triangles beside a border its crossing may move through. */
const RINGS = 3;
/** How many edges from the old border a corner may change sides. */
const FREE = 2;
/** A crossing this close to an edge's end (a share of the edge) goes through that end instead. */
const SNAP = 0.15;
/** Rounds of taking failed borders back. */
const ROUNDS = 6;

/**
 * Move the borders between charts onto the curves where their surfaces
 * cross. `of`: each triangle's chart (of `count`); `keep(a, b)`: whether
 * the border between charts a and b may move (false across a sharp edge).
 * @internal
 */
export function crossingSeams(top: MeshTopology, of: Int32Array, count: number, surface: (c: number) => Developable, gap: number,
    keep: (a: number, b: number) => boolean): Crossed {
    const m = top.mesh, nV = top.nV, nT = top.nT;
    const same: Crossed = { top, of, parent: Int32Array.from({ length: nT }, (_, t) => t), pairs: new Set() };
    const P = (v: number): V3 => vtx(m, v);
    const pairKey = (a: number, b: number): number => Math.min(a, b) * count + Math.max(a, b);

    // Triangles about each vertex, and each vertex's charts and normal.
    const start = new Int32Array(nV + 1);
    for (let h = 0; h < 3 * nT; h++) start[m.tri[h] + 1]++;
    for (let v = 0; v < nV; v++) start[v + 1] += start[v];
    const fill = start.slice(0, nV), around = new Int32Array(3 * nT);
    for (let h = 0; h < 3 * nT; h++) around[fill[m.tri[h]]++] = h;
    const normal = new Float64Array(3 * nV);
    for (let h = 0; h < 3 * nT; h++) {
        const t = Math.floor(h / 3), v = m.tri[h];
        for (let k = 0; k < 3; k++) normal[3 * v + k] += top.normal[3 * t + k] * top.area[t];
    }
    for (let v = 0; v < nV; v++) {
        const l = hypot3(normal[3 * v], normal[3 * v + 1], normal[3 * v + 2]);
        if (l > 0) for (let k = 0; k < 3; k++) normal[3 * v + k] /= l;
    }
    const openV = new Uint8Array(nV);
    for (let h = 0; h < 3 * nT; h++) if (top.twin[h] < 0) { openV[m.tri[h]] = 1; openV[m.tri[3 * Math.floor(h / 3) + (h % 3 + 1) % 3]] = 1; }
    const chartsAt = (v: number): number[] => {
        const out: number[] = [];
        for (let i = start[v]; i < start[v + 1]; i++) { const c = of[Math.floor(around[i] / 3)]; if (!out.includes(c)) out.push(c); }
        return out;
    };
    /** The signed distance from p to the surface, along the mesh's normal n at p. */
    const signed = (s: Developable, p: V3, v: number): number => {
        const q = projectTo(s, p);
        return (p[0] - q[0]) * normal[3 * v] + (p[1] - q[1]) * normal[3 * v + 1] + (p[2] - q[2]) * normal[3 * v + 2];
    };

    // Each border between two charts that may move: its band of triangles, grown from the border's edges
    // through triangles of the two charts whose corners touch no third chart.
    interface Band { A: number; B: number; tris: Set<number> }
    const bands = new Map<number, Band>();
    const bandOf = new Int32Array(nT).fill(-1);
    const onlyTwo = (v: number, A: number, B: number): boolean => chartsAt(v).every((c) => c === A || c === B);
    for (let h = 0; h < 3 * nT; h++) {
        const tw = top.twin[h];
        if (tw < h) continue;
        const t = Math.floor(h / 3), u = Math.floor(tw / 3), A = of[t], B = of[u];
        if (A === B || !keep(A, B)) continue;
        const key = pairKey(A, B);
        if (!bands.has(key)) bands.set(key, { A: Math.min(A, B), B: Math.max(A, B), tris: new Set() });
    }
    if (!bands.size) return same;
    const bandList = [...bands.values()];
    bandList.forEach((band, b) => {
        const { A, B } = band;
        const fits = (t: number): boolean => {
            if (bandOf[t] >= 0 || (of[t] !== A && of[t] !== B)) return false;
            for (let k = 0; k < 3; k++) if (!onlyTwo(m.tri[3 * t + k], A, B)) return false;
            return true;
        };
        let ring: number[] = [];
        for (let t = 0; t < nT; t++) {
            if (of[t] !== A && of[t] !== B) continue;
            let touches = false;
            for (let k = 0; k < 3 && !touches; k++) { const tw = top.twin[3 * t + k]; if (tw >= 0 && of[Math.floor(tw / 3)] === (of[t] === A ? B : A)) touches = true; }
            if (touches && fits(t)) { bandOf[t] = b; band.tris.add(t); ring.push(t); }
        }
        for (let r = 1; r < RINGS && ring.length; r++) {
            const next: number[] = [];
            for (const t of ring) for (let k = 0; k < 3; k++) {
                const v = m.tri[3 * t + k];
                for (let i = start[v]; i < start[v + 1]; i++) {
                    const u = Math.floor(around[i] / 3);
                    if (fits(u)) { bandOf[u] = b; band.tris.add(u); next.push(u); }
                }
            }
            ring = next;
        }
    });

    // Per band, the value at each of its corners whose zero set is the new border: positive on A's side.
    const value = bandList.map((band, b) => {
        const { A, B } = band;
        const sa = surface(A), sb = surface(B);
        const g = new Map<number, number>();
        for (const t of band.tris) for (let k = 0; k < 3; k++) {
            const v = m.tri[3 * t + k];
            if (!g.has(v)) { const p = P(v); g.set(v, signed(sa, p, v) - signed(sb, p, v)); }
        }
        // Which sign is A's: the side A's triangles in the band lean to.
        let onA = 0, onB = 0, nA = 0, nB = 0;
        for (const t of band.tris) {
            const mean = (g.get(m.tri[3 * t])! + g.get(m.tri[3 * t + 1])! + g.get(m.tri[3 * t + 2])!) / 3;
            if (of[t] === A) { onA += mean; nA++; } else { onB += mean; nB++; }
        }
        if (!nA || !nB) return null;
        const sign = onA / nA >= onB / nB ? 1 : -1;
        if (!((onA / nA - onB / nB) * sign > 0)) return null;
        // How many edges each corner is from the old border, through the band. Two surfaces can cross on
        // more than one curve (two cylinders round a ring meet on two planes): a corner more than FREE
        // edges from the border keeps its side, so the new border is the crossing beside the old one.
        // Which way g rises across the border can change along it: two surfaces can also cross on a curve
        // that runs across the border (two cylinders round a ring meet on two planes, and the second one
        // cuts the tube). Each corner on the border reads the way from its neighbors on either side, and
        // each corner of the band takes the way of the border corner nearest it, so that only the crossing
        // along the border changes sides.
        const sideOf = (v: number): number => { const cs = chartsAt(v); return cs.includes(A) ? (cs.includes(B) ? 0 : 1) : -1; };
        const nearV = (v: number): number[] => {
            const out: number[] = [];
            for (let i = start[v]; i < start[v + 1]; i++) {
                const t = Math.floor(around[i] / 3);
                if (bandOf[t] !== b) continue;
                for (let k = 0; k < 3; k++) { const w = m.tri[3 * t + k]; if (w !== v && !out.includes(w)) out.push(w); }
            }
            return out;
        };
        const steps = new Map<number, number>(), way = new Map<number, number>();
        let front: number[] = [];
        for (const v of g.keys()) {
            if (sideOf(v) !== 0) continue;
            let rise = 0;
            for (const w of nearV(v)) for (const u of [w, ...nearV(w)]) rise += sideOf(u) * g.get(u)!;
            steps.set(v, 0); way.set(v, rise === 0 ? sign : Math.sign(rise)); front.push(v);
        }
        for (let r = 1; front.length; r++) {
            const next: number[] = [];
            for (const v of front) for (const w of nearV(v)) if (!steps.has(w)) { steps.set(w, r); way.set(w, way.get(v)!); next.push(w); }
            front = next;
        }
        // A corner with a triangle outside the band keeps its side: on the border (both charts) it is 0,
        // otherwise its value takes its chart's sign.
        for (const [v, x] of g) {
            if ((steps.get(v) ?? Infinity) > FREE && sideOf(v) !== 0) { g.set(v, sideOf(v) * Math.max(Math.abs(x), RESOLUTION_REL)); continue; }
            let inBand = true;
            for (let i = start[v]; i < start[v + 1] && inBand; i++) if (bandOf[Math.floor(around[i] / 3)] !== b) inBand = false;
            const w = way.get(v) ?? sign;
            if (inBand && !openV[v]) { g.set(v, w * x); continue; }
            const cs = chartsAt(v);
            if (inBand) g.set(v, w * x); // an open edge's corner: the crossing may end anywhere along it
            else if (cs.includes(A) && cs.includes(B)) g.set(v, 0);
            else g.set(v, (cs.includes(A) ? 1 : -1) * Math.max(Math.abs(x), RESOLUTION_REL));
        }
        return g;
    });

    const live = new Set(bandList.map((_, b) => b).filter((b) => value[b]));
    if (!live.size) return same;
    const before = new Map<number, number>();
    const piecesBefore = (c: number): number => {
        let n = before.get(c);
        if (n === undefined) {
            const ts: number[] = [];
            for (let t = 0; t < nT; t++) if (of[t] === c) ts.push(t);
            before.set(c, (n = developChart(top, ts, surface(c)).length));
        }
        return n;
    };
    for (let round = 0; round < ROUNDS && live.size; round++) {
        const res = cut(live);
        if (!res.bad.size) return { top: res.top, of: res.of, parent: res.parent, pairs: new Set([...live].map((b) => pairKey(bandList[b].A, bandList[b].B))) };
        for (const b of res.bad) live.delete(b);
    }
    return same;

    /** The mesh with the live bands cut along their zero sets, and the bands whose result fails. */
    function cut(liveBands: Set<number>): { top: MeshTopology; of: Int32Array; parent: Int32Array; bad: Set<number> } {
        // Snap crossings near an edge's end to that end, the same for both triangles on the edge.
        const g = new Map<number, Map<number, number>>();
        for (const b of liveBands) g.set(b, new Map(value[b]!));
        for (const b of liveBands) {
            const gb = g.get(b)!;
            for (let pass = 0; pass < 2; pass++) for (const t of bandList[b].tris) for (let k = 0; k < 3; k++) {
                const x = m.tri[3 * t + k], y = m.tri[3 * t + (k + 1) % 3], gx = gb.get(x)!, gy = gb.get(y)!;
                if (!(gx * gy < 0)) continue;
                const s = gx / (gx - gy);
                if (s < SNAP) gb.set(x, 0); else if (s > 1 - SNAP) gb.set(y, 0);
            }
        }
        const pos = Array.from(m.pos), edgeV = new Map<number, number>(), curve = new Map<number, number>();
        const onEdge = (x: number, y: number, gx: number, gy: number, b: number): number => {
            const key = Math.min(x, y) * nV + Math.max(x, y);
            let v = edgeV.get(key);
            if (v === undefined) {
                const s = gx / (gx - gy), a = P(x), c = P(y);
                v = pos.length / 3; pos.push(a[0] + s * (c[0] - a[0]), a[1] + s * (c[1] - a[1]), a[2] + s * (c[2] - a[2]));
                edgeV.set(key, v); curve.set(v, b);
            }
            return v;
        };
        const tri: number[] = [], lab: number[] = [], par: number[] = [], bandT: number[] = [];
        for (let t = 0; t < nT; t++) {
            const b = bandOf[t], v = [m.tri[3 * t], m.tri[3 * t + 1], m.tri[3 * t + 2]];
            if (b < 0 || !liveBands.has(b)) { pushAll(tri, v); lab.push(of[t]); par.push(t); bandT.push(-1); continue; }
            const { A, B } = bandList[b], gb = g.get(b)!;
            const gv = v.map((x) => gb.get(x)!);
            const pos3 = gv.some((x) => x > 0), neg3 = gv.some((x) => x < 0);
            if (!(pos3 && neg3)) {
                pushAll(tri, v); lab.push(pos3 ? A : neg3 ? B : of[t]); par.push(t); bandT.push(b);
                continue;
            }
            // Clip the triangle by the sign of g (Sutherland–Hodgman on a scalar): A's polygon and B's.
            const polyA: number[] = [], polyB: number[] = [];
            for (let k = 0; k < 3; k++) {
                const x = v[k], y = v[(k + 1) % 3], gx = gv[k], gy = gv[(k + 1) % 3];
                if (gx >= 0) polyA.push(x);
                if (gx <= 0) polyB.push(x);
                if (gx * gy < 0) { const e = onEdge(x, y, gx, gy, b); polyA.push(e); polyB.push(e); }
            }
            for (const [poly, c] of [[polyA, A], [polyB, B]] as const) {
                for (let i = 1; i + 1 < poly.length; i++) { tri.push(poly[0], poly[i], poly[i + 1]); lab.push(c); par.push(t); bandT.push(b); }
            }
        }
        // A corner the crossing went through (snapped onto it), inside the band, is on the curve too; one on
        // the mesh's open border as well, or the seam's last side, left on the facets, kinks where it ends.
        for (const b of liveBands) for (const [v, x] of g.get(b)!) {
            if (x !== 0 || curve.has(v)) continue;
            let inBand = true;
            for (let i = start[v]; i < start[v + 1] && inBand; i++) if (bandOf[Math.floor(around[i] / 3)] !== b) inBand = false;
            if (inBand) curve.set(v, b);
        }
        // The zero set is traced on the mesh's flat triangles, so it wobbles about the true crossing by their
        // facets. Each corner on it moves onto the curve where the two surfaces meet (Newton's method on the
        // two signed distances, the least-norm step), unless that is farther than the gap: the seam is then
        // the surfaces' own smooth curve, and its sides meet on it.
        const before = new Map<number, V3>();
        for (const [v, b] of curve) {
            const sa = surface(bandList[b].A), sb = surface(bandList[b].B);
            const p0: V3 = [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]];
            const x = onBoth(sa, sb, p0);
            if (x && hypot3(x[0] - p0[0], x[1] - p0[1], x[2] - p0[2]) <= gap) { before.set(v, p0); pos[3 * v] = x[0]; pos[3 * v + 1] = x[1]; pos[3 * v + 2] = x[2]; }
        }
        // A strip between two crossings near each other can close up where both curves land on one: a
        // triangle the moves flip or squeeze below a snap of its area puts its corners back, until none does.
        const at = (v: number, was: boolean): V3 => (was && before.has(v) ? before.get(v)! : [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]]);
        const normal = (a: V3, b: V3, c: V3): V3 => {
            const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        };
        for (let undone = true; undone && before.size > 0;) {
            undone = false;
            for (let i = 0; i < tri.length; i += 3) {
                const v = [tri[i], tri[i + 1], tri[i + 2]];
                if (!v.some((x) => before.has(x))) continue;
                const n0 = normal(at(v[0], true), at(v[1], true), at(v[2], true)), n1 = normal(at(v[0], false), at(v[1], false), at(v[2], false));
                const a0 = hypot3(n0[0], n0[1], n0[2]);
                if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] > SNAP * a0 * a0) continue;
                for (const x of v) {
                    const p0 = before.get(x);
                    if (p0) { pos[3 * x] = p0[0]; pos[3 * x + 1] = p0[1]; pos[3 * x + 2] = p0[2]; before.delete(x); }
                }
                undone = true;
            }
        }
        const mesh: TriMesh = { pos: Float64Array.from(pos), tri: Uint32Array.from(tri) };
        const t2 = topology(mesh), n2 = t2.nT, o2 = Int32Array.from(lab);

        // Pockets: a part of a chart cut off from the rest of it goes to the band's other chart.
        const comp = new Int32Array(n2).fill(-1), comps: { tris: number[]; label: number; area: number; band: number }[] = [];
        for (let t0 = 0; t0 < n2; t0++) {
            if (comp[t0] >= 0) continue;
            const c = { tris: [] as number[], label: o2[t0], area: 0, band: -1 }, id = comps.length;
            comps.push(c); comp[t0] = id;
            const stack = [t0];
            while (stack.length) {
                const t = stack.pop()!; c.tris.push(t); c.area += t2.area[t];
                if (bandT[t] >= 0) c.band = bandT[t];
                for (let k = 0; k < 3; k++) {
                    const tw = t2.twin[3 * t + k];
                    if (tw < 0) continue;
                    const u = Math.floor(tw / 3);
                    if (o2[u] === c.label && comp[u] < 0) { comp[u] = id; stack.push(u); }
                }
            }
        }
        // The chart's parts before the cut, to tell a new pocket from a part the chart already had.
        const partsBefore = new Map<number, number>();
        {
            const seen = new Uint8Array(nT);
            for (let t0 = 0; t0 < nT; t0++) {
                if (seen[t0]) continue;
                partsBefore.set(of[t0], (partsBefore.get(of[t0]) ?? 0) + 1);
                seen[t0] = 1;
                const stack = [t0];
                while (stack.length) {
                    const t = stack.pop()!;
                    for (let k = 0; k < 3; k++) {
                        const tw = top.twin[3 * t + k];
                        if (tw < 0) continue;
                        const u = Math.floor(tw / 3);
                        if (!seen[u] && of[u] === of[t]) { seen[u] = 1; stack.push(u); }
                    }
                }
            }
        }
        const byLabel = new Map<number, number[]>();
        comps.forEach((c, i) => (byLabel.get(c.label) ?? byLabel.set(c.label, []).get(c.label)!).push(i));
        for (const [label, ids] of byLabel) {
            const keepN = partsBefore.get(label) ?? 1;
            if (ids.length <= keepN) continue;
            // The smallest parts that a band made are pockets.
            const pockets = ids.filter((i) => comps[i].band >= 0).sort((x, y) => comps[x].area - comps[y].area).slice(0, ids.length - keepN);
            for (const i of pockets) {
                const { A, B } = bandList[comps[i].band];
                const to = label === A ? B : A;
                for (const t of comps[i].tris) o2[t] = to;
            }
        }

        // Each band's triangles within its new chart's gap at every corner, and its charts as few flat pieces as before.
        const bad = new Set<number>();
        for (let t = 0; t < n2; t++) {
            const b = bandT[t];
            if (b < 0 || bad.has(b)) continue;
            const s = surface(o2[t]);
            for (let k = 0; k < 3; k++) {
                const p = vtx(mesh, mesh.tri[3 * t + k]), q = projectTo(s, p);
                if (hypot3(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > gap) { bad.add(b); break; }
            }
        }
        if (!bad.size) {
            const byNew = new Map<number, number[]>();
            for (let t = 0; t < n2; t++) (byNew.get(o2[t]) ?? byNew.set(o2[t], []).get(o2[t])!).push(t);
            const touched = new Set<number>();
            for (const b of liveBands) { touched.add(bandList[b].A); touched.add(bandList[b].B); }
            for (const c of touched) {
                if (developChart(t2, byNew.get(c) ?? [], surface(c)).length <= piecesBefore(c)) continue;
                for (const b of liveBands) if (bandList[b].A === c || bandList[b].B === c) bad.add(b);
            }
        }
        return { top: t2, of: o2, parent: Int32Array.from(par), bad };
    }
}

/** Newton steps toward the curve where two surfaces meet. */
const NEWTON_STEPS = 12;

/**
 * The point where surfaces `a` and `b` meet nearest `p`: Newton's method on
 * their two signed distances, each step the least-norm one (along the two
 * normals), or null where the surfaces are too near parallel there or the
 * steps do not settle.
 */
function onBoth(a: Developable, b: Developable, p: V3): V3 | null {
    let x: V3 = [p[0], p[1], p[2]];
    const d = (s: Developable, y: V3, n: V3): number => { const q = projectTo(s, y); return (y[0] - q[0]) * n[0] + (y[1] - q[1]) * n[1] + (y[2] - q[2]) * n[2]; };
    for (let k = 0; k < NEWTON_STEPS; k++) {
        const na = normalAt(a, x), nb = normalAt(b, x);
        const fa = d(a, x, na), fb = d(b, x, nb);
        const aa = 1, bb = 1, ab = na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2], det = aa * bb - ab * ab;
        if (!(det > ANGULAR_RESOLUTION)) return null;
        const la = (fa * bb - fb * ab) / det, lb = (fb * aa - fa * ab) / det;
        x = [x[0] - la * na[0] - lb * nb[0], x[1] - la * na[1] - lb * nb[1], x[2] - la * na[2] - lb * nb[2]];
        if (Math.abs(la) + Math.abs(lb) <= RESOLUTION_REL * (1 + hypot3(x[0], x[1], x[2]))) return x;
    }
    return x.every(Number.isFinite) ? x : null;
}
