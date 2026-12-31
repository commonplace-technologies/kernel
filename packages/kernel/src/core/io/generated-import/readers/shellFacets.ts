/**
 * A B-rep shell (`ImportShell`) as polygons and facets, read off its own
 * topology: what a reader hands the builder as the shell's `fallback`, to
 * be built instead when the shell is not (decision: facets only
 * where the exact face cannot be had).
 *
 * Every face comes in, flat or curved. A flat face is its loops as one
 * polygon with holes; a NURBS face is cut on a grid over its `(u, v)`
 * region (`triangulateGridRegion`, as the kernel cuts a trimmed patch),
 * each point inside mapped through its surface; a ruled face is a strip
 * between its two rails; a cone tip a fan from its apex. Each edge is
 * sampled once, by its own curve, for every face on it, and where a NURBS
 * face's grid lines cross an edge, the edge gets a point there for the
 * faces on both sides: the facets meet point for point, so a closed shell
 * comes in closed.
 *
 * Each face out names the shell face it stands for (`ImportFace.shellFace`),
 * so the builder counts a shell face the fallback holds nothing for as
 * lost rather than built.
 * @internal
 */

import type { ImportFace, ImportNurbsSurface, ImportShell, ImportShellArc, ImportShellTrim, Vec3 } from '../ImportIR';
import { bezierPointN, nurbsDomain, nurbsSurfacePoint } from '../importNurbs';
import { newellNormal } from '../oracle';
import { weldPoints } from '../weld';
import { evenGrid, gridCrossings, snapToGridLines, triangulateGridRegion } from '../../../math/GridRegionTrim';
import { samePoint, type UvPoint, type UvTriangle } from '../../../math/RuledStripTrim';
import { PARAM_RESOLUTION } from '../../../math/tolerances/basis';
import { RENDER_DEVIATION_REL } from '../../../math/tolerances/halfEdge';
import { IMPORT_WELD_REL, STEP_FALLBACK_NORMAL_STEP_REL, STEP_FALLBACK_SLIVER_REL } from '../../../math/tolerances/io';
import { hypot2, hypot3 } from '../../../math/hypot';
import * as libm from '../../../math/fdlibm';
import { maxOf, minOf, pushAll, spliceAll } from '../../../lists';

type Shell = Omit<ImportShell, 'fallback'>;
type ShellFace = Shell['faces'][number];

/** Most segments an edge, or a grid side, is cut into. */
const MAX_SEGMENTS = 64;
/** Samples along each piece of a trim, to read the `(u, v)` of a point on its edge. */
const TRIM_SAMPLES = 16;
/**
 * A boundary point this share of a cell from a grid line is put on it (in
 * `(u, v)` only; it keeps its place in space), so the grid cuts no sliver
 * between a trim and a line it runs beside.
 */
const GRID_SNAP_DIVISIONS = 64;
/** Samples along a side of a surface's domain, for an untrimmed face. */
const SIDE_SAMPLES = 64;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dist = (a: Vec3, b: Vec3) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const lerp2 = (a: UvPoint, b: UvPoint, t: number): UvPoint => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** How far `p` is from segment `a→b`, and the parameter of the nearest point on it. */
function onSegment(p: Vec3, a: Vec3, b: Vec3): [number, number] {
    const d = sub(b, a), dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    const t = dd > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / dd)) : 0;
    return [dist(p, lerp(a, b, t)), t];
}

function arcPoint(a: ImportShellArc, t: number): Vec3 {
    const th = a.startAngle + a.sweepAngle * t;
    const y = cross(a.normal, a.refAxis);
    const rb = a.minor ?? a.radius;
    const c = libm.cos(th) * a.radius, s = libm.sin(th) * rb;
    return [a.center[0] + c * a.refAxis[0] + s * y[0], a.center[1] + c * a.refAxis[1] + s * y[1], a.center[2] + c * a.refAxis[2] + s * y[2]];
}

/** A rational cubic trim piece at `t`, in `(u, v)`. */
function trimPiecePoint(p: ImportShellTrim['pieces'][number], t: number): UvPoint {
    const s = 1 - t;
    const b = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    let u = 0, v = 0, w = 0;
    for (let i = 0; i < 4; i++) { const k = b[i] * p.weights[i]; u += k * p.controls[i][0]; v += k * p.controls[i][1]; w += k; }
    return [u / w, v / w];
}

/** A point on a ring, from an edge's samples (`s`: its parameter in sample steps along the edge's own direction) or not. */
interface RingPoint { p: Vec3; edge: number; s: number; corner?: boolean }

/** A use's points as the use runs, end to end. */
type UsePoints = RingPoint[];

/**
 * The shell's faces as polygons and facets, each naming its shell face.
 * `tol` is the reader's tolerance (the IR's units): chords keep within it,
 * or within {@link RENDER_DEVIATION_REL} of the shell's size, whichever is
 * larger. A face that cannot be cut is left out (and so counted lost).
 * @internal
 */
export function facetShell(h: Shell, tol: number): ImportFace[] {
    let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const p of h.vertices) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])]; }
    const size = h.vertices.length ? dist(lo, hi) : 0;
    const chordTol = Math.max(tol, RENDER_DEVIATION_REL * size);
    // Points nearer than this are one point to the builder (it welds them).
    const weld = IMPORT_WELD_REL * size;

    // ── each edge's samples, once
    const edgeAt = (e: number, t: number): Vec3 => {
        const x = h.edges[e];
        return x.arc ? arcPoint(x.arc, t) : x.bezier ? bezierPointN(x.bezier, t) : lerp(h.vertices[x.from], h.vertices[x.to], t);
    };
    const base = new Map<number, Vec3[]>();
    const baseSamples = (e: number): Vec3[] => {
        const hit = base.get(e);
        if (hit) return hit;
        const x = h.edges[e];
        let n = 1;
        if (x.arc || x.bezier) {
            // A curve its chord holds (a short one) is one segment: a point inside an edge shorter than a
            // face's (u, v) resolution is lost on that face, and the face across keeps it.
            for (n = 1; n < MAX_SEGMENTS; n *= 2) {
                let worst = 0;
                for (let i = 0; i < n && worst <= chordTol; i++) worst = Math.max(worst, onSegment(edgeAt(e, (i + 0.5) / n), edgeAt(e, i / n), edgeAt(e, (i + 1) / n))[0]);
                if (worst <= chordTol) break;
            }
        }
        const pts: Vec3[] = [];
        for (let i = 0; i <= n; i++) pts.push(i === 0 ? h.vertices[x.from] : i === n ? h.vertices[x.to] : edgeAt(e, i / n));
        base.set(e, pts);
        return pts;
    };
    // Points added to an edge where a grid line crosses it: by `s`, in sample steps.
    const inserts = new Map<number, number[]>();
    const insert = (e: number, s: number) => {
        const list = inserts.get(e) ?? [];
        if (list.some((x) => Math.abs(x - s) < PARAM_RESOLUTION)) return;
        list.push(s);
        inserts.set(e, list);
    };
    const edgePoints = (e: number, withInserts: boolean): RingPoint[] => {
        const b = baseSamples(e);
        const out: RingPoint[] = b.map((p, k) => ({ p, edge: e, s: k }));
        if (!withInserts) return out;
        for (const s of inserts.get(e) ?? []) {
            const k = Math.min(b.length - 2, Math.floor(s));
            if (s - k <= PARAM_RESOLUTION || s - k >= 1 - PARAM_RESOLUTION) continue;
            out.push({ p: lerp(b[k], b[k + 1], s - k), edge: e, s });
        }
        return out.sort((a, c) => a.s - c.s);
    };
    const usePoints = (x: number, withInserts: boolean): UsePoints => {
        const pts = edgePoints(x >= 0 ? x : -x - 1, withInserts);
        return x >= 0 ? pts : pts.reverse();
    };

    // ── NURBS faces: (u, v) of their boundary, grid, and the grid's crossings of the edges
    const planned = new Map<number, Placed>();
    h.faces.forEach((f, fi) => {
        if (!f.surface) return;
        try {
            const placed = place(f, f.surface.nurbs, (x) => usePoints(x, false), chordTol, tol, weld);
            if (!placed) return;
            planned.set(fi, placed);
            for (const ring of placed.rings) {
                for (let i = 0; i < ring.length; i++) {
                    const a = ring[i], b = ring[(i + 1) % ring.length];
                    // An edge's segment when both ends are samples of it, one step apart.
                    let seg: { edge: number; sa: number; sb: number } | null = null;
                    for (const x of [a, ...(a.also ?? [])]) for (const y of [b, ...(b.also ?? [])]) {
                        if (x.edge >= 0 && x.edge === y.edge && Math.abs(x.s - y.s) === 1) seg = { edge: x.edge, sa: x.s, sb: y.s };
                    }
                    if (!seg) continue;
                    const { edge, sa, sb } = seg;
                    const na = a.unit!, nb = b.unit!;
                    for (const c of gridCrossings(na, nb, placed.uGrid, placed.vGrid, placed.snapEps)) {
                        const span = hypot2(nb[0] - na[0], nb[1] - na[1]);
                        const f01 = span > 0 ? hypot2(c[0] - na[0], c[1] - na[1]) / span : 0;
                        insert(edge, sa + (sb - sa) * f01);
                    }
                }
            }
        } catch { /* left out: counted lost */ }
    });

    // ── which faces meet at each point of the edges (with their points added): a chord between two
    // boundary points a face lays is laid by the face across too only when that face is at both
    const facesAt = new Map<string, Set<number>>();
    const pointKey = (p: Vec3) => `${p[0]},${p[1]},${p[2]}`;
    const pointsOfUse: typeof usePoints = usePoints;
    const withInserts = (x: number) => pointsOfUse(x, true);
    h.faces.forEach((f, fi) => {
        for (const l of f.loops) for (const x of l) for (const q of withInserts(x)) {
            const k = pointKey(q.p);
            const at = facesAt.get(k);
            if (at) at.add(fi); else facesAt.set(k, new Set([fi]));
        }
    });
    const acrossBoth = (fi: number, p: Vec3, q: Vec3): boolean => {
        const a = facesAt.get(pointKey(p)), b = facesAt.get(pointKey(q));
        if (!a || !b) return true;
        for (const g of a) if (g !== fi && b.has(g)) return true;
        return false;
    };

    // ── every face, from the edges with their points added
    const straight = (x: number) => { const e = h.edges[x >= 0 ? x : -x - 1]; return !e.arc && !e.bezier; };
    const out: ImportFace[] = [];
    const tri = (fi: number, a: Vec3, b: Vec3, c: Vec3) => {
        // A sliver with no plane the oracle can find (its corners in line to round-off) is left out: the
        // oracle would leave it out as a bad face. A thin one with a plane is kept, or its sides open.
        const n = newellNormal([a, b, c]);
        const nl = hypot3(n[0], n[1], n[2]);
        if (!(nl > 0)) return;
        const off = (p: Vec3) => Math.abs(((p[0] - a[0]) * n[0] + (p[1] - a[1]) * n[1] + (p[2] - a[2]) * n[2]) / nl);
        if (Math.max(off(b), off(c)) > tol) return;
        out.push({ outer: [a, b, c], shellFace: fi });
    };
    h.faces.forEach((f, fi) => {
        try {
            if (f.surface) {
                const placed = planned.get(fi);
                if (!placed) return;
                for (const [a, b, c] of gridFacets(f, placed, (x) => usePoints(x, true), (p, q) => acrossBoth(fi, p, q))) tri(fi, a, b, c);
            } else if (f.ruled) {
                ruledFacets(f, (x) => usePoints(x, true), straight, (a, b, c) => tri(fi, a, b, c));
            } else if (f.tip) {
                tipFacets(f, (x) => usePoints(x, true), straight, (a, b, c) => tri(fi, a, b, c));
            } else {
                const rings = f.loops.map((l) => ringOf(l, (x) => usePoints(x, true)).map((q) => q.p));
                if (!rings.length || rings[0].length < 3) return;
                const holes = rings.slice(1).filter((r) => r.length >= 3);
                out.push({ outer: rings[0], ...(holes.length ? { holes } : {}), shellFace: fi });
            }
        } catch { /* left out: counted lost */ }
    });
    return collapseShortSides(out, Math.max(tol, weld), weld);
}

/**
 * The faces with each side shorter than `close` drawn to a point: the
 * reader's tolerance, at which the oracle judges a loop's points distinct
 * and the builder welds them on import. Only a facet's own sides are
 * drawn in, so two sheets of a thin part that lie nearer than that stay
 * apart, and a side is drawn in only where that keeps every edge between
 * two faces (its ends' common neighbors are the corners across it). A
 * facet left with two corners at one point is dropped, as the builder
 * drops it.
 * @internal
 */
export function collapseShortSides(faces: ImportFace[], close: number, weld: number): ImportFace[] {
    if (!(close > 0)) return faces;
    // Points one to the builder at its own weld are one point here.
    const all: Vec3[] = [];
    for (const f of faces) for (const l of [f.outer, ...(f.holes ?? [])]) pushAll(all, l);
    const { rep } = weldPoints(all.flat(), weld);
    const ids = new Map<number, number>();
    const at: Vec3[] = [];
    let n = 0;
    const id = () => { const w = rep[n++]; let i = ids.get(w); if (i === undefined) { i = at.length; ids.set(w, i); at.push(all[w]); } return i; };
    const loops = faces.map((f) => [f.outer, ...(f.holes ?? [])].map((l) => l.map(id)));
    const parent = at.map((_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    // Each point's neighbors and loops, kept for the points that stand for a set.
    const near = at.map(() => new Set<number>());
    const on = at.map(() => new Set<number[]>());
    const short: [number, number, number][] = [];
    for (const f of loops) for (const l of f) l.forEach((a, k) => {
        const b = l[(k + 1) % l.length];
        on[a].add(l);
        if (a === b) return;
        near[a].add(b); near[b].add(a);
        const d = dist(at[a], at[b]);
        if (d < close) short.push([d, a, b]);
    });
    short.sort((x, y) => x[0] - y[0]);
    for (const [, a0, b0] of short) {
        const a = find(a0), b = find(b0);
        if (a === b) continue;
        // The corners across the side: the third corner of each triangle on it.
        const across = new Set<number>();
        for (const l of on[a]) {
            const r = l.map(find);
            if (!r.includes(b) || new Set(r).size !== 3) continue;
            for (const x of r) if (x !== a && x !== b) across.add(x);
        }
        let ok = true;
        for (const x of near[a]) if (x !== b && near[b].has(x) && !across.has(x)) { ok = false; break; }
        if (!ok) continue;
        // The lower point stands for the set, so a set is stood for by its first point.
        const [keep, gone] = a < b ? [a, b] : [b, a];
        parent[gone] = keep;
        for (const x of near[gone]) { near[x].delete(gone); if (x !== keep) { near[x].add(keep); near[keep].add(x); } }
        near[keep].delete(gone);
        for (const l of on[gone]) on[keep].add(l);
    }
    const ring = (l: number[]): Vec3[] => {
        const r: Vec3[] = [];
        for (const p of l.map((i) => at[find(i)])) if (r[r.length - 1] !== p) r.push(p);
        while (r.length > 1 && r[0] === r[r.length - 1]) r.pop();
        return r;
    };
    const out: ImportFace[] = [];
    faces.forEach((f, k) => {
        const { holes: _was, ...rest } = f;
        const [outer, ...holes] = loops[k].map(ring);
        const kept = holes.filter((r) => r.length >= 3);
        if (outer.length >= 3) out.push({ ...rest, outer, ...(kept.length ? { holes: kept } : {}) });
    });
    return out;
}

/** A loop's points end to end, each use's first point dropped (the last one's end). */
function ringOf(loop: number[], pointsOf: (x: number) => UsePoints): RingPoint[] {
    const out: RingPoint[] = [];
    for (const x of loop) pushAll(out, pointsOf(x).slice(1));
    return out;
}

/** A ring point with its `(u, v)`. */
interface UvRingPoint extends RingPoint {
    uv: UvPoint;
    /** The edge samples this point is besides its own: the next use's first, merged into it (or the last use's end, into the first point). */
    also?: { edge: number; s: number }[];
    /** Its place in the grid's unit square, put on a grid line it is beside unless that would put it on a neighbor (`place`). */
    unit?: UvPoint;
}

interface Placed {
    rings: UvRingPoint[][];
    /** The uses (`loop:use`) whose samples run against their edge's own way: whole circles, run as their trims run. */
    turned: Set<string>;
    uGrid: number[];
    vGrid: number[];
    collapsedV?: 0 | 1;
    /** How near a grid line (normalized) a boundary point is put on it. */
    snapEps: number;
    /** Two points of space nearer than this are one (the builder welds them). */
    weld: number;
    /** Two points of space nearer than this are one to the reader's tolerance (the oracle's, and the builder's on import). */
    close: number;
    norm: (p: UvPoint) => UvPoint;
    at: (p: UvPoint) => Vec3;
}

/** A dense run of `(u, v)` and the surface's points there, to read a boundary point's `(u, v)` off. */
type Track = { uv: UvPoint; p: Vec3 }[];

/** `(u, v)` of `p` on a track: its nearest segment's, interpolated. */
function uvOn(track: Track, p: Vec3): [UvPoint, number, number] {
    let best = Infinity, uv: UvPoint = track[0].uv, at = 0;
    for (let i = 0; i + 1 < track.length; i++) {
        const [d, t] = onSegment(p, track[i].p, track[i + 1].p);
        if (d < best) { best = d; uv = lerp2(track[i].uv, track[i + 1].uv, t); at = i + t; }
    }
    return [uv, best, at];
}

/**
 * A NURBS face's boundary in `(u, v)`, and the grid it is cut on: fine
 * enough that a cell's chords keep within `chordTol`, the cells about
 * square in space.
 */
function place(f: ShellFace, s: ImportNurbsSurface, pointsOf: (x: number) => UsePoints, chordTol: number, tol: number, weld: number): Placed | null {
    const S = (u: number, v: number) => nurbsSurfacePoint(s, u, v);
    const [u0, u1, v0, v1] = nurbsDomain(s);
    // The domain's sides as tracks, for an untrimmed face (its loop is the surface's own boundary).
    const side = (a: UvPoint, b: UvPoint): Track => {
        const t: Track = [];
        for (let i = 0; i <= SIDE_SAMPLES; i++) { const uv = lerp2(a, b, i / SIDE_SAMPLES); t.push({ uv, p: S(uv[0], uv[1]) }); }
        return t;
    };
    const sides = f.trims ? [] : [side([u0, v0], [u1, v0]), side([u1, v0], [u1, v1]), side([u1, v1], [u0, v1]), side([u0, v1], [u0, v0])];
    // An untrimmed face is the whole domain: where its loop leaves one side for another not at a corner
    // (across a collapsed side), the corners between, counter-clockwise, each where the surface puts it.
    const eps = PARAM_RESOLUTION * Math.max(u1 - u0, v1 - v0);
    const onSides = (p: UvPoint): number[] => [Math.abs(p[1] - v0) <= eps, Math.abs(p[0] - u1) <= eps, Math.abs(p[1] - v1) <= eps, Math.abs(p[0] - u0) <= eps]
        .flatMap((on, k) => (on ? [k] : []));
    const cornerAfter: UvPoint[] = [[u1, v0], [u1, v1], [u0, v1], [u0, v0]];
    const withCorners = (ring: UvRingPoint[]): UvRingPoint[] => {
        const out: UvRingPoint[] = [];
        ring.forEach((a, i) => {
            out.push(a);
            const b = ring[(i + 1) % ring.length];
            const sa = onSides(a.uv), sb = onSides(b.uv);
            if (!sa.length || !sb.length || sa.some((k) => sb.includes(k))) return;
            // From the side `a` leaves by, round to the one `b` is on.
            let k = sa.length > 1 ? (sa.includes(0) && sa.includes(3) ? 0 : maxOf(sa)) : sa[0];
            for (let guard = 0; guard < 4 && !sb.includes(k); guard++) {
                const c = cornerAfter[k];
                out.push({ p: S(c[0], c[1]), edge: -1, s: 0, corner: true, uv: c });
                k = (k + 1) % 4;
            }
        });
        return out;
    };
    const turned = new Set<string>();
    const rings: UvRingPoint[][] = f.loops.map((loop, li) => {
        const ring: UvRingPoint[] = [];
        let prevUv: UvPoint | null = null;
        loop.forEach((x, k) => {
            let pts = pointsOf(x);
            // A whole circle runs either way from its one vertex (the kernel reads which from its faces):
            // its samples are run the way its trim, or the side it lies on, runs.
            const whole = pts.length > 2 && pts[0].p === pts[pts.length - 1].p;
            const turn = () => { pts = [...pts].reverse(); turned.add(`${li}:${k}`); };
            let track: Track;
            const trim = f.trims?.[li]?.[k];
            if (trim) {
                const t: Track = [];
                for (const piece of trim.pieces) for (let i = t.length ? 1 : 0; i <= TRIM_SAMPLES; i++) {
                    const uv = trimPiecePoint(piece, i / TRIM_SAMPLES);
                    t.push({ uv, p: S(uv[0], uv[1]) });
                }
                track = t;
                if (whole && uvOn(t, pts[1].p)[2] > uvOn(t, pts[pts.length - 2].p)[2]) turn();
            } else {
                if (whole) {
                    const along = (t: Track) => uvOn(t, pts[pts.length - 2].p)[2] - uvOn(t, pts[1].p)[2];
                    const best = sides.reduce((a, b) => (pts.reduce((m, q) => Math.max(m, uvOn(b, q.p)[1]), 0) < pts.reduce((m, q) => Math.max(m, uvOn(a, q.p)[1]), 0) ? b : a));
                    if (along(best) < 0) turn();
                }
                // A use the surface's collapsed side (a pole) is: one point in space, passed by the corners put in below.
                if (pts.every((q) => dist(q.p, pts[0].p) <= tol)) return;
                // The side the use runs along: nearest, running the side's way (a closed surface's two seam
                // sides are one in space, run opposite ways), and the last use's side if this one goes on along it.
                const fit = sides.map((t) => {
                    const ends = whole ? [uvOn(t, pts[1].p)[2], uvOn(t, pts[pts.length - 2].p)[2]] : [uvOn(t, pts[0].p)[2], uvOn(t, pts[pts.length - 1].p)[2]];
                    return { t, err: pts.reduce((m, q) => Math.max(m, uvOn(t, q.p)[1]), 0), forward: ends[1] > ends[0] };
                });
                const least = minOf(fit.filter((c) => c.forward).map((c) => c.err));
                const near = fit.filter((c) => c.forward && c.err <= least + tol);
                const goesOn = (c: (typeof near)[number]) => !!prevUv && hypot2(uvOn(c.t, pts[0].p)[0][0] - prevUv[0], uvOn(c.t, pts[0].p)[0][1] - prevUv[1]) <= PARAM_RESOLUTION * Math.max(u1 - u0, v1 - v0);
                const pick = near.find(goesOn) ?? near[0];
                if (!pick) throw new Error('no side');
                track = pick.t;
            }
            const uvs = pts.map((q, i) => (trim && i === 0 ? track[0].uv : trim && i === pts.length - 1 ? track[track.length - 1].uv : uvOn(track, q.p)[0]));
            pts.forEach((q, i) => {
                const last = ring[ring.length - 1];
                // A use starts where the last ended: one point, unless the loop jumped across a pole in (u, v).
                if (i === 0 && last && hypot2(last.uv[0] - uvs[0][0], last.uv[1] - uvs[0][1]) <= PARAM_RESOLUTION * Math.max(u1 - u0, v1 - v0)) { (last.also ??= []).push({ edge: q.edge, s: q.s }); return; }
                ring.push({ ...q, uv: uvs[i] });
            });
            prevUv = uvs[uvs.length - 1];
        });
        // The last point is the first, closing the loop, unless across a pole.
        const first = ring[0], last = ring[ring.length - 1];
        if (ring.length > 1 && hypot2(last.uv[0] - first.uv[0], last.uv[1] - first.uv[1]) <= PARAM_RESOLUTION * Math.max(u1 - u0, v1 - v0)) {
            ring.pop();
            pushAll((first.also ??= []), [{ edge: last.edge, s: last.s }, ...(last.also ?? [])]);
        }
        return f.trims ? ring : withCorners(ring);
    });
    if (!rings.length || rings[0].length < 3) return null;
    let ua = Infinity, ub = -Infinity, va = Infinity, vb = -Infinity;
    for (const q of rings[0]) { ua = Math.min(ua, q.uv[0]); ub = Math.max(ub, q.uv[0]); va = Math.min(va, q.uv[1]); vb = Math.max(vb, q.uv[1]); }
    if (!(ub > ua && vb > va)) return null;
    const segmentsFor = (alongU: boolean): number => {
        for (let n = 1; n < MAX_SEGMENTS; n *= 2) {
            let worst = 0;
            for (let j = 0; j <= 8 && worst <= chordTol; j++) for (let i = 0; i < n; i++) {
                const c = alongU ? va + ((vb - va) * j) / 8 : ua + ((ub - ua) * j) / 8;
                const at = (t: number) => (alongU ? S(ua + (ub - ua) * t, c) : S(c, va + (vb - va) * t));
                worst = Math.max(worst, onSegment(at((i + 0.5) / n), at(i / n), at((i + 1) / n))[0]);
            }
            if (worst <= chordTol) return n;
        }
        return MAX_SEGMENTS;
    };
    // Cut cell by cell, so a cell need not be square in space: each direction as fine as its own bend asks.
    const nu = Math.max(2, segmentsFor(true)), nv = Math.max(2, segmentsFor(false));
    // A `v`-side whose row of controls is one point (a pole), when the region reaches it.
    const row = (j: number) => Array.from({ length: s.countU }, (_, i) => s.controls[i * s.countV + j]);
    const onePoint = (r: Vec3[]) => r.every((p) => p[0] === r[0][0] && p[1] === r[0][1] && p[2] === r[0][2]);
    const vEps = PARAM_RESOLUTION * (v1 - v0);
    const collapsedV = va - v0 <= vEps && onePoint(row(0)) ? 0 : v1 - vb <= vEps && onePoint(row(s.countV - 1)) ? 1 : undefined;
    const uGrid = evenGrid(nu), vGrid = evenGrid(nv), snapEps = 1 / (Math.max(nu, nv) * GRID_SNAP_DIVISIONS);
    const norm = (p: UvPoint): UvPoint => [(p[0] - ua) / (ub - ua), (p[1] - va) / (vb - va)];
    // Each point put on a grid line it is beside, unless that puts it where its neighbor on the ring is
    // (two points of space at one (u, v), one of them would be lost): that one keeps its own place.
    for (const ring of rings) {
        for (const q of ring) q.unit = snapToGridLines(norm(q.uv), uGrid, vGrid, snapEps);
        for (let moved = true, guard = 0; moved && guard < ring.length; guard++) {
            moved = false;
            ring.forEach((q, i) => {
                const own = norm(q.uv);
                if (q.unit![0] === own[0] && q.unit![1] === own[1]) return;
                const n = ring.length, prev = ring[(i + n - 1) % n], next = ring[(i + 1) % n];
                if ((prev !== q && samePoint(prev.unit!, q.unit!) && dist(prev.p, q.p) > weld) || (next !== q && samePoint(next.unit!, q.unit!) && dist(next.p, q.p) > weld)) { q.unit = own; moved = true; }
            });
        }
    }
    return {
        rings, turned, uGrid, vGrid, snapEps, weld, close: Math.max(tol, weld), ...(collapsedV !== undefined ? { collapsedV } : {}),
        norm,
        at: (p) => S(ua + (ub - ua) * p[0], va + (vb - va) * p[1]),
    };
}

/**
 * A placed face's facets, its boundary now with the points its neighbors'
 * grids added: each boundary point keeps its place in space, the inside
 * is the surface's.
 */
function gridFacets(f: ShellFace, placed: Placed, pointsOf: (x: number) => UsePoints, acrossBoth: (p: Vec3, q: Vec3) => boolean): Vec3[][] {
    const { uGrid, vGrid } = placed;
    const at = new Map<string, Vec3>();
    const key = (p: UvPoint) => `${p[0]},${p[1]}`;
    // In the grid's unit square, each base point put on a line it is beside, as the crossings were found (`facetShell`).
    const unit: UvPoint[][] = placed.rings.map((ring, li) => {
        // The ring again, with the added points, each at its (u, v) between its base neighbors'.
        const byUse = f.loops[li].map((x, k) => (placed.turned.has(`${li}:${k}`) ? [...pointsOf(x)].reverse() : pointsOf(x)));
        // `fixed`: a point of the placed ring, already put where it goes (`place`); an added point is put on its line here.
        const full: { p: Vec3; uv: UvPoint; fixed?: boolean }[] = [];
        let r = 0;
        const n = ring.length;
        const corners = () => { while (r < n && ring[r].corner) { full.push({ p: ring[r].p, uv: ring[r].unit!, fixed: true }); r++; } };
        for (const pts of byUse) {
            corners();
            let last: { s: number; uv: UvPoint } | null = null;
            for (let i = 0; i < pts.length; i++) {
                const q = pts[i];
                if (Number.isInteger(q.s)) {
                    // A base point: the next on the placed ring, unless it was merged with the last use's end.
                    if (r < n && ring[r].p === q.p) { const uv = ring[r].unit!; full.push({ p: q.p, uv, fixed: true }); last = { s: q.s, uv }; r++; }
                    else if (i === 0 && full.length) last = { s: q.s, uv: full[full.length - 1].uv };
                    continue;
                }
                // An added point: between the base points either side of it on this use.
                const nextBase = pts.slice(i + 1).find((x) => Number.isInteger(x.s));
                // The loop's last point is its first.
                const after = !nextBase ? null : r < n && ring[r].p === nextBase.p ? ring[r] : r === n && ring[0].p === nextBase.p ? ring[0] : null;
                if (!last || !after || !nextBase) continue;
                full.push({ p: q.p, uv: lerp2(last.uv, after.unit!, (q.s - last.s) / (nextBase.s - last.s)) });
            }
        }
        corners();
        if (r !== n) throw new Error('ring mismatch');
        const q = full.map(({ uv, fixed }) => (fixed ? uv : snapToGridLines(uv, uGrid, vGrid, placed.snapEps)));
        // An added point put on a line where its neighbor already is (a neighbor's crossing beside this
        // face's own) keeps its own place, as a ring point does (`place`).
        q.forEach((p, i) => {
            if (full[i].fixed || p === full[i].uv) return;
            const m = q.length, j = (i + m - 1) % m, k = (i + 1) % m;
            if ((samePoint(q[j], p) && dist(full[j].p, full[i].p) > placed.weld) || (samePoint(q[k], p) && dist(full[k].p, full[i].p) > placed.weld)) q[i] = full[i].uv;
        });
        const out: UvPoint[] = [];
        for (let i = 0; i < full.length; i++) {
            out.push(q[i]);
            if (!at.has(key(q[i]))) at.set(key(q[i]), full[i].p);
            // A crossing the edges did not get (rounding, or a pole's side): on the chord in space.
            const a = q[i], b = q[(i + 1) % q.length], A = full[i].p, B = full[(i + 1) % full.length].p;
            for (const c of gridCrossings(a, b, uGrid, vGrid, placed.snapEps)) {
                const span = hypot2(b[0] - a[0], b[1] - a[1]);
                const fr = span > 0 ? hypot2(c[0] - a[0], c[1] - a[1]) / span : 0;
                out.push(c);
                if (!at.has(key(c))) at.set(key(c), lerp(A, B, fr));
            }
        }
        return out;
    });
    // The triangulation reads some ring points again (a crossing found from the other side); one off by
    // rounding is the ring's own point, so it keeps that point's place in space (else the surface's).
    const BUCKET = PARAM_RESOLUTION;
    const buckets = new Map<string, UvPoint[]>();
    const bucket = (u: number, v: number) => `${Math.round(u / BUCKET)},${Math.round(v / BUCKET)}`;
    for (const r of unit) for (const p of r) { const b = bucket(p[0], p[1]); const l = buckets.get(b); if (l) l.push(p); else buckets.set(b, [p]); }
    const canon = (p: UvPoint): UvPoint => {
        if (at.has(key(p))) return p;
        const bu = Math.round(p[0] / BUCKET), bv = Math.round(p[1] / BUCKET);
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const q of buckets.get(`${bu + i},${bv + j}`) ?? []) if (samePoint(p, q)) return q;
        return p;
    };
    const onRing = new Set(unit.flat().map(key));
    // A triangle of three ring points cut at its chord's middle (`chordMid`, below): whether a piece comes
    // out turned over in space, the middle (a point of the surface) lying across the edge's chord.
    const placeOf = (p: UvPoint): Vec3 => at.get(key(p)) ?? placed.at(p);
    const cutTurns = (t: UvTriangle, k: number): boolean => {
        const c = [t.a, t.b, t.c], p = c[k], q = c[(k + 1) % 3], r = c[(k + 2) % 3];
        const m: UvPoint = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        return facingSurface([p, m, r], placeOf, placed.at) < 0 || facingSurface([m, q, r], placeOf, placed.at) < 0;
    };
    const tris = flipBoundarySlivers(restoreSkipped(
        triangulateGridRegion(unit.slice(1), uGrid, vGrid, unit[0], placed.collapsedV).map((t) => ({ a: canon(t.a), b: canon(t.b), c: canon(t.c) })),
        unit, key,
    ), key, (p) => onRing.has(key(p)), { cutTurns, faces: (t) => facingSurface([t.a, t.b, t.c], placeOf, placed.at) > 0 });
    const point = (p: UvPoint): Vec3 => {
        const k = key(p);
        let v = at.get(k);
        if (!v) { v = placed.at(p); at.set(k, v); }
        return v;
    };
    // A side of a triangle from one boundary point to another not next to it is a chord across the face's
    // edge where the boundary bends through a cell. The face across that edge makes the same chord, and
    // the two meet on it as a third and fourth face would. Each such side is cut at its middle, a point
    // of the face's own surface, in both triangles on it.
    // The boundary's sides, by their points in space: a ring point at its neighbor's place in space, or
    // at its (u, v) (one the triangulation drops), is passed over.
    const ids = new Map<string, number>();
    const id = (p: Vec3) => { const s = `${p[0]},${p[1]},${p[2]}`; let k = ids.get(s); if (k === undefined) { k = ids.size; ids.set(s, k); } return k; };
    const ringSide = new Set<string>();
    for (const r of unit) {
        const kept: UvPoint[] = [];
        for (const p of r) if (!kept.length || (!samePoint(kept[kept.length - 1], p) && id(point(kept[kept.length - 1])) !== id(point(p)))) kept.push(p);
        kept.forEach((p, i) => { const a = id(point(p)), b = id(point(kept[(i + 1) % kept.length])); ringSide.add(`${a}>${b}`); ringSide.add(`${b}>${a}`); });
    }
    // One middle for each chord in space: where the face's (u, v) collapses (a pole), two sides apart in
    // (u, v) are one chord, and the triangles either side of it must meet on one point.
    const mids = new Map<string, UvPoint>();
    const chordMid = (p: UvPoint, q: UvPoint): UvPoint | null => {
        const i = id(point(p)), j = id(point(q));
        if (!onRing.has(key(p)) || !onRing.has(key(q)) || i === j || ringSide.has(`${i}>${j}`)) return null;
        // A chord too short to hold a middle apart from its ends at the reader's tolerance is left whole
        // (the face across, on the same two points, leaves it whole too).
        if (dist(point(p), point(q)) < 2 * placed.close) return null;
        // Only a face across from both ends can lay the same chord: one across the face is left whole.
        if (!acrossBoth(point(p), point(q))) return null;
        const k = i < j ? `${i},${j}` : `${j},${i}`;
        let m = mids.get(k);
        if (!m) { m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; mids.set(k, m); }
        return m;
    };
    const out: UvPoint[][] = [];
    for (const { a, b, c } of tris) {
        // Two corners at one point of space (a side the surface collapses): no triangle, cut or not.
        const ia = id(point(a)), ib = id(point(b)), ic = id(point(c));
        if (ia === ib || ib === ic || ic === ia) continue;
        // Counter-clockwise in (u, v) faces along the surface's normal, the face's; kept so when cut.
        const ab = chordMid(a, b), bc = chordMid(b, c), ca = chordMid(c, a);
        if (ab && bc && ca) out.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
        else if (ab && bc) out.push([ab, b, bc], [a, ab, bc], [a, bc, c]);
        else if (bc && ca) out.push([bc, c, ca], [b, bc, ca], [b, ca, a]);
        else if (ca && ab) out.push([ca, a, ab], [c, ca, ab], [c, ab, b]);
        else if (ab) out.push([a, ab, c], [ab, b, c]);
        else if (bc) out.push([b, bc, a], [bc, c, a]);
        else if (ca) out.push([c, ca, b], [ca, a, b]);
        else out.push([a, b, c]);
    }
    return out.map((t) => t.map(point));
}

/**
 * How far a `(u, v)` triangle, its corners at `point`, faces along the
 * surface's normal at its middle (the cosine): below zero, it is turned
 * over in space. One with no normal to read (no area, or a pole) faces
 * the face's way.
 */
function facingSurface(t: UvPoint[], point: (p: UvPoint) => Vec3, surface: (p: UvPoint) => Vec3): number {
    const [A, B, C] = t.map(point);
    const n = cross(sub(B, A), sub(C, A));
    const nl = hypot3(n[0], n[1], n[2]);
    const m: UvPoint = [(t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3];
    const span = Math.max(Math.abs(t[1][0] - t[0][0]), Math.abs(t[2][0] - t[0][0]), Math.abs(t[1][1] - t[0][1]), Math.abs(t[2][1] - t[0][1]));
    const e = span * STEP_FALLBACK_NORMAL_STEP_REL;
    const S0 = surface(m), sn = cross(sub(surface([m[0] + e, m[1]]), S0), sub(surface([m[0], m[1] + e]), S0));
    const sl = hypot3(sn[0], sn[1], sn[2]);
    if (!(nl > 0) || !(sl > 0)) return 1;
    return (n[0] * sn[0] + n[1] * sn[1] + n[2] * sn[2]) / (nl * sl);
}

/** Twice the signed area of a `(u, v)` triangle. */
const area2 = (a: UvPoint, b: UvPoint, c: UvPoint) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/**
 * How a face's `(u, v)` triangles lie in space, for {@link flipBoundarySlivers}.
 * @internal
 */
export interface InSpace {
    /** Whether the triangle cut at the middle of its side `chord` (from corner `chord` to the next) has a piece turned over in space. */
    cutTurns: (t: UvTriangle, chord: number) => boolean;
    /** Whether the triangle faces along the surface's normal in space. */
    faces: (t: UvTriangle) => boolean;
}

/**
 * A sliver of three boundary points (a ring point a hair off the chord of
 * its two neighbors on the ring, the three laid as one triangle) is
 * flipped with the triangle across that chord: the two become the quad's
 * other diagonal, from the sliver's middle corner, when both come out
 * wound as the face is. Left as it was, the chord is cut at its middle
 * (`gridFacets`), a point of the surface on the boundary to the reader's
 * tolerance that the face across lacks: the facets there lie along the
 * edge, nearly flat, and the builder's vertex sort threads the face across
 * through them, so its loop folds back on itself (NIST STC 07's bores).
 * @internal
 */
export function flipBoundarySlivers(tris: UvTriangle[], key: (p: UvPoint) => string, onRing: (p: UvPoint) => boolean, space?: InSpace): UvTriangle[] {
    const out = tris.slice();
    for (let i = 0; i < out.length; i++) {
        const t = out[i];
        const c = [t.a, t.b, t.c];
        if (!c.every(onRing)) continue;
        // Its longest side, the chord.
        let k = 0, longest = -1;
        for (let e = 0; e < 3; e++) {
            const d = hypot2(c[(e + 1) % 3][0] - c[e][0], c[(e + 1) % 3][1] - c[e][1]);
            if (d > longest) { longest = d; k = e; }
        }
        const at = area2(t.a, t.b, t.c);
        if (!(longest > 0)) continue;
        // Not thin: flipped only where cutting it at its chord's middle would turn a piece over in space.
        const wide = Math.abs(at) > STEP_FALLBACK_SLIVER_REL * longest * longest;
        if (wide && !space?.cutTurns(t, k)) continue;
        const kp = key(c[k]), kq = key(c[(k + 1) % 3]), r = c[(k + 2) % 3], kr = key(r);
        const j = out.findIndex((s, m) => {
            if (m === i) return false;
            const ks = [key(s.a), key(s.b), key(s.c)];
            return ks.includes(kp) && ks.includes(kq) && !ks.includes(kr);
        });
        if (j < 0) continue;
        const s = out[j];
        const as = area2(s.a, s.b, s.c);
        // `s` as (x, u, w): its side u → w is the chord.
        const sc = [s.a, s.b, s.c], ks = sc.map(key);
        const ix = ks.findIndex((x) => x !== kp && x !== kq);
        const x = sc[ix], u = sc[(ix + 1) % 3], w = sc[(ix + 2) % 3];
        const t1: UvTriangle = { a: x, b: u, c: r }, t2: UvTriangle = { a: x, b: r, c: w };
        if (!(area2(t1.a, t1.b, t1.c) * as > 0 && area2(t2.a, t2.b, t2.c) * as > 0)) continue;
        if (wide && !(space!.faces(t1) && space!.faces(t2))) continue;
        out[i] = t1;
        out[j] = t2;
    }
    return out;
}

/**
 * Ring points the triangulation passed over (a run of them nearly in line
 * with its ends, its slivers dropped): the triangle on the side across the
 * run is fanned over it from its third corner, so the boundary the face
 * across meets is the ring, point for point.
 */
function restoreSkipped(tris: UvTriangle[], rings: UvPoint[][], key: (p: UvPoint) => string): UvTriangle[] {
    const used = new Set<string>();
    for (const t of tris) for (const p of [t.a, t.b, t.c]) used.add(key(p));
    const out = tris.slice();
    for (const ring of rings) {
        const n = ring.length;
        const start = ring.findIndex((p) => used.has(key(p)));
        if (start < 0) continue;
        for (let i = 0; i < n;) {
            const p = ring[(start + i) % n];
            let j = i + 1;
            const run: UvPoint[] = [];
            while (j < n && !used.has(key(ring[(start + j) % n]))) run.push(ring[(start + j++) % n]);
            const q = ring[(start + j) % n];
            i = j;
            if (!run.length) continue;
            const kp = key(p), kq = key(q);
            const k = out.findIndex((t) => { const ks = [key(t.a), key(t.b), key(t.c)]; return ks.includes(kp) && ks.includes(kq); });
            if (k < 0) continue;
            const t = out[k], c = [t.a, t.b, t.c], ks = c.map(key);
            const ip = ks.indexOf(kp);
            const forward = ks[(ip + 1) % 3] === kq;
            const x = c[3 - ip - ks.indexOf(kq)];
            const chain = forward ? [p, ...run, q] : [q, ...[...run].reverse(), p];
            spliceAll(out, k, 1, chain.slice(1).map((b, m): UvTriangle => ({ a: chain[m], b, c: x })));
        }
    }
    return out;
}

/**
 * The triangle of `tris` on side `P–Q`, fanned from its third corner over
 * `inner`, the points a neighbor's grid added to that side (from `P` to
 * `Q`): the side is an edge of the shell, and the face across it has them.
 */
function fanOverSide(tris: Vec3[][], P: Vec3, Q: Vec3, inner: Vec3[]): void {
    if (!inner.length || P === Q) return;
    const k = tris.findIndex((t) => t.includes(P) && t.includes(Q));
    if (k < 0) return;
    const t = tris[k];
    const i = t.indexOf(P);
    // Counter-clockwise P, Q, X or Q, P, X: the chain runs as the side does in the triangle.
    const forward = t[(i + 1) % 3] === Q;
    const x = t[(i + 2) % 3] === Q ? t[(i + 1) % 3] : t[(i + 2) % 3];
    const chain = forward ? [P, ...inner, Q] : [Q, ...[...inner].reverse(), P];
    spliceAll(tris, k, 1, chain.slice(1).map((b, j) => [chain[j], b, x]));
}

/** Whether a use is a straight edge's (a ruling, or an edge to a cone's apex). */
type IsStraight = (x: number) => boolean;

/** A ruled face: a strip between its two rails, zipped by how far along each a point is. */
function ruledFacets(f: ShellFace, pointsOf: (x: number) => UsePoints, straight: IsStraight, tri: (a: Vec3, b: Vec3, c: Vec3) => void): void {
    const l = f.loops[0];
    if (f.loops.length !== 1 || l.length !== 4) throw new Error('not a ruled loop');
    const uses = l.map((x) => pointsOf(x));
    const k0 = straight(l[0]) && straight(l[2]) ? 1 : 0;
    const A = uses[k0].map((q) => q.p);
    let B = uses[k0 + 2].map((q) => q.p).reverse();
    // Whole circles run either way from their one vertex (the kernel reads which from the faces): the rails run alike here.
    const step = (r: Vec3[]) => sub(r[1], r[0]);
    if (A[0] === A[A.length - 1] && B[0] === B[B.length - 1] && A.length > 2 && B.length > 2) {
        const a = step(A), b = step(B);
        if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0) B = [...B].reverse();
    }
    const len = (r: Vec3[]) => { const c = [0]; for (let i = 1; i < r.length; i++) c.push(c[i - 1] + dist(r[i - 1], r[i])); return c.map((x) => (c[c.length - 1] > 0 ? x / c[c.length - 1] : 0)); };
    const ta = len(A), tb = len(B);
    const tris: Vec3[][] = [];
    let i = 0, j = 0;
    while (i < A.length - 1 || j < B.length - 1) {
        const advanceA = j >= B.length - 1 || (i < A.length - 1 && ta[i + 1] <= tb[j + 1]);
        if (advanceA) { tris.push([A[i], A[i + 1], B[j]]); i++; } else { tris.push([A[i], B[j + 1], B[j]]); j++; }
    }
    // The rulings with the points a neighbor's grid added to them: the one after A runs from A's end to
    // B's, the one after B from B's start back to A's (one seam run both ways round whole circles).
    const inner = (u: UsePoints) => u.slice(1, -1).map((q) => q.p);
    fanOverSide(tris, A[A.length - 1], B[B.length - 1], inner(uses[k0 + 1]));
    fanOverSide(tris, A[0], B[0], inner(uses[(k0 + 3) % 4]).reverse());
    for (const t of tris) tri(t[0], t[1], t[2]);
}

/** A cone tip: a fan from its apex to its rim. */
function tipFacets(f: ShellFace, pointsOf: (x: number) => UsePoints, straight: IsStraight, tri: (a: Vec3, b: Vec3, c: Vec3) => void): void {
    const l = f.loops[0];
    if (f.loops.length !== 1 || l.length !== 3) throw new Error('not a cone tip');
    const uses = l.map((x) => pointsOf(x));
    const k = Math.max(0, l.findIndex((x) => !straight(x)));
    const rim = uses[k].map((q) => q.p);
    const toApex = uses[(k + 1) % 3], fromApex = uses[(k + 2) % 3];
    const apex = toApex[toApex.length - 1].p;
    const tris: Vec3[][] = [];
    for (let i = 0; i + 1 < rim.length; i++) tris.push([rim[i], rim[i + 1], apex]);
    // The two straight edges with the points a neighbor's grid added to them.
    fanOverSide(tris, rim[rim.length - 1], apex, toApex.slice(1, -1).map((q) => q.p));
    fanOverSide(tris, apex, rim[0], fromApex.slice(1, -1).map((q) => q.p));
    for (const t of tris) tri(t[0], t[1], t[2]);
}
