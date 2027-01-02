/**
 * ADR-135 D6 — the bodies {@link PanelContact} tests for a thick sheet:
 * each panel's plate and each bend's band, as triangles of a fixed count
 * (a contact step compares each triangle with itself at the last step).
 *
 * A plate is three rings of its flat region (`SheetPlate.ts`), at its
 * outside skin, the sheet's faces and its inside skin, each drawn in at a
 * crease by the hinge trims at that depth; its skins and walls are the
 * triangles. A band is its sector in {@link BAND_SEGMENTS} chords. A
 * body that is not there at a step (a bend still flat, a wall of no
 * height) is triangles of no area, which the contact test passes over.
 *
 * Which bodies are tested against which: every pair but the two plates
 * across a bend and a band and its own plates (the band is between them).
 * Plates across a hinge are tested: past `maxFold` their trimmed plates
 * meet, and short of it they only touch along the axis. Bodies that share
 * a vertex of the sheet are tested where they stand, not over a step
 * (as `PanelContact` does for panels that share a corner).
 *
 * @module
 */
import { earcut } from '../math/earcut';
import type { FoldSheet } from './FoldSheet';
import { FOLD_FLAT_ANGLE } from '../math/tolerances/folding';
import { denseSheet } from './DenseSheet';
import { creaseJoint, sheetPlate, type PlateBand, type PlatePanel, type SheetMaterial, type SheetPlateResult } from './SheetPlate';
import { hypot3 } from '../math/hypot';
import { shoelaceAreaUv as polygonArea } from '../math/PlanarPolygon';
import * as libm from '../math/fdlibm';

/**
 * Chords a band is drawn in for contact. A count, not a tolerance: a 90°
 * bend's chords then sag `r·(1 − cos(π/48))`, about 0.2% of its radius.
 * @internal
 */
export const BAND_SEGMENTS = 12;

/**
 * A thick sheet's contact bodies: panels `0 … n−1`, then one band per
 * bend crease.
 * @internal
 */
export interface PlateBodies {
    readonly count: number;
    /** The crease each band is the bend of, by band (body `n + i` is band `i`). */
    readonly bands: readonly number[];
    /** The panel each body is or is the face of; −1 for a band. */
    readonly panelOf: readonly number[];
    /** Body pairs to test, 2 per pair. */
    readonly pairs: Uint32Array;
    /** Whether each pair shares a vertex of the sheet. */
    readonly cornered: Uint8Array;
    /** Numbers per body: 9 per triangle. */
    readonly sizes: readonly number[];
    /**
     * How far each panel's plate reaches from its faces along its normal,
     * as last placed: 2 per panel, behind (≤ 0) and in front (≥ 0). A
     * side its hinge trims cut away all of reaches less than the plate's
     * thickness there.
     */
    readonly reach: Float64Array;
    /** Each body's triangles with the sheet at `positions`, into `out` (sized by {@link sizes}). */
    place(positions: Float64Array, out: Float64Array[]): void;
    /**
     * Whether bodies `a` and `b`, as last placed, are two plates lying in
     * one layer: parallel, their depths overlapping by more than `gap` and
     * their regions by more than `gap` times the sheet's size. Two layers
     * that coincide have no wall or skin strictly through the other's, so
     * the triangle test alone passes them.
     */
    stacked(a: number, b: number, gap: number): boolean;
}

type Vec3 = [number, number, number];

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => { const l = hypot3(a[0], a[1], a[2]); return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; };

/** Edge `e` of `ring` moved into the polygon by `by[e]`, its corners sliding along the edges either side. */
function drawIn(ring: Vec3[], normal: Vec3, by: readonly number[]): Vec3[] {
    const r = ring.map((p) => [...p] as Vec3);
    const n = r.length;
    for (let e = 0; e < n; e++) {
        if (!(by[e] > 0)) continue;
        const P = r[e], Q = r[(e + 1) % n];
        const dir = unit(sub(Q, P));
        const base = add(P, cross(normal, dir), by[e]);
        const prev = r[(e + n - 1) % n], next = r[(e + 2) % n];
        // A side that runs straight on past the edge's end (a flange's
        // base): its corner stays, the body a sliver larger there rather
        // than a corner far off along the line.
        r[e] = meet(base, dir, prev, unit(sub(P, prev))) ?? P;
        r[(e + 1) % n] = meet(base, dir, Q, unit(sub(next, Q))) ?? Q;
    }
    return r;
}

/**
 * {@link drawIn} on a convex outline, kept inside what is left of the
 * panel: where the edges drawn in pass each other (a small panel trimmed
 * deep, a thick plate), the drawn ring would turn inside out. Each corner
 * is then moved to the nearest point of the panel cut back by every
 * drawn-in edge (Sutherland–Hodgman clipping); and where nothing is left,
 * the ring closes to the last point left as the edges draw in, at the
 * part `scale` of the depth where that happens.
 */
function drawInClipped(ring: Vec3[], normal: Vec3, by: readonly number[]): { ring: Vec3[]; scale: number } {
    const drawn = drawIn(ring, normal, by);
    const n = ring.length;
    if (!by.some((b) => b > 0)) return { ring: drawn, scale: 1 };
    const inward = ring.map((P, e) => cross(normal, unit(sub(ring[(e + 1) % n], P))));
    // Convex only (each corner turns the same way); else as drawn.
    for (let e = 0; e < n; e++) if (dot(cross(sub(ring[(e + 1) % n], ring[e]), sub(ring[(e + 2) % n], ring[(e + 1) % n])), normal) < 0) return { ring: drawn, scale: 1 };
    const slack = (x: Vec3, e: number, f: number) => dot(sub(x, ring[e]), inward[e]) - f * Math.max(0, by[e]);
    const size = Math.max(...ring.map((p) => hypot3(...sub(p, ring[0]))));
    const eps = FOLD_FLAT_ANGLE * size;
    if (drawn.every((x) => ring.every((_, e) => slack(x, e, 1) >= -eps))) return { ring: drawn, scale: 1 };
    const cut = (f: number): Vec3[] => {
        let poly: Vec3[] = ring.map((p) => [...p] as Vec3);
        for (let e = 0; e < n && poly.length; e++) {
            const next: Vec3[] = [];
            for (let i = 0; i < poly.length; i++) {
                const A = poly[i], B = poly[(i + 1) % poly.length];
                const a = slack(A, e, f), b = slack(B, e, f);
                if (a >= 0) next.push(A);
                if ((a >= 0) !== (b >= 0)) next.push(add(A, sub(B, A), a / (a - b)));
            }
            poly = next;
        }
        return poly;
    };
    let left = cut(1), scale = 1;
    if (left.length < 3) {
        // Nothing left at this depth: the deepest part of it where something is.
        let lo = 0, hi = 1;
        for (let i = 0; i < CLIP_BISECTIONS; i++) { const mid = (lo + hi) / 2; if (cut(mid).length >= 3) lo = mid; else hi = mid; }
        scale = lo;
        left = cut(lo);
    }
    const toward = scale < 1 ? drawIn(ring, normal, by.map((b) => b * scale)) : drawn;
    return { ring: toward.map((x) => nearestOn(left, x)), scale };
}

/** Bisections for the depth a clipped ring closes at: a part of the plate's depth to 2⁻³⁰. A count, not a tolerance. */
const CLIP_BISECTIONS = 30;

/** The nearest point to `x` of the convex polygon `poly` (its boundary, or `x` when inside: `x` is outside here). */
function nearestOn(poly: Vec3[], x: Vec3): Vec3 {
    let best = poly[0], d = Infinity;
    for (let i = 0; i < poly.length; i++) {
        const A = poly[i], B = poly[(i + 1) % poly.length];
        const AB = sub(B, A), l = dot(AB, AB);
        const t = l > 0 ? Math.min(1, Math.max(0, dot(sub(x, A), AB) / l)) : 0;
        const P = add(A, AB, t);
        const dd = hypot3(...sub(P, x));
        if (dd < d) { d = dd; best = P; }
    }
    return best;
}

/** Where the line through `a` along `u` meets the line through `b` along `v` (both unit); `null` when they are parallel. */
function meet(a: Vec3, u: Vec3, b: Vec3, v: Vec3): Vec3 | null {
    const n = cross(u, v);
    const nn = dot(n, n);
    if (!(nn > FOLD_FLAT_ANGLE * FOLD_FLAT_ANGLE)) return null;
    return add(a, u, dot(cross(sub(b, a), v), n) / nn);
}

/**
 * The contact bodies of `sheet` with `material`, or the plate's refusal.
 * @internal
 */
export function plateBodies(given: FoldSheet, material: SheetMaterial): PlateBodies | Extract<SheetPlateResult, { ok: false }> {
    // Curved sides as their samples (`DenseSheet.ts`); without three
    // vertices off one line a curved panel has no plate here.
    const dense = denseSheet(given);
    if (!dense) return sheetPlate(given, given.positions, material) as Extract<SheetPlateResult, { ok: false }>;
    const sheet = dense.sheet;
    const rest = sheetPlate(sheet, sheet.positions, material);
    if (!rest.ok) return rest;
    const n = sheet.panelIds.length;
    const bends = sheet.creases.map((_, k) => k).filter((k) => creaseJoint(sheet, material, k).joint === 'bend');
    const bandOf = new Map(bends.map((k, i) => [k, n + i]));
    // Each panel's face, for the pairs that meet only at a vertex (below): body `n + bands + p`.
    const faceBase = n + bends.length;

    // Each panel's skin triangles, from its outline at rest (a fold keeps its shape).
    const skin = sheet.panelVertices.map((loop, p) => {
        const nrm = rest.panels[p].normal;
        const ax = Math.abs(nrm[0]), ay = Math.abs(nrm[1]), az = Math.abs(nrm[2]);
        const drop = az >= ax && az >= ay ? 2 : ax >= ay ? 0 : 1;
        const [u, v] = drop === 2 ? [0, 1] : drop === 0 ? [1, 2] : [2, 0];
        const all = [...loop];
        const starts: number[] = [];
        for (const h of sheet.panelHoles[p]) { starts.push(all.length); all.push(...h); }
        const flat: number[] = [];
        for (const i of all) flat.push(sheet.positions[i * 3 + u], sheet.positions[i * 3 + v]);
        // Ring positions: the outline's corners, then each hole's.
        return Uint32Array.from(earcut(flat, starts.length ? starts : undefined));
    });
    const creaseAt = new Map<string, number>();
    sheet.creases.forEach((c, k) => { creaseAt.set(`${c.start}:${c.end}`, k); creaseAt.set(`${c.end}:${c.start}`, k); });
    const edgeCrease = sheet.panelVertices.map((loop) => loop.map((a, e) => creaseAt.get(`${a}:${loop[(e + 1) % loop.length]}`) ?? -1));
    const ringEdges = (p: number) => sheet.panelVertices[p].length + sheet.panelHoles[p].reduce((s, h) => s + h.length, 0);

    // Which pairs: not across a bend, not a band and its own plates.
    const vertsOf: Set<number>[] = [
        ...sheet.panelVertices.map((loop, p) => new Set([...loop, ...sheet.panelHoles[p].flat()])),
        ...bends.map((k) => new Set([sheet.creases[k].start, sheet.creases[k].end])),
    ];
    const skip = new Set<string>();
    for (const k of bends) {
        const { out, in: inn } = sheet.creases[k];
        const b = bandOf.get(k)!;
        for (const [x, y] of [[out, inn], [out, b], [inn, b]]) skip.add(`${Math.min(x, y)},${Math.max(x, y)}`);
    }
    // Two plates that meet only at a vertex are tested as their faces: their
    // corners there overlap as soon as the vertex folds (nothing trims them),
    // and a thick sheet is relieved round its vertices, so only the faces
    // passing through each other is paper through paper there.
    const joined = new Set(sheet.creases.map((c) => `${Math.min(c.out, c.in)},${Math.max(c.out, c.in)}`));
    const pairs: number[] = [];
    const cornered: number[] = [];
    // The body that is panel p's faces, for each panel that has one.
    const faces: number[] = [];
    const faceOf = new Map<number, number>();
    const face = (p: number) => {
        let f = faceOf.get(p);
        if (f === undefined) { f = faceBase + faces.length; faceOf.set(p, f); faces.push(p); }
        return f;
    };
    for (let a = 0; a < faceBase; a++) for (let b = a + 1; b < faceBase; b++) {
        if (skip.has(`${a},${b}`)) continue;
        const touch = [...vertsOf[b]].some((v) => vertsOf[a].has(v));
        if (touch && b < n && !joined.has(`${a},${b}`)) pairs.push(face(a), face(b));
        else pairs.push(a, b);
        cornered.push(touch ? 1 : 0);
    }
    const count = faceBase + faces.length;
    const sizes = [
        ...sheet.panelIds.map((_, p) => 9 * (2 * skin[p].length / 3 + 4 * ringEdges(p))),
        ...bends.map(() => 9 * 8 * BAND_SEGMENTS),
        ...faces.map((p) => 3 * skin[p].length),
    ];
    // Until placed, each plate whole.
    const reach = new Float64Array(2 * n);
    rest.panels.forEach((pp, p) => { reach[2 * p] = pp.lo; reach[2 * p + 1] = pp.hi; });

    let slabs: (Slab | null)[] = sheet.panelIds.map(() => null);
    const place = (given: Float64Array, out: Float64Array[]) => {
        const positions = dense.expand(given);
        const plate = sheetPlate(sheet, positions, material);
        if (!plate.ok) { for (const o of out) o.fill(0); slabs = slabs.map(() => null); return; }
        plate.panels.forEach((pp, p) => {
            const [lo, hi] = writePanel(pp, edgeCrease[p], skin[p], sheet.panelHoles[p].length, out[p]);
            reach[2 * p] = lo;
            reach[2 * p + 1] = hi;
        });
        faces.forEach((p, i) => {
            const ring = [...sheet.panelVertices[p], ...sheet.panelHoles[p].flat()];
            skin[p].forEach((k, j) => out[faceBase + i].set(positions.subarray(ring[k] * 3, ring[k] * 3 + 3), j * 3));
        });
        slabs = plate.panels.map((pp, p) => slabOf(pp, skin[p]));
        const bands = new Map(plate.bands.map((b) => [b.crease, b]));
        for (const k of bends) {
            const o = out[bandOf.get(k)!];
            const band = bands.get(k);
            if (band) writeBand(band, o);
            else atCrease(positions, sheet.creases[k], o);
        }
    };
    const stacked = (a: number, b: number, gap: number) => {
        const A = slabs[a], B = slabs[b];
        return !!A && !!B && slabsOverlap(A, B, gap, sheet.scale);
    };
    const panelOf = [...sheet.panelIds.map((_, p) => p), ...bends.map(() => -1), ...faces];
    return { count, bands: bends, panelOf, pairs: Uint32Array.from(pairs), cornered: Uint8Array.from(cornered), sizes, reach, place, stacked };
}

/**
 * A plate's outline at the panel's loop vertices, one corner each (the
 * bodies' triangles index them): where the plate steps in to a bend's
 * edge past a crease's end, the step is left out, and the body is a
 * sliver larger there, along the band.
 */
function loopCorners(pp: PlatePanel): Vec3[] {
    const at = (i: number): Vec3 => [pp.outline[3 * i], pp.outline[3 * i + 1], pp.outline[3 * i + 2]];
    if (pp.corners) return pp.corners.map(at);
    return Array.from({ length: pp.outline.length / 3 }, (_, i) => at(i));
}

/** A plate as a slab: its normal, depths along it, and its region's triangles in its plane. */
interface Slab {
    normal: Vec3;
    lo: number;
    hi: number;
    u: Vec3;
    w: Vec3;
    /** The plane's offset along `normal`: a point of it is `x·u + y·w + ref·normal`. */
    ref: number;
    /** 2D triangles, 6 numbers each, counter-clockwise. */
    tris: Float64Array;
}

function slabOf(pp: PlatePanel, skin: Uint32Array): Slab {
    const n = pp.normal;
    const a: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = unit(add(a, n, -dot(a, n)));
    const w = cross(n, u);
    const pts: Vec3[] = loopCorners(pp);
    for (const ring of pp.holes) for (let i = 0; i < ring.length; i += 3) pts.push([ring[i], ring[i + 1], ring[i + 2]]);
    const ref = dot(pts[0], n);
    const tris = new Float64Array((skin.length / 3) * 6);
    for (let i = 0; i < skin.length; i += 3) {
        const c = [skin[i], skin[i + 1], skin[i + 2]].map((k) => [dot(pts[k], u), dot(pts[k], w)]);
        const turn = (c[1][0] - c[0][0]) * (c[2][1] - c[0][1]) - (c[1][1] - c[0][1]) * (c[2][0] - c[0][0]);
        const order = turn >= 0 ? [0, 1, 2] : [0, 2, 1];
        order.forEach((k, m) => { tris[(i / 3) * 6 + m * 2] = c[k][0]; tris[(i / 3) * 6 + m * 2 + 1] = c[k][1]; });
    }
    return { normal: n, lo: ref + pp.lo, hi: ref + pp.hi, u, w, ref, tris };
}

function slabsOverlap(A: Slab, B: Slab, gap: number, size: number): boolean {
    const along = dot(A.normal, B.normal);
    if (Math.abs(along) < 1 - FLAT_COS) return false;
    // B's depths along A's normal.
    const [lo, hi] = along > 0 ? [B.lo, B.hi] : [-B.hi, -B.lo];
    if (Math.min(A.hi, hi) - Math.max(A.lo, lo) <= gap) return false;
    // B's triangles in A's plane frame (with B's plane's offset: the
    // normals may differ by up to the flat angle).
    const toA = (x: number, y: number): [number, number] => {
        const p = add(add(add([0, 0, 0], B.normal, B.ref), B.u, x), B.w, y);
        return [dot(p, A.u), dot(p, A.w)];
    };
    let area = 0;
    for (let j = 0; j < B.tris.length; j += 6) {
        let tb = [toA(B.tris[j], B.tris[j + 1]), toA(B.tris[j + 2], B.tris[j + 3]), toA(B.tris[j + 4], B.tris[j + 5])];
        if (polygonArea(tb) < 0) tb = tb.reverse();
        for (let i = 0; i < A.tris.length; i += 6) {
            const ta: [number, number][] = [[A.tris[i], A.tris[i + 1]], [A.tris[i + 2], A.tris[i + 3]], [A.tris[i + 4], A.tris[i + 5]]];
            area += polygonArea(clipConvex(tb, ta));
            if (area > gap * size) return true;
        }
    }
    return false;
}

/** Normals within the solver's flat angle of parallel put two plates in one layer. */
const FLAT_COS = 1 - libm.cos(FOLD_FLAT_ANGLE);

/** Sutherland–Hodgman: `subject` clipped to the convex, counter-clockwise `clip`. */
function clipConvex(subject: readonly [number, number][], clip: readonly [number, number][]): [number, number][] {
    let out = [...subject];
    for (let k = 0; k < clip.length && out.length; k++) {
        const a = clip[k], b = clip[(k + 1) % clip.length];
        const side = (p: readonly [number, number]) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
        const input = out;
        out = [];
        for (let i = 0; i < input.length; i++) {
            const p = input[i], q = input[(i + 1) % input.length];
            const sp = side(p), sq = side(q);
            if (sp >= 0) out.push(p);
            if ((sp >= 0) !== (sq >= 0)) {
                const t = sp / (sp - sq);
                out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
            }
        }
    }
    return out;
}

/** A plate's triangles into `out`: skins at its two depths, walls between its three rings. */
function writePanel(pp: PlatePanel, edgeCrease: readonly number[], skin: Uint32Array, holeCount: number, out: Float64Array): [number, number] {
    const outline = loopCorners(pp);
    const holes: Vec3[][] = pp.holes.map((h) => {
        const r: Vec3[] = [];
        for (let i = 0; i < h.length; i += 3) r.push([h[i], h[i + 1], h[i + 2]]);
        return r;
    });
    const nrm = pp.normal;
    // At depth `level` along the normal, a trim at crease k draws its edge in by
    // level·(m·n)/(−m·into), where it is positive (the inside side).
    const reach: [number, number] = [pp.lo, pp.hi];
    const ringAt = (level: number, side: 0 | 1): Vec3[] => {
        const by = edgeCrease.map((k, e) => {
            let most = 0;
            for (const tr of pp.trims) {
                if (tr.crease !== k) continue;
                const P = outline[e], Q = outline[(e + 1) % outline.length];
                const into = cross(nrm, unit(sub(Q, P)));
                const across = -dot(tr.normal, into);
                if (across <= 0) continue;
                most = Math.max(most, (level * dot(tr.normal, nrm)) / across);
            }
            return most;
        });
        const drawn = drawInClipped(outline, nrm, by);
        if (level !== 0) reach[side] = level * drawn.scale;
        return [...drawn.ring.map((p) => add(p, nrm, level * drawn.scale)), ...holes.flat().map((p) => add(p, nrm, level))];
    };
    const rings = [ringAt(pp.lo, 0), ringAt(0, 0), ringAt(pp.hi, 1)];
    let o = 0;
    const put = (a: Vec3, b: Vec3, c: Vec3) => {
        out.set(a, o); out.set(b, o + 3); out.set(c, o + 6);
        o += 9;
    };
    for (let i = 0; i < skin.length; i += 3) {
        put(rings[0][skin[i]], rings[0][skin[i + 2]], rings[0][skin[i + 1]]);
        put(rings[2][skin[i]], rings[2][skin[i + 1]], rings[2][skin[i + 2]]);
    }
    // Walls round the outline and each hole, between the levels.
    const loops: [number, number][] = [[0, outline.length]];
    let start = outline.length;
    for (let h = 0; h < holeCount; h++) { loops.push([start, holes[h].length]); start += holes[h].length; }
    for (const [from, len] of loops) {
        for (let e = 0; e < len; e++) {
            const i = from + e, j = from + ((e + 1) % len);
            for (let l = 0; l < 2; l++) {
                const lower = rings[l], upper = rings[l + 1];
                put(lower[i], lower[j], upper[j]);
                put(lower[i], upper[j], upper[i]);
            }
        }
    }
    return reach;
}

/**
 * A band with no sector (its crease flat) as triangles lying on its
 * crease, where it will open from: collapsed anywhere else (the origin),
 * the first step of a fold would sweep it in through what lies between.
 */
function atCrease(positions: Float64Array, crease: { start: number; end: number }, out: Float64Array): void {
    const a = crease.start * 3, b = crease.end * 3;
    for (let i = 0; i < out.length; i += 9) {
        for (let j = 0; j < 9; j += 3) {
            const from = j === 3 ? b : a;
            out[i + j] = positions[from];
            out[i + j + 1] = positions[from + 1];
            out[i + j + 2] = positions[from + 2];
        }
    }
}

/** A band's chords into `out`: its inner and outer faces and its two ends. */
function writeBand(b: PlateBand, out: Float64Array): void {
    const at = (s: number, rho: number, phi: number): Vec3 =>
        add(add(add(b.axisPoint, b.axis, s), b.inside, -libm.cos(phi) * rho), b.across, libm.sin(phi) * rho);
    let o = 0;
    const put = (p: Vec3, q: Vec3, r: Vec3) => {
        out.set(p, o); out.set(q, o + 3); out.set(r, o + 6);
        o += 9;
    };
    const quad = (a: Vec3, bb: Vec3, c: Vec3, d: Vec3) => { put(a, bb, c); put(a, c, d); };
    for (let i = 0; i < BAND_SEGMENTS; i++) {
        const f0 = (b.angle * i) / BAND_SEGMENTS, f1 = (b.angle * (i + 1)) / BAND_SEGMENTS;
        for (const rho of [b.inner, b.outer]) quad(at(0, rho, f0), at(0, rho, f1), at(b.length, rho, f1), at(b.length, rho, f0));
        for (const s of [0, b.length]) quad(at(s, b.inner, f0), at(s, b.outer, f0), at(s, b.outer, f1), at(s, b.inner, f1));
    }
}
