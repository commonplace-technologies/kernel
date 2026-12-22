/**
 * Bands round a surface of revolution. A mesh turned about an axis (a
 * sphere, a torus, a vase) is built by hand as a stack of rings, each a
 * cone, a cylinder or a flat annulus about that axis, joined along
 * circles: the layout a lampshade or a paper lantern has. Grown charts
 * find no such order on their own (on a sphere they come out as a patchwork
 * of cones about axes of their own), so when the mesh is a surface of
 * revolution its charts are made as bands instead, and they are used when
 * there are no more of them than of grown charts.
 *
 * - The axis: every normal of a surface of revolution meets its axis, so
 *   the normal lines belong to a linear line complex of pitch 0; the
 *   complex is the least-squares one by the method of Pottmann and
 *   Randrup (1998), a 3 × 3 eigenproblem on the Schur complement of the
 *   normals' 6 × 6 Plücker moment matrix. Where any axis through a point
 *   will do (a sphere), the one nearest the model's `z` is taken.
 * - The profile: each corner as (distance from the axis, height along it).
 *   Corners in order along the profile (by their distance over the mesh
 *   from one end of it, Dijkstra's algorithm, or by their angle round the
 *   profile's middle when it is a closed loop) are averaged in short runs
 *   into a polyline; each corner's place along the profile is the arc
 *   length of its nearest point on that polyline. The mesh is a surface of
 *   revolution when every corner lies within the gap of the polyline.
 * - The bands: the profile split into the fewest runs that each lie within
 *   the gap of one straight line in the (distance, height) plane, the
 *   minimum-width strip of the run's convex hull (its width found by
 *   rotating calipers over the hull's edges, Houle and Toussaint 1988);
 *   equal runs when equal runs fit as few. A run's line is the generator of
 *   its band's cone (a cylinder when it is parallel to the axis, a plane
 *   when square to it).
 *
 * The borders between bands are moved onto the circles where their
 * surfaces meet by `paperCrossing`.
 * @internal
 */
import { APPROXIMATION_REL, RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { hypot2, hypot3 } from '@commonplace-technologies/kernel/step-support';
import type { Charts } from './paperCharts';
import { distanceTo, type Developable } from './paperSurface';
import { convexHull } from './paperMeasure';
import { vtx, type MeshTopology } from './paperMesh';
import { cross, dot, solveDense, sub, symmetricEigen, unit, type V3 } from '../stlMath';
import { libm } from '@commonplace-technologies/kernel/step-support';

type P2 = [number, number];

/** The axis of a mesh: a point on it and its unit direction. */
interface Axis { c: V3; a: V3 }

/** Eigenvalues within this share of the trace of the smallest count as the smallest (an axis is not unique). */
const SAME_EIGEN = APPROXIMATION_REL;
/** The share of the normals' moment trace added to its diagonal so that it can be solved. */
const RIDGE = RESOLUTION_REL;
/** Bins the profile is averaged in: about the square root of the corners, within these. */
const BINS_MIN = 8;
const BINS_MOST = 256;
/** The most bands a revolution layout is tried with: past this, grown charts are fewer anyway. */
const BANDS_MOST = 64;
/** A plane or cylinder is taken over a cone that strays up to this many times less. */
const FLAT_PREFERENCE = 1.5;
/** Starts tried round a closed profile. */
const CLOSED_STARTS = 12;

/**
 * The bands of `top` about its axis, each within `gap`, or null when the
 * mesh is not a surface of revolution (or `kinds` leaves out a kind a
 * band needs).
 * @internal
 */
export function revolutionCharts(top: MeshTopology, gap: number, kinds: readonly Developable['kind'][]): Charts | null {
    const m = top.mesh, nV = top.nV, nT = top.nT;
    if (nT < 4) return null;
    const axis = axisOf(top);
    if (!axis) return null;
    const { c, a } = axis;
    const rh: P2[] = [];
    for (let v = 0; v < nV; v++) {
        const q = sub(vtx(m, v), c), h = dot(q, a);
        rh.push([hypot3(q[0] - h * a[0], q[1] - h * a[1], q[2] - h * a[2]), h]);
    }
    const used = new Uint8Array(nV);
    for (let i = 0; i < 3 * nT; i++) used[m.tri[i]] = 1;
    const openV = new Uint8Array(nV);
    for (let h = 0; h < 3 * nT; h++) if (top.twin[h] < 0) { openV[m.tri[h]] = 1; openV[m.tri[3 * Math.floor(h / 3) + (h % 3 + 1) % 3]] = 1; }
    let anyOpen = false, minR = Infinity, rSum = 0, hSum = 0, n = 0;
    for (let v = 0; v < nV; v++) if (used[v]) { anyOpen ||= !!openV[v]; minR = Math.min(minR, rh[v][0]); rSum += rh[v][0]; hSum += rh[v][1]; n++; }
    const closed = !anyOpen && minR > gap;

    // Each corner's order along the profile.
    let order: Float64Array;
    if (closed) {
        const r0 = rSum / n, h0 = hSum / n;
        order = Float64Array.from(rh, ([r, h]) => libm.atan2(h - h0, r - r0));
    } else {
        // From the end of the profile lowest along the axis: a corner on the axis or on the mesh's edge.
        let low = Infinity;
        for (let v = 0; v < nV; v++) if (used[v] && (openV[v] || rh[v][0] <= gap)) low = Math.min(low, rh[v][1]);
        if (!Number.isFinite(low)) return null;
        const from: number[] = [];
        for (let v = 0; v < nV; v++) if (used[v] && (openV[v] || rh[v][0] <= gap) && rh[v][1] <= low + gap) from.push(v);
        order = overMesh(top, from);
    }
    const profile = profileOf(rh, order, used, closed);
    if (!profile) return null;
    // Each corner's arc length along the profile; the mesh is turned about the axis when all lie on it.
    const s = new Float64Array(nV);
    for (let v = 0; v < nV; v++) {
        if (!used[v]) continue;
        const near = nearestOn(profile, rh[v]);
        if (near.d > gap) return null;
        s[v] = near.s;
    }
    const total = profile.length[profile.length.length - 1];
    if (!(total > 0)) return null;

    // The bands: breaks along the profile.
    // Each triangle at its centroid's place along the profile; a band is the triangles whose centroids are
    // in its run, and must hold all their corners.
    const sOfT = new Float64Array(nT);
    for (let t = 0; t < nT; t++) {
        const [p, q, r] = [0, 1, 2].map((k) => vtx(m, m.tri[3 * t + k]));
        const g: V3 = [(p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3, (p[2] + q[2] + r[2]) / 3];
        const d = sub(g, c), h = dot(d, a);
        sOfT[t] = nearestOn(profile, [hypot3(d[0] - h * a[0], d[1] - h * a[1], d[2] - h * a[2]), h]).s;
    }
    const byS = Array.from({ length: nT }, (_, t) => t).sort((x, y) => sOfT[x] - sOfT[y]);
    const ss = byS.map((t) => sOfT[t]);
    const cornersOf = (i: number, j: number): P2[] => {
        const out: P2[] = [];
        for (let q = i; q < j; q++) for (let k = 0; k < 3; k++) out.push(rh[m.tri[3 * byS[q] + k]]);
        return out;
    };
    // Triangles with s in [s0, s1) (wrapping round a closed profile), as index ranges into byS.
    const ranges = (s0: number, s1: number): [number, number][] => {
        if (closed && s0 >= total) { s0 -= total; s1 -= total; }
        const lo = (x: number): number => { let l = 0, h = ss.length; while (l < h) { const mid = (l + h) >> 1; if (ss[mid] < x) l = mid + 1; else h = mid; } return l; };
        if (s1 <= total) return [[lo(s0), !closed && s1 >= total ? ss.length : lo(s1)]];
        return [[lo(s0), ss.length], [0, lo(s1 - total)]];
    };
    const fitsRun = (s0: number, s1: number): boolean => {
        const rs = ranges(s0, s1), run = rs.flatMap(([i, j]) => cornersOf(i, j));
        if (run.length < 2) return true;
        const f = lineFit(run, kinds);
        return !!f && f.dev <= gap;
    };
    // Greedy: each band as long as it fits (by bisection on its end), from each start tried.
    const greedy = (start: number): number[] | null => {
        const breaks = [start], end = start + total;
        while (breaks[breaks.length - 1] < end) {
            const s0 = breaks[breaks.length - 1];
            if (fitsRun(s0, end)) { breaks.push(end); break; }
            let lo = s0, hi = end;
            for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (fitsRun(s0, mid)) lo = mid; else hi = mid; }
            if (!(lo > s0)) return null;
            breaks.push(lo);
            if (breaks.length > BANDS_MOST + 1) return null;
        }
        return breaks;
    };
    let best: number[] | null = null;
    const starts = closed ? Array.from({ length: CLOSED_STARTS }, (_, k) => (total * k) / CLOSED_STARTS) : [0];
    for (const st of starts) { const b = greedy(st); if (b && (!best || b.length < best.length)) best = b; }
    if (!best) return null;
    // As many equal bands, where they fit (from the best start).
    const k = best.length - 1, st = best[0];
    const equal = Array.from({ length: k + 1 }, (_, i) => st + (total * i) / k);
    if (equal.slice(1).every((x, i) => fitsRun(equal[i], x))) best = equal;
    const breaks = best;
    const bandOfS = (x: number): number => {
        let y = x;
        if (closed) { while (y < breaks[0]) y += total; while (y >= breaks[0] + total) y -= total; }
        for (let i = 1; i < breaks.length; i++) if (y < breaks[i]) return i - 1;
        return breaks.length - 2;
    };

    // Each triangle to the band its centroid lies in.
    const of = Int32Array.from(sOfT, bandOfS);
    const count = breaks.length - 1;
    const fits: Charts['fits'] = [];
    for (let b = 0; b < count; b++) {
        const run = ranges(breaks[b], breaks[b + 1]).flatMap(([i, j]) => cornersOf(i, j));
        const f = lineFit(run, kinds);
        if (!f) return null;
        const surface = toSurface(f, axis);
        if (!surface) return null;
        let worst = 0;
        for (let t = 0; t < nT; t++) if (of[t] === b) for (let k = 0; k < 3; k++) worst = Math.max(worst, distanceTo(surface, vtx(m, m.tri[3 * t + k])));
        fits.push({ surface, gap: worst });
    }
    // A band no triangle took (a run shorter than a triangle) is folded into the one after it.
    const kept: number[] = [], to = new Int32Array(count).fill(-1);
    const has = new Uint8Array(count);
    for (let t = 0; t < nT; t++) has[of[t]] = 1;
    for (let b = 0; b < count; b++) if (has[b]) { to[b] = kept.length; kept.push(b); }
    if (!kept.length) return null;
    for (let t = 0; t < nT; t++) of[t] = to[of[t]];
    return { of, count: kept.length, fits: kept.map((b) => fits[b]) };
}

/** The axis by Pottmann and Randrup's line-complex fit, or null where the normals give none (a plane). */
function axisOf(top: MeshTopology): Axis | null {
    const m = top.mesh, M = new Float64Array(36);
    for (let t = 0; t < top.nT; t++) {
        const w = top.area[t];
        if (!(w > 0)) continue;
        const [p, q, r] = [0, 1, 2].map((k) => vtx(m, m.tri[3 * t + k]));
        const g: V3 = [(p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3, (p[2] + q[2] + r[2]) / 3];
        const nn: V3 = [top.normal[3 * t], top.normal[3 * t + 1], top.normal[3 * t + 2]];
        const l = [...cross(g, nn), ...nn];
        for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) M[6 * i + j] += w * l[i] * l[j];
    }
    // (a, ā) with l·(a, ā) = 0 for every normal line: minimize over |a| = 1, ā = -M22⁻¹ M21 a.
    // Normals all square to one direction (a cylinder) leave M22 singular: a touch of its trace on the
    // diagonal takes the least-norm moment among those that fit.
    const ridge = (M[21] + M[28] + M[35]) * RIDGE;
    const M22 = [M[21] + ridge, M[22], M[23], M[27], M[28] + ridge, M[29], M[33], M[34], M[35] + ridge];
    const cols: number[][] = [];
    for (let j = 0; j < 3; j++) {
        const col = solveDense(M22, [M[6 * 3 + j], M[6 * 4 + j], M[6 * 5 + j]], 3);
        if (!col) return null;
        cols.push(col);
    }
    // Schur complement S = M11 - M12 M22⁻¹ M21.
    const S = new Float64Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
        let x = M[6 * i + j];
        for (let k = 0; k < 3; k++) x -= M[6 * i + 3 + k] * cols[j][k];
        S[3 * i + j] = x;
    }
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) { const x = (S[3 * i + j] + S[3 * j + i]) / 2; S[3 * i + j] = x; S[3 * j + i] = x; }
    const e = symmetricEigen(S, 3), trace = Math.abs(e.values[0]) + Math.abs(e.values[1]) + Math.abs(e.values[2]);
    if (!(trace > 0)) return null;
    // Where several axes fit as well (a sphere), the one nearest z among them.
    const span = e.vectors.filter((_, i) => e.values[i] - e.values[0] <= SAME_EIGEN * trace) as V3[];
    let a: V3 = span[0];
    if (span.length > 1) {
        const z: V3 = [0, 0, 1], pz: V3 = [0, 0, 0];
        for (const v of span) { const d = dot(v, z); for (let k = 0; k < 3; k++) pz[k] += d * v[k]; }
        if (hypot3(pz[0], pz[1], pz[2]) > SAME_EIGEN) a = unit(pz);
    }
    a = unit(a);
    const abar: V3 = [0, 1, 2].map((k) => -(cols[0][k] * a[0] + cols[1][k] * a[1] + cols[2][k] * a[2])) as V3;
    // The line's moment (the pitch taken out), and its point nearest the origin.
    const pitch = dot(a, abar), mom: V3 = [abar[0] - pitch * a[0], abar[1] - pitch * a[1], abar[2] - pitch * a[2]];
    const c = cross(a, mom);
    if (!c.every(Number.isFinite)) return null;
    return { c, a };
}

/** Each vertex's distance over the mesh's edges from the set `from` (Dijkstra's algorithm). */
function overMesh(top: MeshTopology, from: number[]): Float64Array {
    const m = top.mesh, nV = top.nV, nT = top.nT;
    const start = new Int32Array(nV + 1);
    for (let h = 0; h < 3 * nT; h++) start[m.tri[h] + 1] += 2;
    for (let v = 0; v < nV; v++) start[v + 1] += start[v];
    const fill = start.slice(0, nV), nb = new Int32Array(6 * nT);
    for (let h = 0; h < 3 * nT; h++) {
        const x = m.tri[h], y = m.tri[3 * Math.floor(h / 3) + (h % 3 + 1) % 3];
        nb[fill[x]++] = y; nb[fill[y]++] = x;
    }
    const d = new Float64Array(nV).fill(Infinity);
    const heap: [number, number][] = [];
    const push = (x: [number, number]): void => {
        heap.push(x);
        for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
    };
    const pop = (): [number, number] => {
        const top0 = heap[0], last = heap.pop()!;
        if (heap.length) {
            heap[0] = last;
            for (let i = 0; ;) {
                const l = 2 * i + 1, r = l + 1; let s = i;
                if (l < heap.length && heap[l][0] < heap[s][0]) s = l;
                if (r < heap.length && heap[r][0] < heap[s][0]) s = r;
                if (s === i) break;
                [heap[s], heap[i]] = [heap[i], heap[s]]; i = s;
            }
        }
        return top0;
    };
    for (const v of from) { d[v] = 0; push([0, v]); }
    while (heap.length) {
        const [dv, v] = pop();
        if (dv > d[v]) continue;
        const p = vtx(m, v);
        for (let i = start[v]; i < start[v + 1]; i++) {
            const w = nb[i], q = vtx(m, w), dw = dv + hypot3(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
            if (dw < d[w]) { d[w] = dw; push([dw, w]); }
        }
    }
    return d;
}

/** The profile polyline: corners averaged in runs of `order`, with each point's arc length. */
interface Profile { pts: P2[]; length: number[]; closed: boolean }

function profileOf(rh: P2[], order: Float64Array, used: Uint8Array, closed: boolean): Profile | null {
    let lo = Infinity, hi = -Infinity, n = 0;
    for (let v = 0; v < rh.length; v++) if (used[v]) { if (!Number.isFinite(order[v])) return null; lo = Math.min(lo, order[v]); hi = Math.max(hi, order[v]); n++; }
    if (!(hi > lo)) return null;
    const bins = Math.min(BINS_MOST, Math.max(BINS_MIN, Math.round(Math.sqrt(n))));
    const sum = Array.from({ length: bins }, () => [0, 0, 0]);
    for (let v = 0; v < rh.length; v++) {
        if (!used[v]) continue;
        const b = Math.min(bins - 1, Math.floor(((order[v] - lo) / (hi - lo)) * bins));
        sum[b][0] += rh[v][0]; sum[b][1] += rh[v][1]; sum[b][2]++;
    }
    const pts = sum.filter((x) => x[2] > 0).map((x): P2 => [x[0] / x[2], x[1] / x[2]]);
    if (pts.length < 2) return null;
    // An open profile reaches its ends: the first and last corners in order.
    if (!closed) {
        let first = -1, last = -1;
        for (let v = 0; v < rh.length; v++) if (used[v]) { if (first < 0 || order[v] < order[first]) first = v; if (last < 0 || order[v] > order[last]) last = v; }
        pts.unshift(rh[first]); pts.push(rh[last]);
    } else pts.push(pts[0]);
    const length = [0];
    for (let i = 1; i < pts.length; i++) length.push(length[i - 1] + hypot2(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { pts, length, closed };
}

/** The nearest point of the profile to p: its arc length and distance. */
function nearestOn(pr: Profile, p: P2): { s: number; d: number } {
    let best = { s: 0, d: Infinity };
    for (let i = 1; i < pr.pts.length; i++) {
        const [ax, ay] = pr.pts[i - 1], [bx, by] = pr.pts[i], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        const u = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2)) : 0;
        const d = hypot2(p[0] - ax - u * dx, p[1] - ay - u * dy);
        if (d < best.d) best = { s: pr.length[i - 1] + u * (pr.length[i] - pr.length[i - 1]), d };
    }
    return best;
}

/** A profile run's line: a plane, cylinder or cone generator in (distance, height), and how far the run strays. */
type LineFit = { kind: 'plane'; h: number; dev: number } | { kind: 'cylinder'; r: number; dev: number } | { kind: 'cone'; p: P2; d: P2; dev: number };

/** The best line through a run: a plane or cylinder where one fits within the cone's strip, else the cone. */
function lineFit(run: P2[], kinds: readonly Developable['kind'][]): LineFit | null {
    if (run.length < 2) return null;
    let rLo = Infinity, rHi = -Infinity, hLo = Infinity, hHi = -Infinity;
    for (const [r, h] of run) { rLo = Math.min(rLo, r); rHi = Math.max(rHi, r); hLo = Math.min(hLo, h); hHi = Math.max(hHi, h); }
    const plane = kinds.includes('plane') ? { kind: 'plane' as const, h: (hLo + hHi) / 2, dev: (hHi - hLo) / 2 } : null;
    const cylinder = kinds.includes('cylinder') ? { kind: 'cylinder' as const, r: (rLo + rHi) / 2, dev: (rHi - rLo) / 2 } : null;
    const cone = kinds.includes('cone') ? stripOf(run) : null;
    const options = [plane, cylinder, cone].filter((x): x is LineFit => !!x);
    if (!options.length) return null;
    // A plane or a cylinder is taken when it strays no more than the cone does (beside the gap's scale).
    const coneDev = cone?.dev ?? Infinity;
    const flat = [plane, cylinder].filter((x) => !!x).sort((x, y) => x.dev - y.dev)[0];
    if (flat && flat.dev <= coneDev * FLAT_PREFERENCE) return flat;
    return options.sort((x, y) => x.dev - y.dev)[0];
}

/** The minimum-width strip holding the points: one side flush with a hull edge (rotating calipers). */
function stripOf(run: P2[]): LineFit | null {
    const hull = convexHull(run.map(([x, y]): [number, number] => [x, y]));
    if (hull.length < 2) return null;
    if (hull.length === 2) {
        const [[ax, ay], [bx, by]] = hull, l = hypot2(bx - ax, by - ay);
        return l > 0 ? { kind: 'cone', p: [ax, ay], d: [(bx - ax) / l, (by - ay) / l], dev: 0 } : null;
    }
    let best: LineFit | null = null;
    for (let i = 0; i < hull.length; i++) {
        const [ax, ay] = hull[i], [bx, by] = hull[(i + 1) % hull.length], l = hypot2(bx - ax, by - ay);
        if (!(l > 0)) continue;
        const dx = (bx - ax) / l, dy = (by - ay) / l;
        let far = 0;
        for (const [x, y] of hull) far = Math.max(far, Math.abs(dx * (y - ay) - dy * (x - ax)));
        if (!best || far / 2 < best.dev) best = { kind: 'cone', p: [ax - (dy * far) / 2, ay + (dx * far) / 2], d: [dx, dy], dev: far / 2 };
    }
    // The middle line lies inside the hull from its flush edge: on the side the hull is.
    if (best && best.kind === 'cone') {
        const [cx, cy] = hull.reduce((acc, [x, y]) => [acc[0] + x / hull.length, acc[1] + y / hull.length], [0, 0]);
        const side = best.d[0] * (cy - best.p[1]) - best.d[1] * (cx - best.p[0]);
        if (Math.abs(side) > best.dev) best.p = [best.p[0] + best.d[1] * 2 * best.dev, best.p[1] - best.d[0] * 2 * best.dev];
    }
    return best;
}

/** The band's surface about the axis from its profile line. */
function toSurface(f: LineFit, { c, a }: Axis): Developable | null {
    if (f.kind === 'plane') return { kind: 'plane', normal: a, d: dot(c, a) + f.h };
    if (f.kind === 'cylinder') return f.r > 0 ? { kind: 'cylinder', axis: a, center: c, radius: f.r } : null;
    // The generator opens toward a larger distance from the axis.
    let [dr, dh] = f.d;
    if (dr < 0) { dr = -dr; dh = -dh; }
    if (!(dr > 0) || dh === 0) return null;
    const hApex = f.p[1] - (f.p[0] * dh) / dr;
    const axis: V3 = dh > 0 ? a : [-a[0], -a[1], -a[2]];
    return { kind: 'cone', axis, apex: [c[0] + hApex * a[0], c[1] + hApex * a[1], c[2] + hApex * a[2]], halfAngle: libm.atan2(dr, Math.abs(dh)) };
}
