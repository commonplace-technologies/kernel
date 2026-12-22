/**
 * The geometry {@link FlexFoldSolver} reads: panel normals at a crease and
 * their gradients, a strain sample's principal stretch and its gradient,
 * and the sparse patterns its residuals fill. Pure arithmetic on typed
 * arrays.
 *
 * @module
 */
import type { FoldSheet } from './FoldSheet';
import { hypot2, hypot3 } from '../math/hypot';
import { SparseNormalSolver } from '../solve/SparseNormalSolver';
import * as libm from '../math/fdlibm';

/**
 * One residual's entries: the vertices it reads (repeats allowed) and, per free entry, its slot, axis and variable.
 * @internal
 */
export interface Pattern {
    /** Start of each residual's free entries. */
    readonly start: Int32Array;
    /** Each free entry: the slot (index into the residual's vertex list), axis, and variable. */
    readonly slot: Int32Array;
    readonly axis: Int32Array;
    readonly variable: Int32Array;
}


/**
 * A strain sample's principal stretch, the largest (`which` 0) or the
 * smallest (1): a singular value of the map `F` from the panel's rest
 * shape to where it stands, as the flat pattern's strain map reads a
 * triangle (`Arap.ts`: `σ₁ − 1` stretch, `1 − σ₂` compression). Its
 * gradient into `g` (slots: corner, its two neighbors):
 * `dσ = f · (a₀ du + a₁ dw) / σ`, with `u`, `w` the corner's two
 * edges, `v` the principal direction at rest, `a = B v`, `f = F v`.
 * The sample: the corner, its two neighbors (vertex indices into `x`,
 * 3 numbers each), and `B[b..b+3]`, the inverse of its rest triangle's
 * 2 × 2 edge matrix, row-major.
 * @internal
 * @internal
 */
export function principalStretch(x: Float64Array, corner: number, next: number, prev: number, B: Float64Array, b: number, which: number, g: Float64Array): number {
    const o = corner * 3, p = next * 3, q = prev * 3;
    const ux = x[p] - x[o], uy = x[p + 1] - x[o + 1], uz = x[p + 2] - x[o + 2];
    const wx = x[q] - x[o], wy = x[q + 1] - x[o + 1], wz = x[q + 2] - x[o + 2];
    const uu = ux * ux + uy * uy + uz * uz, uw = ux * wx + uy * wy + uz * wz, ww = wx * wx + wy * wy + wz * wz;
    const b00 = B[b], b01 = B[b + 1], b10 = B[b + 2], b11 = B[b + 3];
    // C = Bᵀ G B, G = [[uu, uw], [uw, ww]].
    const g00 = uu * b00 + uw * b10, g01 = uu * b01 + uw * b11;
    const g10 = uw * b00 + ww * b10, g11 = uw * b01 + ww * b11;
    const c00 = b00 * g00 + b10 * g10, c01 = b00 * g01 + b10 * g11, c11 = b01 * g01 + b11 * g11;
    const m = (c00 + c11) / 2, d = hypot2((c00 - c11) / 2, c01);
    const lambda = which === 0 ? m + d : m - d;
    // Its unit eigenvector: the larger of the two forms, (1, 0) when C is round.
    let v0 = lambda - c11, v1 = c01;
    const e0 = c01, e1 = lambda - c00;
    if (hypot2(e0, e1) > hypot2(v0, v1)) { v0 = e0; v1 = e1; }
    const vl = hypot2(v0, v1);
    if (vl > 0) { v0 /= vl; v1 /= vl; } else { v0 = 1; v1 = 0; }
    const a0 = b00 * v0 + b01 * v1, a1 = b10 * v0 + b11 * v1;
    const fx = a0 * ux + a1 * wx, fy = a0 * uy + a1 * wy, fz = a0 * uz + a1 * wz;
    const sigma = Math.sqrt(Math.max(lambda, 0));
    const k = sigma > 0 ? 1 / sigma : 0;
    g[3] = a0 * fx * k; g[4] = a0 * fy * k; g[5] = a0 * fz * k;
    g[6] = a1 * fx * k; g[7] = a1 * fy * k; g[8] = a1 * fz * k;
    g[0] = -(g[3] + g[6]); g[1] = -(g[4] + g[7]); g[2] = -(g[5] + g[8]);
    return sigma;
}

/**
 * `(b − a) × (c − a)` for vertices `a`, `b`, `c` of `x`.
 * @internal
 */
function normalAt(x: Float64Array, a: number, b: number, c: number): [number, number, number] {
    const ux = x[b * 3] - x[a * 3], uy = x[b * 3 + 1] - x[a * 3 + 1], uz = x[b * 3 + 2] - x[a * 3 + 2];
    const wx = x[c * 3] - x[a * 3], wy = x[c * 3 + 1] - x[a * 3 + 1], wz = x[c * 3 + 2] - x[a * 3 + 2];
    return [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
}

/**
 * A panel's normal at the middle of one of its sides, from the side's
 * four corners at `cv[o..o+3]` (`a`, `b` the side as the panel winds it,
 * `c`, `d` the panel's other corners, or its third anchor twice):
 * `(b − a) × (c − a) + (b − a) × (d − a)`, the normal of the bilinear
 * patch on a four-sided panel there, and twice a flat panel's normal.
 * @internal
 */
export function sideNormal(x: Float64Array, cv: Int32Array, o: number): [number, number, number] {
    const n = normalAt(x, cv[o], cv[o + 1], cv[o + 2]);
    const m = normalAt(x, cv[o], cv[o + 1], cv[o + 3]);
    return [n[0] + m[0], n[1] + m[1], n[2] + m[2]];
}

/**
 * Add the gradient of `n · u` (u held), `n = (b − a) × (c − a)`, into
 * `g` at slots `at[0]` (a), `at[1]` (b), `at[2]` (c):
 * `∂/∂b = (c − a) × u`, `∂/∂c = u × (b − a)`, `∂/∂a = (b − c) × u`.
 * @internal
 */
export function normalGradient(x: Float64Array, a: number, b: number, c: number, u: number[], g: Float64Array, at: readonly [number, number, number]): void {
    const ux = x[b * 3] - x[a * 3], uy = x[b * 3 + 1] - x[a * 3 + 1], uz = x[b * 3 + 2] - x[a * 3 + 2];
    const wx = x[c * 3] - x[a * 3], wy = x[c * 3 + 1] - x[a * 3 + 1], wz = x[c * 3 + 2] - x[a * 3 + 2];
    const gb = [wy * u[2] - wz * u[1], wz * u[0] - wx * u[2], wx * u[1] - wy * u[0]];
    const gc = [u[1] * uz - u[2] * uy, u[2] * ux - u[0] * uz, u[0] * uy - u[1] * ux];
    for (let d = 0; d < 3; d++) {
        g[at[0] * 3 + d] += -(gb[d] + gc[d]);
        g[at[1] * 3 + d] += gb[d];
        g[at[2] * 3 + d] += gc[d];
    }
}

/**
 * The vertices of panel `p`: its outline's, then its holes'.
 * @internal
 */
export function loopVertices(sheet: FoldSheet, p: number): readonly number[] {
    const holes = sheet.panelHoles?.[p];
    return holes && holes.length ? [...sheet.panelVertices[p], ...holes.flat()] : sheet.panelVertices[p];
}

/**
 * Three corners of panel `p` its normal is read from: the outline's first
 * and the consecutive pair making the fan triangle of largest area turned
 * as the panel faces.
 * @internal
 */
export function anchorsOf(sheet: FoldSheet, p: number): readonly [number, number, number] {
    const loop = sheet.panelVertices[p];
    const nx = sheet.panelNormals[p * 3], ny = sheet.panelNormals[p * 3 + 1], nz = sheet.panelNormals[p * 3 + 2];
    let best: [number, number, number] = [loop[0], loop[1], loop[2]];
    let bestArea = -Infinity;
    for (let i = 1; i + 1 < loop.length; i++) {
        const n = normalAt(sheet.positions, loop[0], loop[i], loop[i + 1]);
        const area = n[0] * nx + n[1] * ny + n[2] * nz;
        if (area > bestArea) { bestArea = area; best = [loop[0], loop[i], loop[i + 1]]; }
    }
    return best;
}

/**
 * {@link normalAt}, by its other name: the cross product of a panel's anchors' edges.
 * @internal
 */
export function cross3(x: Float64Array, a: number, b: number, c: number): [number, number, number] {
    return normalAt(x, a, b, c);
}

/**
 * The distance between vertices `a` and `b` of `x`.
 * @internal
 */
export function dist(x: Float64Array, a: number, b: number): number {
    return hypot3(x[b * 3] - x[a * 3], x[b * 3 + 1] - x[a * 3 + 1], x[b * 3 + 2] - x[a * 3 + 2]);
}

/**
 * `a` brought into (−π, π].
 * @internal
 */
export function wrap(a: number): number {
    return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}

/**
 * Each residual's free entries, from the vertices it reads.
 * @internal
 */
export function patternOf(residuals: readonly (readonly number[])[], varOf: Int32Array): Pattern {
    const start = new Int32Array(residuals.length + 1);
    const slot: number[] = [], axis: number[] = [], variable: number[] = [];
    residuals.forEach((verts, k) => {
        verts.forEach((v, s) => {
            const j = varOf[v];
            if (j < 0) return;
            for (let d = 0; d < 3; d++) { slot.push(s); axis.push(d); variable.push(j + d); }
        });
        start[k + 1] = slot.length;
    });
    return { start, slot: Int32Array.from(slot), axis: Int32Array.from(axis), variable: Int32Array.from(variable) };
}

/**
 * Each entry's residual index.
 * @internal
 */
export function rowsOf(p: Pattern, count: number): Int32Array {
    const out = new Int32Array(p.slot.length);
    for (let k = 0; k < count; k++) out.fill(k, p.start[k], p.start[k + 1]);
    return out;
}

/**
 * How far a sheet that flexes may stretch (`tension`) and squeeze
 * (`compression`), each a fraction from 0 to below 1, along its grain and
 * across it: a material's stretch limits (`MaterialSpec.stretch`). One
 * number is the same limit every way.
 * @internal
 */
export interface FlexStrainLimits {
    readonly along: { readonly tension: number; readonly compression: number };
    readonly across: { readonly tension: number; readonly compression: number };
}

/**
 * `limits` as four numbers: tension along, across; compression along,
 * across. A string says what is wrong with it.
 * @internal
 */
export function readFlexLimits(limits: number | FlexStrainLimits): { ta: number; tc: number; ca: number; cc: number } | string {
    const ok = (x: number) => Number.isFinite(x) && x >= 0 && x < 1;
    if (typeof limits === 'number') {
        if (!(ok(limits) && limits > 0)) return 'allowedStrain must be above 0 and below 1.';
        return { ta: limits, tc: limits, ca: limits, cc: limits };
    }
    const { along, across } = limits;
    const all = [along.tension, across.tension, along.compression, across.compression];
    if (!all.every(ok)) return 'Each strain limit must be from 0 to below 1.';
    if (!all.some((x) => x > 0)) return 'A sheet that flexes needs some limit above 0.';
    return { ta: along.tension, tc: across.tension, ca: along.compression, cc: across.compression };
}

/** Coarse directions searched for the worst one (half a turn), then refined. */
const DIRECTION_SAMPLES = 36;
const DIRECTION_REFINE = 24;

/**
 * A strain sample's worst miss against limits that differ along and
 * across the grain: over every direction `β` from the grain (rest frame,
 * `psi` the grain's angle from the sample's first edge), the stretch
 * `|F u| − 1` past `t(β) = tAlong cos²β + tAcross sin²β` (or, with
 * `compression`, the squeeze `1 − |F u|` past the same blend of the
 * compression limits), as `Material.strainLimitAt` blends them. Positive
 * past the limit. Its gradient into `g` (slots: corner, its two
 * neighbors), by the envelope theorem at the worst direction.
 * @internal
 */
export function directionalMiss(
    x: Float64Array, corner: number, next: number, prev: number, B: Float64Array, b: number,
    psi: number, along: number, across: number, compression: boolean, g: Float64Array,
): number {
    const o = corner * 3, p = next * 3, q = prev * 3;
    const ux = x[p] - x[o], uy = x[p + 1] - x[o + 1], uz = x[p + 2] - x[o + 2];
    const wx = x[q] - x[o], wy = x[q + 1] - x[o + 1], wz = x[q + 2] - x[o + 2];
    const uu = ux * ux + uy * uy + uz * uz, uw = ux * wx + uy * wy + uz * wz, ww = wx * wx + wy * wy + wz * wz;
    const b00 = B[b], b01 = B[b + 1], b10 = B[b + 2], b11 = B[b + 3];
    const miss = (beta: number): number => {
        const c = libm.cos(psi + beta), s = libm.sin(psi + beta);
        const a0 = b00 * c + b01 * s, a1 = b10 * c + b11 * s;
        const len = Math.sqrt(Math.max(a0 * a0 * uu + 2 * a0 * a1 * uw + a1 * a1 * ww, 0));
        const cb = libm.cos(beta), limit = along * cb * cb + across * (1 - cb * cb);
        return compression ? 1 - len - limit : len - 1 - limit;
    };
    let best = 0, bestMiss = -Infinity;
    const h = Math.PI / DIRECTION_SAMPLES;
    for (let k = 0; k < DIRECTION_SAMPLES; k++) {
        const m = miss(k * h);
        if (m > bestMiss) { bestMiss = m; best = k * h; }
    }
    // Golden-section search round the best coarse direction.
    let lo = best - h, hi = best + h;
    const r = (Math.sqrt(5) - 1) / 2;
    let x1 = hi - r * (hi - lo), x2 = lo + r * (hi - lo), f1 = miss(x1), f2 = miss(x2);
    for (let k = 0; k < DIRECTION_REFINE; k++) {
        if (f1 > f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - r * (hi - lo); f1 = miss(x1); }
        else { lo = x1; x1 = x2; f1 = f2; x2 = lo + r * (hi - lo); f2 = miss(x2); }
    }
    const beta = f1 > bestMiss || f2 > bestMiss ? (f1 > f2 ? x1 : x2) : best;
    const c = libm.cos(psi + beta), s = libm.sin(psi + beta);
    const a0 = b00 * c + b01 * s, a1 = b10 * c + b11 * s;
    const fx = a0 * ux + a1 * wx, fy = a0 * uy + a1 * wy, fz = a0 * uz + a1 * wz;
    const len = hypot3(fx, fy, fz);
    const k = (len > 0 ? 1 / len : 0) * (compression ? -1 : 1);
    g[3] = a0 * fx * k; g[4] = a0 * fy * k; g[5] = a0 * fz * k;
    g[6] = a1 * fx * k; g[7] = a1 * fy * k; g[8] = a1 * fz * k;
    g[0] = -(g[3] + g[6]); g[1] = -(g[4] + g[7]); g[2] = -(g[5] + g[8]);
    return miss(beta);
}

/**
 * The grain's angle in each panel's rest frame, from the direction
 * `grain` (model space) read in the ground panel's plane: each panel laid
 * out flat counter-clockwise about its front (`layout`, vertex → 2D), the
 * angle carried across each crease by the crease's direction in both
 * panels. NaN for a panel not reached; null when `grain` lies across the
 * ground panel.
 * @internal
 */
export function panelGrainAngles(sheet: FoldSheet, ground: number, grain: readonly number[], layout: readonly ReadonlyMap<number, readonly [number, number]>[]): Float64Array | null {
    const np = sheet.panelVertices.length;
    const out = new Float64Array(np).fill(NaN);
    const loop = sheet.panelVertices[ground];
    const pos = sheet.positions;
    const ex = [pos[loop[1] * 3] - pos[loop[0] * 3], pos[loop[1] * 3 + 1] - pos[loop[0] * 3 + 1], pos[loop[1] * 3 + 2] - pos[loop[0] * 3 + 2]];
    const el = hypot3(ex[0], ex[1], ex[2]);
    const n = [sheet.panelNormals[ground * 3], sheet.panelNormals[ground * 3 + 1], sheet.panelNormals[ground * 3 + 2]];
    const nl = hypot3(n[0], n[1], n[2]);
    const xh = ex.map((v) => v / el), nh = n.map((v) => v / nl);
    const yh = [nh[1] * xh[2] - nh[2] * xh[1], nh[2] * xh[0] - nh[0] * xh[2], nh[0] * xh[1] - nh[1] * xh[0]];
    const gx = grain[0] * xh[0] + grain[1] * xh[1] + grain[2] * xh[2];
    const gy = grain[0] * yh[0] + grain[1] * yh[1] + grain[2] * yh[2];
    const gl = hypot3(grain[0], grain[1], grain[2]);
    if (!(gl > 0) || hypot2(gx, gy) < 0.1 * gl) return null;
    const edgeAngle = (p: number, a: number, b: number) => {
        const A = layout[p].get(a)!, Bv = layout[p].get(b)!;
        return libm.atan2(Bv[1] - A[1], Bv[0] - A[0]);
    };
    // The ground's layout has loop[0] → loop[1] along +x.
    out[ground] = libm.atan2(gy, gx) + edgeAngle(ground, loop[0], loop[1]);
    const queue = [ground];
    while (queue.length) {
        const p = queue.shift()!;
        for (const c of sheet.creases) {
            const q = c.out === p ? c.in : c.in === p ? c.out : -1;
            if (q < 0 || !Number.isNaN(out[q])) continue;
            out[q] = out[p] - edgeAngle(p, c.start, c.end) + edgeAngle(q, c.start, c.end);
            queue.push(q);
        }
    }
    return out;
}

/**
 * How much of its limits a strain sample uses, the worst direction's
 * stretch or squeeze over its limit there (`1` at the limit), as
 * {@link directionalMiss} blends the limits; sampled every 2.5°. A limit
 * of 0 makes any strain past `zero` infinitely over.
 * @internal
 */
export function directionalUse(
    x: Float64Array, corner: number, next: number, prev: number, B: Float64Array, b: number,
    psi: number, limits: { ta: number; tc: number; ca: number; cc: number }, zero: number,
): number {
    const o = corner * 3, p = next * 3, q = prev * 3;
    const ux = x[p] - x[o], uy = x[p + 1] - x[o + 1], uz = x[p + 2] - x[o + 2];
    const wx = x[q] - x[o], wy = x[q + 1] - x[o + 1], wz = x[q + 2] - x[o + 2];
    const uu = ux * ux + uy * uy + uz * uz, uw = ux * wx + uy * wy + uz * wz, ww = wx * wx + wy * wy + wz * wz;
    let worst = 0;
    for (let k = 0; k < 72; k++) {
        const beta = (k * Math.PI) / 72;
        const c = libm.cos(psi + beta), s = libm.sin(psi + beta);
        const a0 = B[b] * c + B[b + 1] * s, a1 = B[b + 2] * c + B[b + 3] * s;
        const e = Math.sqrt(Math.max(a0 * a0 * uu + 2 * a0 * a1 * uw + a1 * a1 * ww, 0)) - 1;
        const cb = libm.cos(beta), c2 = cb * cb;
        const limit = e > 0 ? limits.ta * c2 + limits.tc * (1 - c2) : limits.ca * c2 + limits.cc * (1 - c2);
        const m = Math.abs(e);
        if (m <= zero) continue;
        worst = Math.max(worst, limit > 0 ? m / limit : Infinity);
    }
    return worst;
}

/**
 * Each panel of `sheet` laid flat at rest, counter-clockwise about its
 * front (vertex → 2D): a triangle that flexes from its sides' rest
 * lengths (`restOf`), any other panel as it stands, in its own plane.
 * @internal
 */
export function restLayouts(sheet: FoldSheet, flexPanel: Uint8Array, restOf: (a: number, b: number) => number): Map<number, readonly [number, number]>[] {
    return sheet.panelVertices.map((loop, p) => {
        const m = new Map<number, readonly [number, number]>();
        if (flexPanel[p] && loop.length === 3) {
            const la = restOf(loop[0], loop[1]), lb = restOf(loop[0], loop[2]), lab = restOf(loop[1], loop[2]);
            const cos = Math.max(-1, Math.min(1, (la * la + lb * lb - lab * lab) / (2 * la * lb)));
            m.set(loop[0], [0, 0]); m.set(loop[1], [la, 0]); m.set(loop[2], [lb * cos, lb * Math.sqrt(1 - cos * cos)]);
            return m;
        }
        const P = sheet.positions, o = loop[0] * 3;
        const ex = [P[loop[1] * 3] - P[o], P[loop[1] * 3 + 1] - P[o + 1], P[loop[1] * 3 + 2] - P[o + 2]];
        const el = hypot3(ex[0], ex[1], ex[2]);
        const n = [sheet.panelNormals[p * 3], sheet.panelNormals[p * 3 + 1], sheet.panelNormals[p * 3 + 2]];
        const nl = hypot3(n[0], n[1], n[2]);
        const xh = ex.map((v) => v / el), nh = n.map((v) => v / nl);
        const yh = [nh[1] * xh[2] - nh[2] * xh[1], nh[2] * xh[0] - nh[0] * xh[2], nh[0] * xh[1] - nh[1] * xh[0]];
        for (const v of loopVertices(sheet, p)) {
            const d = [P[v * 3] - P[o], P[v * 3 + 1] - P[o + 1], P[v * 3 + 2] - P[o + 2]];
            m.set(v, [d[0] * xh[0] + d[1] * xh[1] + d[2] * xh[2], d[0] * yh[0] + d[1] * yh[1] + d[2] * yh[2]]);
        }
        return m;
    });
}

/**
 * The strain samples of the panels that flex: a triangle's one, a
 * four-sided panel's one at each corner (the bilinear patch's map there
 * is its corner triangle's). Each keeps its corner (`so`), the corner's
 * next and previous neighbors (`sp`, `sq`), its panel, and the inverse
 * of its rest triangle's 2 × 2 edge matrix (`sb`, 4 each, row-major),
 * from the rest lengths `restOf` gives.
 * @internal
 */
export function strainSamples(sheet: FoldSheet, flexPanel: Uint8Array, restOf: (a: number, b: number) => number): { so: Int32Array; sp: Int32Array; sq: Int32Array; sb: Float64Array; sPanel: Int32Array } {
    const so: number[] = [], sp: number[] = [], sq: number[] = [], sb: number[] = [], sPanel: number[] = [];
    sheet.panelVertices.forEach((loop, p) => {
        if (!flexPanel[p]) return;
        const corners = loop.length === 3 ? [0] : [0, 1, 2, 3];
        for (const k of corners) {
            const o = loop[k], a = loop[(k + 1) % loop.length], b = loop[(k + loop.length - 1) % loop.length];
            const la = restOf(o, a), lb = restOf(o, b), lab = restOf(a, b);
            const cos = Math.max(-1, Math.min(1, (la * la + lb * lb - lab * lab) / (2 * la * lb)));
            const sin = Math.sqrt(1 - cos * cos);
            // Rest edges P = (la, 0), Q = (lb cos, lb sin); B = [P Q]⁻¹.
            const det = la * lb * sin;
            so.push(o); sp.push(a); sq.push(b); sPanel.push(p);
            sb.push(lb * sin / det, -lb * cos / det, 0, la / det);
        }
    });
    return { so: Int32Array.from(so), sp: Int32Array.from(sp), sq: Int32Array.from(sq), sb: Float64Array.from(sb), sPanel: Int32Array.from(sPanel) };
}

/**
 * How a four-sided panel (`loop`, at `x`) that flexed is written: null
 * when it is not `strained` and its fourth corner is within `flat` of
 * its other three's plane; else the diagonal `a`–`b` that kept its
 * length best (its strain `s02` from loop[0] to loop[2], `s13` from
 * loop[1] to loop[3]), as two flat triangles, and the diagonal's fold
 * angle (signed as a crease's: start `a` to end `b`, its out triangle the
 * one winding `a` → `b`).
 * @internal
 */
export function quadSplit(x: Float64Array, loop: readonly number[], strained: boolean, flat: number, s02: number, s13: number): { a: number; b: number; angle: number; strain: number } | null {
    const n = normalAt(x, loop[0], loop[1], loop[2]);
    const nl = hypot3(n[0], n[1], n[2]);
    const k = loop[3] * 3, o = loop[0] * 3;
    const height = Math.abs(n[0] * (x[k] - x[o]) + n[1] * (x[k + 1] - x[o + 1]) + n[2] * (x[k + 2] - x[o + 2])) / nl;
    if (!strained && height <= flat) return null;
    // Paper bends along the line it does not stretch.
    const first = Math.abs(s02) <= Math.abs(s13);
    const [a, b, c, d] = first ? [loop[0], loop[2], loop[1], loop[3]] : [loop[1], loop[3], loop[2], loop[0]];
    // Out: the triangle winding a → b, (b, d, a); in: (a, c, b).
    const n1 = normalAt(x, b, d, a), n2 = normalAt(x, a, c, b);
    const ex = x[b * 3] - x[a * 3], ey = x[b * 3 + 1] - x[a * 3 + 1], ez = x[b * 3 + 2] - x[a * 3 + 2];
    const mx = n1[1] * n2[2] - n1[2] * n2[1], my = n1[2] * n2[0] - n1[0] * n2[2], mz = n1[0] * n2[1] - n1[1] * n2[0];
    const angle = libm.atan2((mx * ex + my * ey + mz * ez) / hypot3(ex, ey, ez), n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]);
    return { a, b, angle, strain: first ? s02 : s13 };
}

/**
 * One component of a strain sample's Green strain `E = ½ (FᵀF − I)` in
 * its rest frame (`comp` 0: `E₀₀`, 1: `E₁₁`, 2: `√2 E₀₁`, so the three
 * squared sum to `|E|²`), and its gradient into `g` (slots: corner, its
 * two neighbors). Smooth everywhere, unlike a principal stretch, whose
 * direction turns arbitrarily as a panel nears no strain: the energy the
 * solver lowers is read from these.
 * @internal
 */
export function greenStrain(x: Float64Array, corner: number, next: number, prev: number, B: Float64Array, b: number, comp: number, g: Float64Array): number {
    const o = corner * 3, p = next * 3, q = prev * 3;
    const ux = x[p] - x[o], uy = x[p + 1] - x[o + 1], uz = x[p + 2] - x[o + 2];
    const wx = x[q] - x[o], wy = x[q + 1] - x[o + 1], wz = x[q + 2] - x[o + 2];
    const b00 = B[b], b01 = B[b + 1], b10 = B[b + 2], b11 = B[b + 3];
    // C_ij = α uu + β uw + γ ww; E = (C − I) / 2.
    let al: number, be: number, ga: number, k: number, off: number;
    if (comp === 0) { al = b00 * b00; be = 2 * b00 * b10; ga = b10 * b10; k = 0.5; off = 1; }
    else if (comp === 1) { al = b01 * b01; be = 2 * b01 * b11; ga = b11 * b11; k = 0.5; off = 1; }
    else { al = b00 * b01; be = b00 * b11 + b10 * b01; ga = b10 * b11; k = Math.SQRT1_2; off = 0; }
    const uu = ux * ux + uy * uy + uz * uz, uw = ux * wx + uy * wy + uz * wz, ww = wx * wx + wy * wy + wz * wz;
    // dC = α 2u·du + β (w·du + u·dw) + γ 2w·dw.
    g[3] = k * (2 * al * ux + be * wx); g[4] = k * (2 * al * uy + be * wy); g[5] = k * (2 * al * uz + be * wz);
    g[6] = k * (be * ux + 2 * ga * wx); g[7] = k * (be * uy + 2 * ga * wy); g[8] = k * (be * uz + 2 * ga * wz);
    g[0] = -(g[3] + g[6]); g[1] = -(g[4] + g[7]); g[2] = -(g[5] + g[8]);
    return k * (al * uu + be * uw + ga * ww - off);
}

/**
 * A crease's fold angle `θ = atan2(y, x)` as its parts, `[y, x]`, with
 * `x = n₁·n₂` and `y = (n₁ × n₂)·â`: the panels' (unnormalized) normals at
 * the crease ({@link sideNormal}) and the crease's unit direction, read
 * from `cv` at `o` (start, end, each side's four corners) in the
 * positions `x`. With `g`, the gradient of θ into it, in those slots.
 * @internal
 */
export function creaseAngleParts(x: Float64Array, cv: Int32Array, o: number, g: Float64Array | null): [number, number] {
    const s = cv[o] * 3, t = cv[o + 1] * 3;
    let ex = x[t] - x[s], ey = x[t + 1] - x[s + 1], ez = x[t + 2] - x[s + 2];
    const el = hypot3(ex, ey, ez);
    ex /= el; ey /= el; ez /= el;
    const n1 = sideNormal(x, cv, o + 2);
    const n2 = sideNormal(x, cv, o + 6);
    const mx = n1[1] * n2[2] - n1[2] * n2[1], my = n1[2] * n2[0] - n1[0] * n2[2], mz = n1[0] * n2[1] - n1[1] * n2[0];
    const X = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
    const Y = mx * ex + my * ey + mz * ez;
    if (!g) return [Y, X];
    g.fill(0);
    const q = X * X + Y * Y;
    const fx = -Y / q, fy = X / q; // dθ = fx·dX + fy·dY
    // dX = dn1·n2 + n1·dn2; dY = dn1·(n2 × â) + dn2·(â × n1) + (n1 × n2)·dâ.
    const n2a = [n2[1] * ez - n2[2] * ey, n2[2] * ex - n2[0] * ez, n2[0] * ey - n2[1] * ex];
    const an1 = [ey * n1[2] - ez * n1[1], ez * n1[0] - ex * n1[2], ex * n1[1] - ey * n1[0]];
    const u1 = [fx * n2[0] + fy * n2a[0], fx * n2[1] + fy * n2a[1], fx * n2[2] + fy * n2a[2]];
    const u2 = [fx * n1[0] + fy * an1[0], fx * n1[1] + fy * an1[1], fx * n1[2] + fy * an1[2]];
    normalGradient(x, cv[o + 2], cv[o + 3], cv[o + 4], u1, g, [2, 3, 4]);
    normalGradient(x, cv[o + 2], cv[o + 3], cv[o + 5], u1, g, [2, 3, 5]);
    normalGradient(x, cv[o + 6], cv[o + 7], cv[o + 8], u2, g, [6, 7, 8]);
    normalGradient(x, cv[o + 6], cv[o + 7], cv[o + 9], u2, g, [6, 7, 9]);
    // dâ = (I − â âᵀ) de / |e|.
    const md = mx * ex + my * ey + mz * ez;
    const kx = (fy * (mx - md * ex)) / el, ky = (fy * (my - md * ey)) / el, kz = (fy * (mz - md * ez)) / el;
    g[0] -= kx; g[1] -= ky; g[2] -= kz;
    g[3] += kx; g[4] += ky; g[5] += kz;
    return [Y, X];
}

/**
 * A least-norm projection's rows (one list of vertices each) as the
 * flexible solver solves them: their pattern, the factor's structure
 * ({@link SparseNormalSolver}, rows as its rows), and storage for their
 * values and misses.
 * @internal
 */
export interface Projection {
    readonly pattern: Pattern;
    readonly solver: SparseNormalSolver;
    readonly values: Float64Array;
    readonly h: Float64Array;
}

/**
 * {@link Projection} for `rows` over the free variables `varOf` (`variables` of them).
 * @internal
 */
export function projectionOf(rows: readonly (readonly number[])[], varOf: Int32Array, variables: number): Projection {
    const pattern = patternOf(rows, varOf);
    return {
        pattern,
        solver: new SparseNormalSolver(rows.length, variables, rowsOf(pattern, rows.length), pattern.variable),
        values: new Float64Array(pattern.slot.length),
        h: new Float64Array(rows.length),
    };
}

/**
 * The energy side's residuals (one list of vertices each) as Gauss–Newton steps solve them (variables as the factor's rows).
 * @internal
 */
export function energyOf(rows: readonly (readonly number[])[], varOf: Int32Array, variables: number) {
    const pattern = patternOf(rows, varOf);
    const n = rows.length;
    return {
        pattern,
        solver: new SparseNormalSolver(variables, n, pattern.variable, rowsOf(pattern, n)),
        values: new Float64Array(pattern.slot.length),
        r: new Float64Array(n),
        skip: new Uint8Array(n),
    };
}

/**
 * Plane condition `i` of `planeV` (corner, then three anchors, 4 vertex
 * indices each): the corner's height over the anchors' plane over `norm`
 * (the anchors' cross product's length at rest times the size it is a
 * part of: the triple product over it); its gradient into `g` (slots:
 * corner, a, b, c).
 * @internal
 */
export function planeHeight(x: Float64Array, planeV: Int32Array, i: number, norm: number, g: Float64Array): number {
    const v = planeV[i * 4] * 3, a = planeV[i * 4 + 1] * 3, b = planeV[i * 4 + 2] * 3, c = planeV[i * 4 + 3] * 3;
    const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
    const wx = x[c] - x[a], wy = x[c + 1] - x[a + 1], wz = x[c + 2] - x[a + 2];
    const px = x[v] - x[a], py = x[v + 1] - x[a + 1], pz = x[v + 2] - x[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const k = 1 / norm;
    // ∂/∂v = n; ∂/∂b = w × p; ∂/∂c = p × u; ∂/∂a = −(sum).
    const bx = wy * pz - wz * py, by = wz * px - wx * pz, bz = wx * py - wy * px;
    const cx = py * uz - pz * uy, cy = pz * ux - px * uz, cz = px * uy - py * ux;
    g[0] = nx * k; g[1] = ny * k; g[2] = nz * k;
    g[3] = -(nx + bx + cx) * k; g[4] = -(ny + by + cy) * k; g[5] = -(nz + bz + cz) * k;
    g[6] = bx * k; g[7] = by * k; g[8] = bz * k;
    g[9] = cx * k; g[10] = cy * k; g[11] = cz * k;
    return (nx * px + ny * py + nz * pz) * k;
}

/**
 * The four corners a panel's normal at its side `a` → `b` is read from:
 * a flexing quad's side and other corners (`loop`), else its `anchors`,
 * the third twice.
 * @internal
 */
export function sideCornersOf(loop: readonly number[], flexes: boolean, anchors: readonly number[], a: number, b: number): [number, number, number, number] {
    if (flexes && loop.length === 4) {
        const i = loop.indexOf(a);
        if (i >= 0 && loop[(i + 1) % 4] === b) return [a, b, loop[(i + 2) % 4], loop[(i + 3) % 4]];
    }
    return [anchors[0], anchors[1], anchors[2], anchors[2]];
}

/**
 * Settings for `FlexFoldSolver`.
 * @internal
 */
export interface FlexFoldOptions {
    /** The ground panel, which never moves. Default 0. */
    readonly ground?: number;
    /**
     * How far a panel that flexes may stretch or squeeze: one fraction
     * (above 0, below 1) every way, or a material's limits along its grain
     * and across it ({@link FlexStrainLimits}), read in every direction.
     */
    readonly allowedStrain: number | FlexStrainLimits;
    /**
     * The grain's direction (model space, 3 numbers), read in the ground
     * panel's plane and carried across the sheet as it lies flat. Needed
     * when the limits differ along and across it.
     */
    readonly grain?: readonly number[];
    /**
     * The strain edge `a`–`b` (vertex indices) already carries as the
     * sheet is read, from an earlier flexible fold; 0 when it carries
     * none. Its rest length is its length now over `1 + strain`.
     */
    readonly strainOf?: (a: number, b: number) => number;
    /** The largest change of a driven angle in one step, radians. Default 2°. */
    readonly maxStep?: number;
    /** Whether the sheet at `positions` (model units, 3 per vertex) may not be reached (`PanelContact.step`). */
    readonly blocked?: (positions: Float64Array) => boolean;
    /** Where `blocked` now measures from: the function returned goes back there (`PanelContact.mark`). */
    readonly blockedMark?: () => () => void;
    /**
     * Let panels that meet slip along each other rather than stop there
     * (`SlipContact`); `blocked` still refuses a step through. A thick
     * sheet's plate extent `[lo, hi]` keeps its plates apart, with `reach`
     * each panel's where its trims cut it back (`PlateBodies.reach`).
     */
    readonly slip?: boolean | readonly [number, number] | { readonly plate: readonly [number, number]; readonly reach: Float64Array };
}

/**
 * The strain of the bar from vertex `a` to `b` (indices) of rest length
 * `rest`, its gradient into `g` (slots 0, 1).
 * @internal
 */
export function barStrainOf(x: Float64Array, a: number, b: number, rest: number, g: Float64Array): number {
    const i = a * 3, j = b * 3;
    const dx = x[j] - x[i], dy = x[j + 1] - x[i + 1], dz = x[j + 2] - x[i + 2];
    const l = hypot3(dx, dy, dz);
    const k = 1 / (l * rest);
    g[0] = -dx * k; g[1] = -dy * k; g[2] = -dz * k;
    g[3] = dx * k; g[4] = dy * k; g[5] = dz * k;
    return l / rest - 1;
}
