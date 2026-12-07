/**
 * The geometry {@link FlexFoldSolver} reads: panel normals at a crease and
 * their gradients, a strain sample's principal stretch and its gradient,
 * and the sparse patterns its residuals fill. Pure arithmetic on typed
 * arrays.
 *
 * @module
 */
import type { FoldSheet } from './FoldSheet';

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
    const m = (c00 + c11) / 2, d = Math.hypot((c00 - c11) / 2, c01);
    const lambda = which === 0 ? m + d : m - d;
    // Its unit eigenvector: the larger of the two forms, (1, 0) when C is round.
    let v0 = lambda - c11, v1 = c01;
    const e0 = c01, e1 = lambda - c00;
    if (Math.hypot(e0, e1) > Math.hypot(v0, v1)) { v0 = e0; v1 = e1; }
    const vl = Math.hypot(v0, v1);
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
export function normalAt(x: Float64Array, a: number, b: number, c: number): [number, number, number] {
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
    return Math.hypot(x[b * 3] - x[a * 3], x[b * 3 + 1] - x[a * 3 + 1], x[b * 3 + 2] - x[a * 3 + 2]);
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
