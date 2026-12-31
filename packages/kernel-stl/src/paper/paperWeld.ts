/**
 * Weld the paper pieces into one kernel mesh document.
 *
 * Every part becomes one face on its own surface (planar, or a trimmed-rail
 * face on its cylinder or cone), bounded by its unthinned glue loops (an
 * outline and its holes), so the
 * two sides of every seam run through the same mesh vertices and pair up
 * as twin half-edges. Each half-edge carries its own face's curve (a
 * trim-rim in that face's (u, v)); the twins' curves agree at the shared
 * corners but, between them, only within the fitting gap. Each corner
 * stays where the mesh has it when it is within half the glue gap of every
 * surface that meets there, and otherwise moves into those surfaces' slabs
 * by alternating projection.
 */
import { APPROXIMATION_REL } from '@commonplace-technologies/kernel/step-support';
import { PAPER_ANGLE_STEP } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import type { Developable } from './paperSurface';
import type { PaperPiece } from './paperParts';
import { vtx, type MeshTopology } from './paperMesh';
import { len, cross, dot, sub, unit, type V3 } from '../stlMath';
import type { V2 } from './paperMesh';
import { apexCapPlan, capPlan, railFrame, unwrap, uvCrossings, windingOf } from './paperCap';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { maxOf, minOf, pushAll } from '@commonplace-technologies/kernel/step-support';

const FORMAT_VERSION = '2026-05-06';
/** The most a face's rails turn about its axis (nine tenths of a turn); a wider part goes as strips. */
const MAX_RAIL_TURN = 1.8 * Math.PI;
/** The most one side of an outline turns about the axis of a part it bounds, after thinning. */
const MAX_SIDE_TURN = Math.PI / 4;
/** Samples along a side's row, read as the kernel reads them, to see whether it folds the loop over itself. */
const ROW_SAMPLES = 8;

/** @internal */
export interface WeldOptions {
    /** The glued seams' gap: how far apart two parts' sides may run, in the output's unit. */
    gap: number;
    /** Output units per model unit. */
    scale: number;
    /** How far a thinned outline may stand from the corners it drops, model units; 0 keeps every corner. */
    thin: number;
}

/** @internal */
export interface WeldResult {
    /** The sheet as a kernel mesh document. */
    doc: { format: string; formatVersion: string; mesh: { vertices: object[]; halfEdges: object[]; faces: object[] } };
    faces: number;
    /** Parts drawn as their mesh triangles, flat, with the reason each is not one face. */
    facets: Map<number, string>;
    /** Sides with no partner: the mesh's open edges, and the sides beside a piece left off. */
    boundary: number;
    /** Largest distance from a corner to a surface that meets there, model units. */
    cornerResidual: number;
    /** Face id → part index. */
    partOf: Map<string, number>;
    /** Each mesh corner's place on the sheet, model units. */
    positions: Map<number, V3>;
}

/** A face to write: its part, its loop of corners, and on a curved face each corner's (u, v) and the end of its last side's (a cap's slit ends at u = 1). */
type Plan = { part: number; loop: number[]; holes: number[][]; surface: object; uv: V2[] | null; holeUv?: V2[][]; lastEnd?: V2; host: object | null; S: ((uv: V2) => V3) | null };
type Retry = { facet?: [number, string]; drop?: Set<number> };

const project = (p: V3, s: Developable): V3 => {
    if (s.kind === 'plane') { const e = dot(p, s.normal) - s.d; return [p[0] - e * s.normal[0], p[1] - e * s.normal[1], p[2] - e * s.normal[2]]; }
    if (s.kind === 'cylinder') {
        const q = sub(p, s.center), h = dot(q, s.axis), r: V3 = [q[0] - h * s.axis[0], q[1] - h * s.axis[1], q[2] - h * s.axis[2]];
        const l = len(r) || 1;
        return [0, 1, 2].map((i) => s.center[i] + h * s.axis[i] + (s.radius * r[i]) / l) as V3;
    }
    // Cone: nearest point on the generator through p's angle.
    const q = sub(p, s.apex), h = dot(q, s.axis), r: V3 = [q[0] - h * s.axis[0], q[1] - h * s.axis[1], q[2] - h * s.axis[2]];
    const l = len(r) || 1;
    const g: V3 = [0, 1, 2].map((i) => libm.cos(s.halfAngle) * s.axis[i] + (libm.sin(s.halfAngle) * r[i]) / l) as V3;
    const t = Math.max(0, dot(q, g));
    return [0, 1, 2].map((i) => s.apex[i] + t * g[i]) as V3;
};
const dist = (a: V3, b: V3): number => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const area = (l: V2[]): number => { let a = 0; for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };

/** Points along a side as each face draws it, enough that the polyline through them is within a hair of the curve. */
const SIDE_SAMPLES = 32;

/**
 * A side from `p` to `q` (both on `s`) as its face draws it: on a plane the
 * chord; on a cylinder or cone the curve linear in (angle about the axis,
 * place along the generator), the line in (u, v) a rail face writes, as
 * `SIDE_SAMPLES` + 1 points.
 */
function drawnSide(s: Developable, p: V3, q: V3): V3[] {
    if (s.kind === 'plane') return [p, q];
    const fr = railFrame(s), [x, y] = unwrap([p, q], fr);
    return Array.from({ length: SIDE_SAMPLES + 1 }, (_, i) => fr.at(x[0] + ((y[0] - x[0]) * i) / SIDE_SAMPLES, x[1] + ((y[1] - x[1]) * i) / SIDE_SAMPLES));
}

/** The distance from `r` to the polyline through `pts`. */
function toPolyline(r: V3, pts: V3[]): number {
    if (pts.length === 1) return dist(r, pts[0]);
    let best = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], d = sub(pts[i + 1], a), l2 = dot(d, d), w = sub(r, a);
        const t = l2 > 0 ? Math.max(0, Math.min(1, dot(w, d) / l2)) : 0;
        best = Math.min(best, dist(r, [a[0] + t * d[0], a[1] + t * d[1], a[2] + t * d[2]]));
    }
    return best;
}


/**
 * A rail face's frame for a loop of points on a cylinder or cone: (u, v) per
 * corner, counterclockwise, and the same for each hole's corners.
 */
function railPlan(pts: V3[], s: Developable & { kind: 'cylinder' | 'cone' }, k: number, holes: V3[][] = []): { uv: V2[]; holeUv: V2[][]; surface: object; host: object; S: (uv: V2) => V3 } | string {
    const a = s.axis, e1 = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), e2 = cross(a, e1);
    const base = s.kind === 'cylinder' ? s.center : s.apex;
    const sa = s.kind === 'cone' ? libm.sin(s.halfAngle) : 0, ca = s.kind === 'cone' ? libm.cos(s.halfAngle) : 1;
    let prev = 0;
    const tg = pts.map((p, i): V2 => {
        const q = sub(p, base);
        let t = libm.atan2(dot(q, e2), dot(q, e1));
        if (i > 0) { while (t - prev > Math.PI) t -= 2 * Math.PI; while (prev - t > Math.PI) t += 2 * Math.PI; }
        prev = t;
        return [t, s.kind === 'cylinder' ? dot(q, a) : len(q)];
    });
    // Winding about the axis: a loop that goes round it is a band, not a disc.
    let w = tg[tg.length - 1][0] - tg[0][0];
    { const t = libm.atan2(dot(sub(pts[0], base), e2), dot(sub(pts[0], base), e1)); let x = t; while (x - tg[tg.length - 1][0] > Math.PI) x -= 2 * Math.PI; while (tg[tg.length - 1][0] - x > Math.PI) x += 2 * Math.PI; w = x - tg[0][0]; }
    if (Math.abs(w) > 1) return 'it wraps round its axis';
    // A hole lies inside the outline: its angles are taken on the branch nearest the outline's middle, then unwrapped along it.
    const mid = (minOf(tg.map((x) => x[0])) + maxOf(tg.map((x) => x[0]))) / 2;
    const holeTg = holes.map((h) => {
        let prev = mid;
        return h.map((p): V2 => {
            const q = sub(p, base);
            let t = libm.atan2(dot(q, e2), dot(q, e1));
            while (t - prev > Math.PI) t -= 2 * Math.PI; while (prev - t > Math.PI) t += 2 * Math.PI;
            prev = t;
            return [t, s.kind === 'cylinder' ? dot(q, a) : len(q)];
        });
    });
    const ts = tg.map((x) => x[0]), gs = tg.map((x) => x[1]);
    const tMin = minOf(ts), tMax = maxOf(ts), gMin = minOf(gs), gMax = maxOf(gs);
    if (tMax - tMin > MAX_RAIL_TURN) return 'it turns too far round its axis';
    if (s.kind === 'cone' && gMin <= APPROXIMATION_REL * (gMax || 1)) return 'it reaches its cone\'s apex';
    const tPad = 0.02, gPad = 0.02 * (gMax - gMin) + APPROXIMATION_REL;
    const g0 = s.kind === 'cone' ? Math.max(gMin - gPad, 0.5 * gMin) : gMin - gPad, g1 = gMax + gPad;
    const sweep = tMax - tMin + 2 * tPad;
    const center = (g: number): V3 => { const h = s.kind === 'cylinder' ? g : g * ca; return [base[0] + h * a[0], base[1] + h * a[1], base[2] + h * a[2]]; };
    const radius = (g: number): number => (s.kind === 'cylinder' ? s.radius : g * sa);
    // Orientation: u runs with the angle, or against it, so the loop is counterclockwise in (u, v).
    const raw = tg.map(([t, g]): V2 => [(t - (tMin - tPad)) / sweep, (g - g0) / (g1 - g0)]);
    const flip = area(raw) < 0;
    const tStart = flip ? tMax + tPad : tMin - tPad, n: V3 = flip ? [-a[0], -a[1], -a[2]] : a;
    const ref: V3 = [0, 1, 2].map((i) => libm.cos(tStart) * e1[i] + libm.sin(tStart) * e2[i]) as V3;
    const bi = cross(n, ref);
    const toUv = ([t, g]: V2): V2 => [(flip ? tStart - t : t - tStart) / sweep, (g - g0) / (g1 - g0)];
    const uv = tg.map(toUv), holeUv = holeTg.map((h) => h.map(toUv));
    if (holeUv.some((h) => h.some(([u, v]) => !(u > 0 && u < 1 && v > 0 && v < 1)))) return 'a hole reaches past its outline on its surface';
    const rail = (g: number) => ({ type: 'arc', center: center(g).map((x) => x * k), normal: n, radius: radius(g) * k, startAngle: 0, sweepAngle: sweep, refAxis: ref });
    const railA = rail(g0), railB = rail(g1);
    const S = ([u, v]: V2): V3 => {
        const th = u * sweep, g = g0 + v * (g1 - g0), c = center(g), r = radius(g);
        return [0, 1, 2].map((i) => (c[i] + r * (libm.cos(th) * ref[i] + libm.sin(th) * bi[i])) * k) as V3;
    };
    return { uv, holeUv, surface: { kind: 'trimmed-rail', railA, railB, sourceKind: 'ruled' }, host: { railA, railB }, S };
}

/**
 * Weld paper pieces into one sheet: a kernel mesh document whose faces are
 * the pieces on their surfaces and whose seams are glued (ADR-308). A
 * piece's holes are its face's inner loops. A piece that cannot be one face
 * (it wraps round its axis, or a hole crosses its outline on its surface) is
 * drawn as its mesh triangles, flat, glued to its neighbors like any other
 * part.
 * @internal
 */
export function weld(top: MeshTopology, parts: PaperPiece[], opts: WeldOptions, given?: ReadonlyMap<number, string>): WeldResult {
    const facets = new Map<number, string>(given);
    let drop = new Set<number>();
    for (let round = 0; round < 64; round++) {
        const r = weldOnce(top, parts, opts, facets, drop);
        if ('doc' in r) return r;
        if (r.facet) {
            facets.set(r.facet[0], r.facet[1]);
            // A piece drawn as triangles keeps every corner: so must its neighbors' sides along it.
            const m = top.mesh;
            for (const t of parts[r.facet[0]].tris) for (let c = 0; c < 3; c++) drop.delete(m.tri[3 * t + c]);
        }
        if (r.drop) drop = r.drop;
    }
    // Every piece as its triangles always welds.
    parts.forEach((_, i) => { if (!facets.has(i)) facets.set(i, 'its outline would not lie on its surface'); });
    return weldOnce(top, parts, opts, facets, new Set()) as WeldResult;
}

function weldOnce(top: MeshTopology, parts: PaperPiece[], opts: WeldOptions, facets: Map<number, string>, drop: Set<number>): WeldResult | Retry {
    const k = opts.scale, thin = opts.thin, m = top.mesh;
    const kept: { i: number; loops: number[][] }[] = [];
    const facetLoops: { i: number; loop: number[] }[] = [];
    parts.forEach((p, i) => {
        if (!facets.has(i) && p.loops[0].length < 3) facets.set(i, 'it has fewer than three corners');
        if (facets.has(i)) { for (const t of p.tris) facetLoops.push({ i, loop: [m.tri[3 * t], m.tri[3 * t + 1], m.tri[3 * t + 2]] }); return; }
        // One face (or set of strips) per outline, with its holes.
        for (const g of p.groups) kept.push({ i, loops: g.map((j) => p.loops[j].slice()).filter((l, j) => j === 0 || l.length >= 3) });
    });
    // Corners: as near every surface that meets there as alternating projection gets them.
    const pos = new Map<number, V3>();
    for (const { loop } of facetLoops) for (const v of loop) pos.set(v, vtx(m, v));
    const surfacesAt = new Map<number, Developable[]>();
    for (const { i, loops } of kept) for (const v of loops.flat()) { const l = surfacesAt.get(v) ?? []; if (!l.includes(parts[i].surface)) l.push(parts[i].surface); surfacesAt.set(v, l); }
    let cornerResidual = 0;
    // Each surface is taken as the slab within half the glue gap of it: a corner already that near every
    // surface stays where the mesh has it, and one that is not moves the least it can.
    const slab = opts.gap / opts.scale / 2;
    const toSlab = (p: V3, s: Developable): V3 => {
        const q = project(p, s), d = dist(p, q);
        if (d <= slab) return p;
        const f = (d - slab) / d;
        return [p[0] + f * (q[0] - p[0]), p[1] + f * (q[1] - p[1]), p[2] + f * (q[2] - p[2])];
    };
    for (const [v, ss] of surfacesAt) {
        let p = vtx(m, v);
        for (let it = 0; it < 50; it++) {
            const q = ss.map((s) => toSlab(p, s));
            p = [0, 1, 2].map((j) => q.reduce((t, x) => t + x[j], 0) / q.length) as V3;
        }
        for (const s of ss) cornerResidual = Math.max(cornerResidual, dist(p, project(p, s)));
        pos.set(v, p);
    }
    // Corners at one point (a seam cut straight through a mesh corner) are one corner.
    // "One point": within a millionth of the model's size, found on a grid of cells that size.
    let size = 0;
    for (const p of pos.values()) size = Math.max(size, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
    const near = APPROXIMATION_REL * size, cells = new Map<string, number[]>(), same = new Map<number, number>();
    for (const [v, p] of pos) {
        const c = p.map((x) => Math.floor(x / near));
        let w: number | undefined;
        for (let dx = -1; dx <= 1 && w === undefined; dx++) for (let dy = -1; dy <= 1 && w === undefined; dy++) for (let dz = -1; dz <= 1 && w === undefined; dz++) {
            for (const u of cells.get(`${c[0] + dx},${c[1] + dy},${c[2] + dz}`) ?? []) if (dist(pos.get(u)!, p) <= near) { w = u; break; }
        }
        if (w !== undefined) { same.set(v, w); continue; }
        const key = c.join(',');
        cells.set(key, [...(cells.get(key) ?? []), v]);
    }
    const merged = (loop: number[]): number[] => loop.map((v) => same.get(v) ?? v).filter((v, j, a) => v !== a[(j + a.length - 1) % a.length]);
    for (const x of kept) x.loops = x.loops.map(merged);
    for (const x of facetLoops) x.loop = merged(x.loop);
    // Thin each run of an outline between two neighbors (Ramer–Douglas–Peucker, in 3D, within `thin`), the
    // same corners for both sides of a seam: a mesh's sawtooth border, once its corners move onto the
    // surfaces, can cross itself. A run beside triangles keeps every corner.
    const owner = new Map<string, number>();
    for (const { i, loops } of [...kept, ...facetLoops.map(({ i, loop }) => ({ i, loops: [loop] }))]) for (const loop of loops) loop.forEach((a, j) => owner.set(`${a}>${loop[(j + 1) % loop.length]}`, i));
    const ends = new Set<number>(), keep = new Set<number>();
    const runsOf = (loop: number[]): { nb: number; vs: number[] }[] => {
        const n = loop.length, nb = loop.map((a, j) => owner.get(`${loop[(j + 1) % n]}>${a}`) ?? -1);
        let start = nb.findIndex((x, j) => x !== nb[(j + n - 1) % n]);
        if (start < 0) { keep.add(loop[0]); start = 0; }
        const runs: { nb: number; vs: number[] }[] = [];
        for (let j = 0; j < n;) {
            let e = j + 1;
            while (e < n && nb[(start + e) % n] === nb[(start + j) % n]) e++;
            runs.push({ nb: nb[(start + j) % n], vs: Array.from({ length: e - j + 1 }, (_, q) => loop[(start + j + q) % n]) });
            j = e;
        }
        return runs;
    };
    const turn = (sf: Developable, a: V3, b: V3): number => {
        if (sf.kind === 'plane') return 0;
        const [x, y] = unwrap([a, b], railFrame(sf));
        return Math.abs(y[0] - x[0]);
    };
    // A side is drawn on each surface it bounds as a line in that face's (u, v): on a plane the chord, on a
    // cylinder or cone a curve linear in (angle about the axis, place along the generator), which on a wide
    // cone can stand well off the chord. The dropped corners, laid on each surface, must lie within `thin`
    // of the side as drawn there, and the side as drawn within `thin` of the corners' polyline.
    const rdp = (vs: number[], surfaces: Developable[], all: boolean): void => {
        keep.add(vs[0]); keep.add(vs[vs.length - 1]); ends.add(vs[0]); ends.add(vs[vs.length - 1]);
        if (all || !(thin > 0)) { for (const v of vs) keep.add(v); return; }
        const go = (a: number, b: number): void => {
            const p = pos.get(vs[a])!, q = pos.get(vs[b])!;
            let best = -1, idx = -1, apart = 0;
            for (const sf of surfaces) {
                const on = (j: number): V3 => (sf.kind === 'plane' ? pos.get(vs[j])! : project(pos.get(vs[j])!, sf));
                const side = drawnSide(sf, on(a), on(b));
                const between: V3[] = [];
                for (let j = a; j <= b; j++) between.push(on(j));
                for (let j = a + 1; j < b; j++) {
                    const e = toPolyline(between[j - a], side);
                    if (e > best) { best = e; idx = j; }
                }
                if (b > a + 1) for (const x of side) apart = Math.max(apart, toPolyline(x, between));
            }
            if (idx >= 0 && (best > thin || apart > thin || surfaces.some((sf) => turn(sf, p, q) > MAX_SIDE_TURN))) { keep.add(vs[idx]); go(a, idx); go(idx, b); }
        };
        if (vs.length > 2) go(0, vs.length - 1);
    };
    // The tip of a piece's own slit (a run out and back through the same corners) is where the slit ends: it stays.
    for (const { loops } of kept) for (const loop of loops) loop.forEach((v, j) => { if (loop.length > 2 && loop[(j + loop.length - 1) % loop.length] === loop[(j + 1) % loop.length]) { keep.add(v); ends.add(v); } });
    for (const { i, loops } of kept) for (const loop of loops) for (const r of runsOf(loop)) {
        // A seam's run is thinned from the side of the lower part; the other side reads the same corners.
        if (r.nb >= 0 && r.nb !== i && r.nb < i && !facets.has(r.nb)) continue;
        rdp(r.vs, r.nb >= 0 && r.nb !== i && !facets.has(r.nb) ? [parts[i].surface, parts[r.nb].surface] : [parts[i].surface], r.nb >= 0 && facets.has(r.nb));
    }
    // A loop thinning would leave under three corners keeps them all, on both sides of its seams.
    const kept3 = (loop: number[]): number[] => loop.filter((v) => keep.has(v) && !drop.has(v));
    for (const x of kept) for (const loop of x.loops) if (kept3(loop).length < 3) for (const v of loop) keep.add(v);
    for (const x of kept) x.loops = x.loops.map((loop) => { const l = kept3(loop); return l.length >= 3 ? l : loop; });
    // Wide parts on a cylinder or cone go as strips between straight generators (they join along
    // those as exact lines on the one surface). A strip's cut corner is put into the neighbor's side too.
    let nextId = top.nV;
    const gapModel = opts.gap / opts.scale;
    // Corners on the sheet's open border (and new corners standing for them, or cut into a side between two):
    // the mesh's open edges, and the sides beside a triangle no part holds (a piece left off the sheet).
    const openAt = new Set<number>(), originOf = new Map<number, number>(), held = new Set(parts.flatMap((p) => p.tris));
    for (let h = 0; h < 3 * top.nT; h++) if (held.has(Math.floor(h / 3)) && (top.twin[h] < 0 || !held.has(Math.floor(top.twin[h] / 3)))) { openAt.add(m.tri[h]); openAt.add(m.tri[3 * Math.floor(h / 3) + ((h % 3) + 1) % 3]); }
    for (const [v, w] of same) if (openAt.has(v)) openAt.add(w);
    const splits = new Map<string, { id: number; frac: number }[]>();
    // Keyed by index into `kept`: a piece whose triangles meet at a corner alone has an entry per outline.
    const cutLine = new Map<number, { kept: number; line: number; t: number; g: number }>();
    const caps = new Set<number>();
    const outlineTurn = new Map<number, Map<number, number>>(); // an outline's corners' angles, unwrapped along it
    for (const [ki, { i, loops }] of kept.entries()) {
        const s = parts[i].surface, loop = loops[0];
        if (s.kind === 'plane') continue;
        const fr = railFrame(s), tg = unwrap(loop.map((v) => project(pos.get(v)!, s)), fr);
        const w = windingOf(tg, loop.map((v) => pos.get(v)!), fr);
        // A cone piece whose outline reaches the apex at a corner is a cap slit there, whichever way it winds.
        const tip = s.kind === 'cone' && loops.length === 1 && loop.some((v) => dist(project(pos.get(v)!, s), s.apex) <= APPROXIMATION_REL * maxOf(tg.map((x) => x[1])));
        if ((Math.abs(w) > 1 || tip) && s.kind === 'cone') {
            if (loops.length > 1) return { facet: [i, 'it has a hole and goes round its cone\'s apex'] };
            caps.add(ki); continue;
        }
        if (Math.abs(w) > 1) return { facet: [i, 'it wraps round its axis'] };
        const ts = tg.map((x) => x[0]), tMin = minOf(ts), tMax = maxOf(ts);
        if (tMax - tMin <= MAX_RAIL_TURN) continue;
        outlineTurn.set(ki, new Map(loop.map((v, j) => [v, tg[j][0]])));
        const n = Math.ceil((tMax - tMin) / (0.9 * MAX_RAIL_TURN));
        // A neighbor strip about the same axis may already be cut at the same angle: where its cut meets
        // this one's on the seam between them, the two would be two corners at one point (a side of no
        // length). This part's cuts then move half a strip round.
        const cutsAt = (shift: number) => {
            const cuts = Array.from({ length: n - 1 }, (_, c) => tMin + ((c + 1 + shift) * (tMax - tMin)) / n + PAPER_ANGLE_STEP);
            const out: { L: number; j: number; line: number; c: number; g: number; frac: number; p: V3 }[] = [];
            for (const [L, loop] of loops.entries()) {
                const tg = L === 0 ? unwrap(loop.map((v) => project(pos.get(v)!, s)), fr) : unwrap(loop.map((v) => project(pos.get(v)!, s)), fr, (tMin + tMax) / 2);
                for (let j = 0; j < loop.length; j++) {
                    const [t0, g0] = tg[j], [t1, g1] = tg[(j + 1) % loop.length];
                    cuts.forEach((c, line) => {
                        if ((c - t0) * (c - t1) >= 0) return;
                        const frac = (c - t0) / (t1 - t0), g = g0 + frac * (g1 - g0);
                        out.push({ L, j, line, c, g, frac, p: fr.at(c, g) });
                    });
                }
            }
            return out;
        };
        const others = [...cutLine.entries()].filter(([, x]) => x.kept !== ki).map(([id]) => pos.get(id)!);
        const meets = (cs: { p: V3 }[]) => cs.some(({ p }) => others.some((q) => dist(p, q) <= gapModel));
        let placed = cutsAt(0);
        if (meets(placed)) { const half = cutsAt(0.5); if (!meets(half)) placed = half; }
        for (const { L, j, line, c, g, frac, p } of placed) {
            const loop = loops[L], id = nextId++;
            pos.set(id, p);
            cutLine.set(id, { kept: ki, line, t: c, g });
            if (openAt.has(loop[j]) && openAt.has(loop[(j + 1) % loop.length])) openAt.add(id);
            const key = `${loop[j]}>${loop[(j + 1) % loop.length]}`;
            splits.set(key, [...(splits.get(key) ?? []), { id, frac }]);
        }
    }
    const withSplits = (loop: number[]): number[] => {
        const out: number[] = [];
        for (let j = 0; j < loop.length; j++) {
            const a = loop[j], b = loop[(j + 1) % loop.length];
            out.push(a);
            // Both parts' cuts on this side, in order along it (the same order, reversed, on the other side).
            const ids = [...(splits.get(`${a}>${b}`) ?? []), ...(splits.get(`${b}>${a}`) ?? [])].map((x) => x.id);
            if (ids.length) {
                const p = pos.get(a)!, d = sub(pos.get(b)!, p);
                ids.sort((x, y) => dot(sub(pos.get(x)!, p), d) - dot(sub(pos.get(y)!, p), d));
            }
            pushAll(out, ids);
        }
        return out;
    };
    const faceLoops: { part: number; loop: number[]; holes: number[][]; cap: boolean }[] = [];
    for (const [ki, { i, loops: l0 }] of kept.entries()) {
        const loops = l0.map(withSplits);
        const mineOf = (loop: number[]) => loop.map((v) => { const c = cutLine.get(v); return c && c.kept === ki ? c : undefined; });
        if (!loops.some((l) => mineOf(l).some(Boolean))) { faceLoops.push({ part: i, loop: loops[0], holes: loops.slice(1), cap: caps.has(ki) }); continue; }
        // The loops a cut crosses, end to end (each corner's next is the next in its own loop); a hole no cut crosses
        // goes whole into the strip round it.
        const loop: number[] = [], nextOf: number[] = [], free: number[][] = [];
        for (const l of loops) {
            if (l !== loops[0] && !mineOf(l).some(Boolean)) { free.push(l); continue; }
            const o = loop.length;
            l.forEach((v, j) => { loop.push(v); nextOf.push(o + ((j + 1) % l.length)); });
        }
        const n = loop.length, mine = mineOf(loop);
        // Pair each line's cut corners in order along the generator: chords between strips.
        const partner = new Map<number, number>();
        const lines = new Map<number, number[]>();
        mine.forEach((c, j) => { if (c) lines.set(c.line, [...(lines.get(c.line) ?? []), j]); });
        for (const js of lines.values()) {
            js.sort((x, y) => mine[x]!.g - mine[y]!.g);
            if (js.length % 2) return { facet: [i, 'a strip cut crosses its outline an odd number of times'] };
            for (let q = 0; q < js.length; q += 2) { partner.set(js[q], js[q + 1]); partner.set(js[q + 1], js[q]); }
        }
        // Walk each strip: along the outline to a cut corner, across its chord to the partner, on along the outline.
        // Each cut corner is in two strips (walked into in one, jumped to in the other), so only the other
        // corners mark a strip as found.
        const seen = new Set<number>(), strips: number[][] = [];
        for (let start = 0; start < n; start++) {
            if (seen.has(start) || partner.has(start)) continue;
            const piece: number[] = [];
            let cur = start, jumped = false;
            for (let guard = 0; guard < 2 * n; guard++) {
                if (!partner.has(cur)) seen.add(cur);
                piece.push(loop[cur]);
                if (partner.has(cur) && !jumped) { cur = partner.get(cur)!; jumped = true; } else { cur = nextOf[cur]; jumped = false; }
                if (cur === start) break;
            }
            if (piece.length >= 3) strips.push(piece);
        }
        // Each free hole goes to the strip whose outline holds the most of its corners, in (angle, place along the
        // generator): a hole may touch its strip's outline at a corner.
        // A strip is unwrapped from its first corner's angle along the outline (or its cut's); a hole is tried a turn
        // either way of the branch nearest the middle of the outline's angles.
        const s = parts[i].surface as Developable & { kind: 'cylinder' | 'cone' }, fr = railFrame(s), turnAt = outlineTurn.get(ki)!;
        const flat = (l: number[], near: number): V2[] => unwrap(l.map((v) => project(pos.get(v)!, s)), fr, near);
        const ts = [...turnAt.values()], mid = (minOf(ts) + maxOf(ts)) / 2;
        const stripTg = strips.map((l) => flat(l, cutLine.get(l[0])?.t ?? turnAt.get(l[0]) ?? mid)), holesOf = strips.map((): number[][] => []);
        const inside = ([t, g]: V2, poly: V2[]): boolean => {
            let r = false;
            for (let q = 0, p = poly.length - 1; q < poly.length; p = q++) {
                const [ta, ga] = poly[q], [tb, gb] = poly[p];
                if ((ga > g) !== (gb > g) && t < ta + ((g - ga) * (tb - ta)) / (gb - ga)) r = !r;
            }
            return r;
        };
        for (const h of free) {
            const pts = flat(h, mid);
            let at = -1, most = 0;
            for (const turn of [0, -2 * Math.PI, 2 * Math.PI]) stripTg.forEach((poly, q) => {
                const c = pts.filter(([t, g]) => inside([t + turn, g], poly)).length;
                if (c > most) { most = c; at = q; }
            });
            if (at < 0) return { facet: [i, 'a hole lies in none of its strips'] };
            holesOf[at].push(h);
        }
        strips.forEach((piece, q) => faceLoops.push({ part: i, loop: piece, holes: holesOf[q], cap: false }));
    }
    // Faces.
    const plans: Plan[] = [];
    for (const { part: i, loop, holes, cap } of faceLoops) {
        const s = parts[i].surface;
        if (s.kind === 'plane') { plans.push({ part: i, loop, holes, surface: { kind: 'planar' }, uv: null, host: null, S: null }); continue; }
        if (s.kind === 'cone' && cap) {
            const on = loop.map((v) => project(pos.get(v)!, s));
            // A cap that reaches the apex is slit where it does; else (or where that will not do) at a ruling of its own.
            const t = apexCapPlan(loop, on, s, k);
            if (t && typeof t !== 'string') {
                // A corner on the apex moves onto it, if that keeps it within the slab of every surface that meets there.
                const p = s.apex, apex = t.apex >= 0 ? t.apex : nextId++;
                if (!(surfacesAt.get(apex) ?? []).every((sf) => dist(p, project(p, sf)) <= slab)) return { facet: [i, 'its outline reaches its cone\'s apex off its neighbors\' surfaces'] };
                pos.set(apex, p);
                plans.push({ part: i, loop: [apex, ...t.loop], holes: [], surface: t.surface, uv: t.uv, lastEnd: t.lastEnd, host: t.host, S: t.S });
                continue;
            }
            const apex = nextId++;
            pos.set(apex, s.apex);
            const c = capPlan(on, s, k);
            if (typeof c === 'string') return { facet: [i, t ?? c] };
            const from = [...loop.slice(c.start), ...loop.slice(0, c.start)];
            plans.push({ part: i, loop: [apex, ...from, from[0]], holes: [], surface: c.surface, uv: [[0, 1], ...c.uv, [1, c.uv[0][1]]], lastEnd: [1, 1], host: c.host, S: c.S });
            continue;
        }
        const on = (l: number[]): V3[] => l.map((v) => project(pos.get(v)!, s));
        const r = railPlan(on(loop), s, k, holes.map(on));
        if (typeof r === 'string') return { facet: [i, r] };
        const uvs = [r.uv, ...r.holeUv];
        for (let a = 1; a < uvs.length; a++) for (let b = 0; b < a; b++) if (loopsCross(uvs[a], uvs[b])) return { facet: [i, 'a hole crosses its outline on its surface'] };
        for (const h of r.holeUv) if (uvCrossings(h).length) return { facet: [i, 'a hole crosses itself on its surface'] };
        plans.push({ part: i, loop, holes, surface: r.surface, uv: r.uv, holeUv: r.holeUv, host: r.host, S: r.S });
    }
    // A face whose outline crosses itself in (u, v), where moving its corners onto the surfaces folded a short
    // stretch back: the corners strictly inside the fold are dropped (on both sides of each seam), and again.
    const more = new Set(drop), onFacet = new Set(facetLoops.flatMap((x) => x.loop));
    for (const f of plans) if (f.uv && !f.lastEnd) for (const [i, j] of uvCrossings(f.uv)) {
        const n = f.loop.length, inner = j - i <= n - (j - i) ? Array.from({ length: j - i }, (_, q) => i + 1 + q) : Array.from({ length: n - (j - i) }, (_, q) => (j + 1 + q) % n);
        let any = false;
        for (const q of inner) { const v = f.loop[q]; if (v < top.nV && !ends.has(v) && !onFacet.has(v) && !more.has(v)) { more.add(v); any = true; } }
        // A fold whose corners another fold already drops this round waits for that round.
        if (!any && !inner.some((q) => more.has(f.loop[q]) && !drop.has(f.loop[q]))) return { facet: [f.part, 'its outline crosses itself on its surface'] };
    }
    if (more.size > drop.size) return { drop: more };
    // A triangle beside a strip's cut takes the cut's corner on its side too (off its plane by the side's sag, within the seam's gap).
    for (const { i, loop } of facetLoops) {
        if (loop.length < 3) continue;
        const l = withSplits(loop);
        if (l.length === 3) { plans.push({ part: i, loop: l, holes: [], surface: { kind: 'planar' }, uv: null, host: null, S: null }); continue; }
        // A cut corner makes the triangle a polygon off its plane: a fan of triangles from the corner
        // (an original one or a cut) that keeps the smallest of them largest.
        const areaOf = (a: number, b: number, c: number): number => len(cross(sub(pos.get(b)!, pos.get(a)!), sub(pos.get(c)!, pos.get(a)!)));
        let best: number[] = l, score = -1;
        for (let at = 0; at < l.length; at++) {
            const r = [...l.slice(at), ...l.slice(0, at)];
            let worst = Infinity;
            for (let q = 1; q + 1 < r.length; q++) worst = Math.min(worst, areaOf(r[0], r[q], r[q + 1]));
            if (worst > score) { score = worst; best = r; }
        }
        for (let q = 1; q + 1 < best.length; q++) plans.push({ part: i, loop: [best[0], best[q], best[q + 1]], holes: [], surface: { kind: 'planar' }, uv: null, host: null, S: null });
    }
    // Parts that meet at a corner without a seam between them there (along an open border, or beside a part
    // left out) can't share it: the kernel reads a corner's gap from the seams round it. Each group of parts that
    // seams join at the corner keeps one copy; the first group keeps the corner, the others get their own.
    const sides = new Map<string, number>();
    const loopsOf = (f: Plan): number[][] => [f.loop, ...f.holes];
    for (const f of plans) for (const l of loopsOf(f)) l.forEach((a, j) => sides.set(`${a}>${l[(j + 1) % l.length]}`, f.part));
    const groupAt = new Map<number, Map<number, number>>(); // vertex → part → group (a part index)
    const find = (g: Map<number, number>, x: number): number => { while (g.get(x) !== x) x = g.get(x)!; return x; };
    for (const f of plans) for (const l of loopsOf(f)) l.forEach((a, j) => {
        const b = l[(j + 1) % l.length], other = sides.get(`${b}>${a}`);
        for (const v of [a, b]) {
            const g = groupAt.get(v) ?? new Map<number, number>();
            groupAt.set(v, g);
            if (!g.has(f.part)) g.set(f.part, f.part);
            if (other === undefined || other === f.part) continue;
            if (!g.has(other)) g.set(other, other);
            const x = find(g, f.part), y = find(g, other);
            if (x !== y) g.set(Math.max(x, y), Math.min(x, y));
        }
    });
    const copyOf = new Map<string, number>();
    for (const f of plans) for (const l of loopsOf(f)) l.forEach((v, j) => {
        const g = groupAt.get(v)!, root = find(g, f.part);
        if (root === minOf([...g.keys()].map((x) => find(g, x)))) return;
        const key = `${v}:${root}`;
        let c = copyOf.get(key);
        if (c === undefined) { c = nextId++; copyOf.set(key, c); originOf.set(c, v); pos.set(c, facets.has(f.part) ? pos.get(v)! : project(pos.get(v)!, parts[f.part].surface)); }
        l[j] = c;
    });
    // Half-edges: side j of face f runs loop[j] → loop[j + 1].
    type HE = { id: string; vertex: string; twin?: string; glued?: { gap: number }; next?: string; prev?: string; face?: string; curve?: object; from: number; to: number };
    const hes: HE[] = [];
    const byKey = new Map<string, HE[]>();
    const outOf = new Map<number, string>();
    const partOf = new Map<string, number>();
    // Side j of a face's loops counted end to end (the outline, then each hole): `h<face>_<j>`.
    const firstSide: number[][] = [];
    plans.forEach((f, fi) => {
        const fid = `f${fi}`, starts: number[] = [];
        partOf.set(fid, f.part);
        let o = 0;
        loopsOf(f).forEach((l, L) => {
            const n = l.length, uv = L === 0 ? f.uv : f.holeUv?.[L - 1] ?? null, lastEnd = L === 0 ? f.lastEnd : undefined;
            starts.push(o);
            for (let j = 0; j < n; j++) {
                const a = l[j], b = l[(j + 1) % n];
                // A cap's two sides to and from its apex are straight rulings, written as lines (`developConeTip` reads them so).
                const ruling = lastEnd !== undefined && (j === 0 || j === n - 1);
                const curve = uv && !ruling ? { type: 'trim-rim', host: f.host, uvCurve: { type: 'uv-line', start: uv[j], end: j === n - 1 && lastEnd ? lastEnd : uv[(j + 1) % n] }, offset: 0 } : undefined;
                const h: HE = { id: `h${fi}_${o + j}`, vertex: `v${b}`, next: `h${fi}_${o + ((j + 1) % n)}`, prev: `h${fi}_${o + ((j + n - 1) % n)}`, face: fid, ...(curve ? { curve } : {}), from: a, to: b };
                hes.push(h);
                const key = `${a}>${b}`;
                byKey.set(key, [...(byKey.get(key) ?? []), h]);
                outOf.set(a, h.id);
            }
            o += n;
        });
        firstSide.push(starts);
    });
    // Twins; a side with no partner gets a boundary twin with no face.
    const byKeyId = new Map<string, HE>();
    for (const h of hes) byKeyId.set(h.id, h);
    const boundary: HE[] = [];
    for (const h of [...hes]) {
        if (h.twin) continue;
        const other = (byKey.get(`${h.to}>${h.from}`) ?? []).find((x) => !x.twin);
        if (other) {
            h.twin = other.id; other.twin = h.id;
            // Two parts' sides agree at the corners and, between them, only within the gap: a glued seam
            // (ADR-308). Two strips of one part meet along an exact generator, two triangles along a line.
            if (partOf.get(h.face!) !== partOf.get(other.face!)) h.glued = other.glued = { gap: opts.gap };
            continue;
        }
        const b: HE = { id: `b${h.id}`, vertex: `v${h.from}`, twin: h.id, ...(h.curve ? { curve: h.curve } : {}), from: h.to, to: h.from };
        h.twin = b.id; boundary.push(b);
    }
    // A side with no partner must be on the mesh's open border; anywhere else the sheet would have a hole, and
    // the part beside it is drawn as triangles instead (a triangle beside one: the part across its corner).
    for (const b of boundary) {
        const h = byKeyId.get(b.twin!)!, ok = (v: number): boolean => openAt.has(originOf.get(v) ?? v);
        if (ok(h.from) && ok(h.to)) continue;
        const part = partOf.get(h.face!)!;
        if (!facets.has(part)) return { facet: [part, 'its outline would leave a hole beside it'] };
        const next = plans.find((f) => !facets.has(f.part) && loopsOf(f).some((l) => l.includes(h.from) || l.includes(h.to)));
        if (next) return { facet: [next.part, 'its outline would leave a hole beside it'] };
    }
    // Boundary loops: b ends at v; the boundary half-edge after it leaves v, found by turning round v through the faces.
    const byId = new Map<string, HE>();
    for (const h of [...hes, ...boundary]) byId.set(h.id, h);
    for (const b of boundary) {
        let e = byId.get(b.twin!)!;
        for (let guard = 0; guard < 1000; guard++) {
            const p = byId.get(e.prev!)!, t = byId.get(p.twin!)!;
            if (!t.face) { b.next = t.id; t.prev = b.id; break; }
            e = t;
        }
    }
    // A corner with no glued seam lies on its face's surface as the kernel evaluates the face (its rails), not
    // only as this file projects it: the kernel holds it there to its own tolerance.
    const glued = new Set<number>();
    for (const h of hes) if (h.glued) { glued.add(h.from); glued.add(h.to); }
    for (const f of plans) if (f.S) loopsOf(f).forEach((l, L) => {
        const uv = L === 0 ? f.uv! : f.holeUv![L - 1];
        l.forEach((v, j) => { if (!glued.has(v)) pos.set(v, f.S!(uv[j]).map((x) => x / k) as V3); });
    });
    // A side whose row the kernel reads backward (its start nearer the corner the side ends at: on a sliver whose
    // glued corners stand off its surface by about as much as its sides are long) folds the loop back on itself in
    // (u, v). Where that crosses the loop over itself, the face's backward sides are written straight.
    const toModel = (f: Plan, uv: V2): V3 => f.S!(uv).map((x) => x / k) as V3;
    plans.forEach((f, fi) => {
        if (!f.S || f.lastEnd) return;
        let o = 0;
        loopsOf(f).forEach((l, L) => {
            const sides = l.map((_, j) => byId.get(`h${fi}_${o + j}`)!);
            o += l.length;
            const back = sides.map((h) => {
                const c = h.curve as { uvCurve: { start: V2 } } | undefined, p = c && toModel(f, c.uvCurve.start);
                return !!p && !(dist(p, pos.get(h.from)!) <= dist(p, pos.get(h.to)!));
            });
            if (!back.some(Boolean)) return;
            // The loop as the kernel reads it: each side from its corner, then its row's samples, backward where it reads it so.
            const uv = L === 0 ? f.uv! : f.holeUv![L - 1], ring: V2[] = [];
            uv.forEach((a, j) => {
                const b = uv[(j + 1) % uv.length];
                ring.push(a);
                for (let q = 1; q < ROW_SAMPLES; q++) { const t = back[j] ? 1 - q / ROW_SAMPLES : q / ROW_SAMPLES; ring.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); }
            });
            if (!uvCrossings(ring).length && area(ring) * area(uv) > 0) return;
            sides.forEach((h, j) => { if (back[j]) { delete h.curve; const t = byId.get(h.twin!)!; if (!t.face) delete t.curve; } });
        });
    });
    const used = new Set<number>();
    for (const f of plans) for (const v of loopsOf(f).flat()) used.add(v);
    const vertices = [...used].map((v) => ({ id: `v${v}`, position: pos.get(v)!.map((x) => x * k), halfEdge: outOf.get(v) }));
    const doc = {
        format: 'commonplace-kernel-mesh', formatVersion: FORMAT_VERSION,
        mesh: {
            vertices,
            halfEdges: [...hes, ...boundary].map(({ from: _f, to: _t, ...h }) => h),
            faces: plans.map((f, fi) => ({ id: `f${fi}`, outerLoop: `h${fi}_0`, innerLoops: firstSide[fi].slice(1).map((o) => `h${fi}_${o}`), surface: f.surface })),
        },
    };
    return { doc, faces: plans.length, facets, boundary: boundary.length, cornerResidual, partOf, positions: pos };
}

/** Whether a side of one closed (u, v) polygon crosses a side of another. */
function loopsCross(p: V2[], q: V2[]): boolean {
    const o = (a: V2, b: V2, c: V2): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (let i = 0; i < p.length; i++) for (let j = 0; j < q.length; j++) {
        const a = p[i], b = p[(i + 1) % p.length], c = q[j], d = q[(j + 1) % q.length];
        if (o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0) return true;
    }
    return false;
}
