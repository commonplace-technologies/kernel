/**
 * A face on a ring torus bounded by holes alone: the whole torus less
 * them (ABC 00074548 Part 9, a ring with four posts, where Onshape writes
 * the four hole loops and a `VERTEX_LOOP` where the seams would cross).
 *
 * Such a face closes round both ways and is not a disc, so no one patch
 * of `(θ, m)` holds it: read as its loops alone, its form covers the box
 * round the holes and the face is the holes' complement there, which the
 * oracle's probes refuse, and the shell came in as facets. It is cut
 * instead along two meridians and two parallels that miss every hole into
 * four cells, each a patch whose outer loop is four arcs (exact circles)
 * and whose holes are those inside it, as the shell assembly cuts an
 * untrimmed closed face along the middle of each closed direction
 * (`brepShell.ts`).
 *
 * The cuts lie in gaps between the holes' extents, in `θ` and in `m`;
 * where the holes leave no gap either way (a hole round the tube, a band
 * of them round the axis), nothing is cut and the face is read as before.
 *
 * A face on a sphere bounded by holes alone is the same case (ABC
 * 00078195: a ball with a bore across it, its two holes and a
 * `VERTEX_LOOP` at each pole): it closes round the axis and reaches both
 * poles, and read as its loops alone it was the box round its holes,
 * most of the ball lost. It is cut along two meridians, pole to pole,
 * that miss every hole into two lunes ({@link holedSphereCut}).
 * @internal
 */
import type { Vec3 } from '../ImportIR';
import { nurbsCurveDomain, nurbsCurvePoint, type ImportNurbsCurve } from '../importNurbs';
import type { ShellEdgeCurve, ShellTrim } from './brepShell';
import { vec } from './stepGeometry';
import { conicArc, type RevolvedSurface } from './stepSurface';
import * as libm from '../../../math/fdlibm';
import { maxOf, minOf, pushAll } from '../../../lists';

const TWO_PI = 2 * Math.PI;
const wrapPi = (x: number) => x - TWO_PI * Math.ceil((x - Math.PI) / TWO_PI);
const wrap2Pi = (x: number) => x - TWO_PI * Math.floor(x / TWO_PI);

/** A loop as the reader samples it: its trims and, per trim, points with their `θ` and `m`. */
interface SampledLoop { trims: ShellTrim[]; samples: readonly (readonly { theta: number; m: number }[])[] }

/**
 * The cut: the vertices and edges it adds (indices from the bases given),
 * and each cell's loops as trims, its outer loop first.
 * @internal
 */
export interface HoledTorusCut {
    vertices: Vec3[];
    edges: { curve: ShellEdgeCurve; from: number; to: number }[];
    cells: ShellTrim[][][];
}

/** A loop's `(θ, m)`, each continuous along it. */
function unwrapped(l: SampledLoop): [number, number][] {
    const out: [number, number][] = [];
    for (const run of l.samples) for (const q of run) {
        const prev = out[out.length - 1];
        out.push(prev ? [prev[0] + wrapPi(q.theta - prev[0]), prev[1] + wrapPi(q.m - prev[1])] : [q.theta, q.m]);
    }
    return out;
}

/**
 * Two angles round a circle that miss every interval (each `[lo, hi]`,
 * narrower than a turn) by more than `clear`: the middles of the two
 * widest gaps between them, or a third and two thirds into the one gap
 * (opposite each other when there is no interval).
 * `null` when the intervals leave no such gap.
 * @internal
 */
export function cutsBetween(intervals: readonly [number, number][], clear: number): [number, number] | null {
    const spans = intervals.map(([lo, hi]): [number, number] => { const a = wrap2Pi(lo); return [a, a + (hi - lo)]; }).sort((p, q) => p[0] - q[0]);
    const merged: [number, number][] = [];
    for (const [a, b] of spans) {
        const last = merged[merged.length - 1];
        if (last && a <= last[1]) last[1] = Math.max(last[1], b); else merged.push([a, b]);
    }
    if (!merged.length) return [0, Math.PI];
    const gaps: [number, number][] = merged.map(([, b], k) => [b, k + 1 < merged.length ? merged[k + 1][0] : merged[0][0] + TWO_PI]);
    const wide = gaps.filter(([a, b]) => b - a > 4 * clear).sort((p, q) => (q[1] - q[0]) - (p[1] - p[0]));
    let cuts: number[];
    if (wide.length >= 2) cuts = wide.slice(0, 2).map(([a, b]) => (a + b) / 2);
    else if (wide.length === 1 && wide[0][1] - wide[0][0] > 6 * clear) cuts = [1, 2].map((k) => wide[0][0] + (k * (wide[0][1] - wide[0][0])) / 3);
    else return null;
    const [c0, c1] = cuts.map(wrap2Pi).sort((p, q) => p - q);
    return [c0, c1];
}

/** A circle's arc as an edge's curve: its exact rational quadratic, and the circle. */
function arcCurve(center: Vec3, refAxis: Vec3, y: Vec3, normal: Vec3, radius: number, start: number, sweep: number): ShellEdgeCurve {
    const n: ImportNurbsCurve = conicArc({ o: center, x: refAxis, y, z: normal }, radius, radius, start, sweep);
    return {
        domain: nurbsCurveDomain(n), pointAt: (t) => nurbsCurvePoint(n, t), isLinear: () => false, nurbs: n,
        arc: { center, normal, refAxis, radius, startAngle: start, sweepAngle: sweep },
    };
}

/**
 * The cut of a face on a ring torus whose loops are all holes (each
 * winds neither round the axis nor round the tube, and runs clockwise in
 * `(θ, m)`, the face on its left) or that has none (the whole torus, given
 * by a `VERTEX_LOOP` alone, ABC 00066202), or `null` when it is not such a
 * face or no cut misses the holes. `tol` is the length two points are one
 * within; `vertexBase` and `edgeBase` are the indices the new vertices
 * and edges will take.
 * @internal
 */
export function holedTorusCut(s: RevolvedSurface, loops: readonly SampledLoop[], tol: number, vertexBase: number, edgeBase: number): HoledTorusCut | null {
    const md = s.meridian;
    if (md.kind !== 'circle' || !(md.rc > md.a)) return null;
    const f = s.frame;
    // The frame turns positively about its `z` (the arcs' `normal × refAxis` is their `y`).
    if (vec.dot(vec.cross(f.z, f.x), f.y) <= 0) return null;
    const pts = loops.map(unwrapped);
    for (const p of pts) {
        if (p.length < 3) return null;
        const first = p[0], last = p[p.length - 1];
        // Contractible: back where it started, not a turn round either way.
        if (Math.abs(last[0] - first[0]) > Math.PI || Math.abs(last[1] - first[1]) > Math.PI) return null;
        let area = 0;
        for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; area += a[0] * b[1] - b[0] * a[1]; }
        if (!(area < 0)) return null;
    }
    const extent = (k: 0 | 1) => pts.map((p): [number, number] => [minOf(p.map((x) => x[k])), maxOf(p.map((x) => x[k]))]);
    const thetas = cutsBetween(extent(0), tol / md.rc), ms = cutsBetween(extent(1), tol / md.a);
    if (!thetas || !ms) return null;
    const th = [thetas[0], thetas[1], thetas[0] + TWO_PI], mm = [ms[0], ms[1], ms[0] + TWO_PI];

    // Vertices V(i, j) at (θ_i, m_j); parallels P(j, i) at m_j from θ_i to θ_{i+1}; meridians M(i, j) at θ_i from m_j to m_{j+1}.
    const V = (i: number, j: number) => vertexBase + 2 * (j % 2) + (i % 2);
    const vertices = [0, 1].flatMap((j) => [0, 1].map((i) => s.point(th[i], mm[j])));
    const edges: HoledTorusCut['edges'] = [];
    const P = (j: number, i: number) => edgeBase + 2 * (j % 2) + (i % 2);
    for (const j of [0, 1]) for (const i of [0, 1]) {
        const [rho, z] = s.meridianAt(mm[j]);
        edges.push({ curve: arcCurve(vec.add(f.o, vec.mul(f.z, z)), f.x, f.y, f.z, rho, th[i], th[i + 1] - th[i]), from: V(i, j), to: V(i + 1, j) });
    }
    const M = (i: number, j: number) => edgeBase + 4 + 2 * (i % 2) + (j % 2);
    for (const i of [0, 1]) for (const j of [0, 1]) {
        const radial = vec.add(vec.mul(f.x, libm.cos(th[i])), vec.mul(f.y, libm.sin(th[i])));
        edges.push({ curve: arcCurve(vec.add(f.o, vec.mul(radial, md.rc)), radial, f.z, vec.cross(radial, f.z), md.a, mm[j], mm[j + 1] - mm[j]), from: V(i, j), to: V(i, j + 1) });
    }
    const run = (edge: number, rev: boolean): ShellTrim => {
        const e = edges[edge - edgeBase];
        return { edge, rev, sv: rev ? e.to : e.from, ev: rev ? e.from : e.to };
    };
    // Each cell counter-clockwise in (θ, m): along its lower parallel, up its right meridian, back along its upper parallel, down its left.
    const cells: ShellTrim[][][] = [];
    for (const j of [0, 1]) for (const i of [0, 1]) cells.push([[run(P(j, i), false), run(M(i + 1, j), false), run(P(j + 1, i), true), run(M(i, j), true)]]);
    const cellOf = (x: number, cut: readonly number[]) => (wrap2Pi(x - cut[0]) < cut[1] - cut[0] ? 0 : 1);
    pts.forEach((p, k) => {
        const [t, m] = [0, 1].map((a) => (minOf(p.map((x) => x[a])) + maxOf(p.map((x) => x[a]))) / 2);
        cells[2 * cellOf(m, mm) + cellOf(t, th)].push(loops[k].trims);
    });
    return { vertices, edges, cells };
}

/**
 * The cut of a face on a sphere whose loops are all holes (each winds
 * not round the axis, runs clockwise in `(θ, m)` and keeps clear of both
 * poles), or `null` when it is not such a face or no meridian misses the
 * holes: two meridians from pole to pole, each lune between them a patch
 * whose outer loop is its two meridians (exact half circles) and the
 * poles between them, its holes those inside it. Arguments as
 * {@link holedTorusCut}'s.
 * @internal
 */
export function holedSphereCut(s: RevolvedSurface, loops: readonly SampledLoop[], tol: number, vertexBase: number, edgeBase: number): HoledTorusCut | null {
    const md = s.meridian;
    if (md.kind !== 'circle' || md.rc !== 0 || !(md.a > 0) || !loops.length) return null;
    const f = s.frame;
    if (vec.dot(vec.cross(f.z, f.x), f.y) <= 0) return null;
    const pts = loops.map(unwrapped);
    for (const p of pts) {
        if (p.length < 3) return null;
        const first = p[0], last = p[p.length - 1];
        if (Math.abs(last[0] - first[0]) > Math.PI || Math.abs(last[1] - first[1]) > Math.PI) return null;
        // Clear of the poles, where θ says nothing: a hole round one is a band's end, read as one.
        if (p.some(([, m]) => !(md.a * libm.cos(m) > 4 * tol))) return null;
        let area = 0;
        for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; area += a[0] * b[1] - b[0] * a[1]; }
        if (!(area < 0)) return null;
    }
    // Clear of the holes by `tol` at the sphere's widest, the equator: nearer the poles the meridians are nearer each other.
    const thetas = cutsBetween(pts.map((p): [number, number] => [minOf(p.map((x) => x[0])), maxOf(p.map((x) => x[0]))]), tol / md.a);
    if (!thetas) return null;
    const th = [thetas[0], thetas[1]];
    // The south pole, the north; a meridian M(i) at θ_i from the one to the other.
    const vertices = [s.point(0, -Math.PI / 2), s.point(0, Math.PI / 2)];
    const south = vertexBase, north = vertexBase + 1;
    const edges: HoledTorusCut['edges'] = th.map((t) => {
        const radial = vec.add(vec.mul(f.x, libm.cos(t)), vec.mul(f.y, libm.sin(t)));
        return { curve: arcCurve(f.o, radial, f.z, vec.cross(radial, f.z), md.a, -Math.PI / 2, Math.PI), from: south, to: north };
    });
    const run = (i: number, rev: boolean): ShellTrim => ({ edge: edgeBase + (i % 2), rev, sv: rev ? north : south, ev: rev ? south : north });
    // Each lune counter-clockwise in (θ, m): up its right meridian, across the north pole, down its left, across the south.
    const cells: ShellTrim[][][] = [0, 1].map((i) => [[run(i + 1, false), run(i, true)]]);
    pts.forEach((p, k) => {
        const t = (minOf(p.map((x) => x[0])) + maxOf(p.map((x) => x[0]))) / 2;
        cells[wrap2Pi(t - th[0]) < th[1] - th[0] ? 0 : 1].push(loops[k].trims);
    });
    return { vertices, edges, cells };
}

/** The reader's lists a cut adds to (`StepBrep`'s own). */
interface CutHost {
    vertices: Vec3[];
    edges: ShellEdgeCurve[];
    edgeEnds: [number, number][];
    edgeSource: unknown[];
    faces: { reversed: boolean; loops: { outer: boolean; trims: ShellTrim[] }[] }[];
    curved: { index: number; face: { surface: RevolvedSurface; reversed: boolean; loops: SampledLoop[] } }[];
}

/**
 * Cut a curved face of the reader ({@link holedTorusCut},
 * {@link holedSphereCut}) in place: the
 * first cell takes the face's place, the others are new faces after the
 * reader's. Returns how many faces it added.
 * @internal
 */
export function cutHoledTorus(
    c: CutHost['curved'][number], host: CutHost, samples: (t: ShellTrim, s: RevolvedSurface) => SampledLoop['samples'][number], tol: number,
): number {
    const s = c.face.surface;
    const cut = s.type === 'TOROIDAL_SURFACE' ? holedTorusCut(s, c.face.loops, tol, host.vertices.length, host.edges.length)
        : s.type === 'SPHERICAL_SURFACE' ? holedSphereCut(s, c.face.loops, tol, host.vertices.length, host.edges.length) : null;
    if (!cut) return 0;
    pushAll(host.vertices, cut.vertices);
    for (const e of cut.edges) { host.edgeSource[host.edges.push(e.curve) - 1] = null; host.edgeEnds.push([e.from, e.to]); }
    cut.cells.forEach((trims, k) => {
        const loops = trims.map((l) => ({ trims: l, samples: l.map((t) => samples(t, s)) }));
        if (k === 0) { c.face.loops = loops; return; }
        host.curved.push({ index: host.faces.length, face: { surface: s, reversed: c.face.reversed, loops } });
        host.faces.push({ reversed: c.face.reversed, loops: [] });
    });
    return cut.cells.length - 1;
}
