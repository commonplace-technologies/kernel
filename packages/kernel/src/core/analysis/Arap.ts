/**
 * Arap — ADR-098's stretch route: one piece, flattened as rigidly as
 * possible, with its strain measured per triangle.
 *
 * A surface that cannot lie flat can still be cut as one piece from a
 * material that stretches (fabric, membrane, thin metal to be formed).
 * The flat piece that asks the least of the material is the one closest
 * to an isometry, triangle by triangle: the local/global ARAP scheme of
 * Liu, Zhang, Xu, Gotsman & Gortler (SGP 2008). Each iteration fits every
 * triangle's best rotation onto its current flat shape (local), then
 * solves the cotangent Laplacian for the flat positions that best follow
 * those rotations (global).
 *
 * The Laplacian is symmetric positive semi-definite, with translation as
 * its null space; one vertex is pinned, and each coordinate is solved by
 * a Jacobi-preconditioned conjugate gradient warm-started from the
 * previous iterate. No dependency (ADR-098 D5).
 *
 * The result reports each triangle's principal stretches `σ₁ ≥ σ₂` (the
 * singular values of the map from its 3D shape to its flat one): `σ > 1`
 * is stretch, `σ < 1` compression. That is the strain map, and its
 * extreme is the piece's strain (ADR-098 D1).
 * @internal
 */
import { Vector2, type Vector3 } from '../math/linear';
import { RESIDUAL_REL, scaleFor } from '../math/ScaleRelativeTolerance';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * A triangle mesh to flatten, with a starting flat layout.
 * @internal
 */
export interface ArapInput {
    positions: readonly Vector3[];
    /** Vertex index triples, counter-clockwise in the seed. */
    triangles: ReadonlyArray<readonly [number, number, number]>;
    seed: readonly Vector2[];
    /** Local/global iterations (default 40); 0 measures the seed itself. */
    iterations?: number;
}

/**
 * Per-triangle strain.
 * @internal
 */
export interface TriangleStrain {
    /** Largest principal stretch, `σ₁`. */
    stretch: number;
    /** Smallest principal stretch, `σ₂`. */
    compression: number;
}

/** @internal */
export interface ArapResult {
    flat: Vector2[];
    strain: TriangleStrain[];
    /** `max(σ₁ − 1, 1 − σ₂)` over the piece. */
    maxStrain: number;
    /** Largest `|flat − 3D|` edge length over the piece, world units. */
    maxEdgeMismatch: number;
    /** No triangle flipped (every flat triangle counter-clockwise). */
    orientationPreserved: boolean;
    iterations: number;
}

/** Iterations of the local/global loop. */
const ITERATIONS = 40;
/** CG iterations per coordinate per global step (warm-started, so few are needed). */
const CG_ITERATIONS = 200;
/** CG stops when the residual falls to this fraction of the right-hand side. */
const CG_TOLERANCE = 100 * RESIDUAL_REL * RESIDUAL_REL;
/** The loop stops once no vertex moves more than this fraction of the piece. */
const STEADY_REL = RESIDUAL_REL;

/** Each triangle laid flat in its own frame: `x₁ = 0`, `x₂` on +x. */
function localFrames(positions: readonly Vector3[], tris: ArapInput['triangles']): Array<[Vector2, Vector2, Vector2]> {
    return tris.map(([a, b, c]) => {
        const pa = positions[a], pb = positions[b], pc = positions[c];
        const ab = pb.clone().sub(pa), ac = pc.clone().sub(pa);
        const lab = ab.length();
        const ex = ab.clone().divideScalar(lab);
        const x = ac.dot(ex);
        const y = ac.clone().addScaledVector(ex, -x).length();
        return [new Vector2(0, 0), new Vector2(lab, 0), new Vector2(x, y)];
    });
}

/**
 * Half-cotangent weights per triangle corner (opposite each edge). An
 * obtuse corner's is negative, and is kept: a triangle's weighted sum
 * `Σ cot θₖ |A eₖ|²` is `2·area·|A|²_F` for any linear map `A`, so each
 * triangle's energy, and the Laplacian assembled from them, stays
 * positive semi-definite whatever its angles (it is the piecewise-linear
 * stiffness matrix). Clamping them would change the energy, not make it
 * definite (`Arap.audit.test.ts`).
 */
function cotangents(frames: Array<[Vector2, Vector2, Vector2]>): Array<[number, number, number]> {
    const cot = (a: Vector2, b: Vector2, c: Vector2) => {
        // Cotangent of the angle at `a` in triangle abc.
        const u = b.clone().sub(a), v = c.clone().sub(a);
        const cross = Math.abs(u.x * v.y - u.y * v.x);
        return cross > 0 ? (u.dot(v)) / cross : 0;
    };
    return frames.map(([a, b, c]) => [
        0.5 * cot(a, b, c), // opposite edge bc
        0.5 * cot(b, c, a), // opposite edge ca
        0.5 * cot(c, a, b), // opposite edge ab
    ]);
}

/** A sparse symmetric matrix while it is assembled (row → col → value). */
type Sparse = Array<Map<number, number>>;

function addEntry(m: Sparse, i: number, j: number, w: number): void {
    m[i].set(j, (m[i].get(j) ?? 0) + w);
}

/**
 * Compressed sparse rows: the solve's matrix.
 * @internal
 */
export interface Csr {
    n: number;
    rowStart: Int32Array;
    col: Int32Array;
    val: Float64Array;
    diag: Float64Array;
}

/**
 * Freeze an assembled matrix into compressed rows.
 * @internal
 */
export function toCsr(m: Sparse): Csr {
    const n = m.length;
    const rowStart = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) rowStart[i + 1] = rowStart[i] + m[i].size;
    const col = new Int32Array(rowStart[n]);
    const val = new Float64Array(rowStart[n]);
    const diag = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        let k = rowStart[i];
        for (const [j, w] of m[i]) { col[k] = j; val[k] = w; k++; if (j === i) diag[i] = w; }
        if (!(diag[i] !== 0)) diag[i] = 1;
    }
    return { n, rowStart, col, val, diag };
}

/**
 * Jacobi-preconditioned conjugate gradient for `A x = b`, `A` symmetric
 * positive definite, warm-started from `x`.
 * @internal
 */
export function conjugateGradient(A: Csr, b: Float64Array, x: Float64Array, maxIter: number, tol: number): number {
    const { n, rowStart, col, val, diag } = A;
    const mul = (v: Float64Array, out: Float64Array) => {
        for (let i = 0; i < n; i++) {
            let s = 0;
            for (let k = rowStart[i]; k < rowStart[i + 1]; k++) s += val[k] * v[col[k]];
            out[i] = s;
        }
    };
    const r = new Float64Array(n), z = new Float64Array(n), p = new Float64Array(n), Ap = new Float64Array(n);
    mul(x, Ap);
    let bNorm = 0;
    for (let i = 0; i < n; i++) { r[i] = b[i] - Ap[i]; bNorm += b[i] * b[i]; }
    bNorm = Math.sqrt(bNorm) || 1;
    let rz = 0;
    for (let i = 0; i < n; i++) { z[i] = r[i] / diag[i]; p[i] = z[i]; rz += r[i] * z[i]; }
    let it = 0;
    for (; it < maxIter; it++) {
        let rn = 0;
        for (let i = 0; i < n; i++) rn += r[i] * r[i];
        if (Math.sqrt(rn) <= tol * bNorm) break;
        mul(p, Ap);
        let pAp = 0;
        for (let i = 0; i < n; i++) pAp += p[i] * Ap[i];
        if (!(pAp > 0)) break;
        const alpha = rz / pAp;
        let rzNew = 0;
        for (let i = 0; i < n; i++) {
            x[i] += alpha * p[i];
            r[i] -= alpha * Ap[i];
            z[i] = r[i] / diag[i];
            rzNew += r[i] * z[i];
        }
        const beta = rzNew / rz;
        rz = rzNew;
        for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
    }
    return it;
}

/** Principal stretches of the affine map from triangle `src` to `dst`. */
function principalStretches(src: [Vector2, Vector2, Vector2], dst: [Vector2, Vector2, Vector2]): [number, number] {
    const s1 = src[1].clone().sub(src[0]), s2 = src[2].clone().sub(src[0]);
    const d1 = dst[1].clone().sub(dst[0]), d2 = dst[2].clone().sub(dst[0]);
    const det = s1.x * s2.y - s2.x * s1.y;
    if (det === 0) return [1, 1];
    // J = D · S⁻¹, 2×2.
    const i00 = s2.y / det, i01 = -s2.x / det, i10 = -s1.y / det, i11 = s1.x / det;
    const a = d1.x * i00 + d2.x * i10, b = d1.x * i01 + d2.x * i11;
    const c = d1.y * i00 + d2.y * i10, d = d1.y * i01 + d2.y * i11;
    // Singular values of [[a, b], [c, d]].
    const e = (a + d) / 2, f = (a - d) / 2, g = (c + b) / 2, h = (c - b) / 2;
    const q = hypot2(e, h), r = hypot2(f, g);
    return [q + r, Math.abs(q - r)];
}

/**
 * Flatten `input` as-rigidly-as-possible, starting from its seed.
 * @internal
 */
export function flattenArap(input: ArapInput): ArapResult {
    const { positions, triangles } = input;
    const n = positions.length;
    const frames = localFrames(positions, triangles);
    const cots = cotangents(frames);

    // The cotangent Laplacian, with vertex 0 pinned (its row / column
    // replaced by the identity) to remove the translation null space.
    const L: Sparse = Array.from({ length: n }, () => new Map());
    triangles.forEach(([i0, i1, i2], t) => {
        const [w0, w1, w2] = cots[t];
        // w0 weights edge (i1, i2), w1 edge (i2, i0), w2 edge (i0, i1).
        for (const [i, j, w] of [[i1, i2, w0], [i2, i0, w1], [i0, i1, w2]] as const) {
            addEntry(L, i, i, w); addEntry(L, j, j, w);
            addEntry(L, i, j, -w); addEntry(L, j, i, -w);
        }
    });
    const pinned = 0;
    // Keep the pinned column (it moves to the right-hand side each
    // iteration), then replace the pinned row and column by the identity.
    const pinnedColumn: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) {
        if (i === pinned) continue;
        const w = L[i].get(pinned);
        if (w !== undefined) { pinnedColumn.push([i, w]); L[i].delete(pinned); }
    }
    L[pinned] = new Map([[pinned, 1]]);
    const A = toCsr(L);

    const ux = new Float64Array(n), uy = new Float64Array(n);
    // Solved about the pinned vertex's seed, so where the piece sits on
    // the page changes nothing: a far-off seed put its coordinates into
    // the right-hand side, and conjugate gradients, stopping relative to
    // it, stopped short.
    const ox = input.seed[0]?.x ?? 0, oy = input.seed[0]?.y ?? 0;
    input.seed.forEach((p, i) => { ux[i] = p.x - ox; uy[i] = p.y - oy; });

    // Per triangle, its three half-edges a→b (opposite corner c): the
    // endpoints, the local-frame edge vector, and the cotangent weight —
    // flat arrays, so the loop allocates nothing.
    const T = triangles.length;
    const ea = new Int32Array(3 * T), eb = new Int32Array(3 * T);
    const ex = new Float64Array(3 * T), ey = new Float64Array(3 * T), ew = new Float64Array(3 * T);
    triangles.forEach((tri, t) => {
        const f = frames[t], w = cots[t];
        // (a, b, weight index): edge 1→2 carries w[0], 2→0 w[1], 0→1 w[2].
        const E: Array<[number, number, number]> = [[1, 2, 0], [2, 0, 1], [0, 1, 2]];
        E.forEach(([a, b, k], e) => {
            const q = 3 * t + e;
            ea[q] = tri[a]; eb[q] = tri[b];
            ex[q] = f[a].x - f[b].x; ey[q] = f[a].y - f[b].y;
            ew[q] = w[k];
        });
    });
    const rc = new Float64Array(T), rs = new Float64Array(T);
    const prevX = new Float64Array(n), prevY = new Float64Array(n);
    // The piece's size, wherever it sits: its seed's box diagonal (the
    // largest coordinate read a piece far from the origin as huge, and
    // stopped it after one step).
    const extent = scaleFor(input.seed);
    const bx = new Float64Array(n), by = new Float64Array(n);

    let it = 0;
    const iterations = input.iterations ?? ITERATIONS;
    for (; it < iterations; it++) {
        // Local: each triangle's best rotation onto its current flat shape.
        for (let t = 0; t < T; t++) {
            let dotS = 0, crossS = 0;
            for (let q = 3 * t; q < 3 * t + 3; q++) {
                const dx = ux[ea[q]] - ux[eb[q]], dy = uy[ea[q]] - uy[eb[q]];
                dotS += ew[q] * (dx * ex[q] + dy * ey[q]);
                crossS += ew[q] * (ex[q] * dy - ey[q] * dx);
            }
            const ang = libm.atan2(crossS, dotS);
            rc[t] = libm.cos(ang); rs[t] = libm.sin(ang);
        }
        // Global: L u = Σ w (R x_ab), pinned vertex held.
        bx.fill(0); by.fill(0);
        for (let q = 0; q < 3 * T; q++) {
            const t = (q / 3) | 0;
            const rx = rc[t] * ex[q] - rs[t] * ey[q], ry = rs[t] * ex[q] + rc[t] * ey[q];
            bx[ea[q]] += ew[q] * rx; by[ea[q]] += ew[q] * ry;
            bx[eb[q]] -= ew[q] * rx; by[eb[q]] -= ew[q] * ry;
        }
        // The pinned vertex's column moves to the right-hand side.
        const px = ux[pinned], py = uy[pinned];
        for (const [i, w] of pinnedColumn) { bx[i] -= w * px; by[i] -= w * py; }
        bx[pinned] = px; by[pinned] = py;
        prevX.set(ux); prevY.set(uy);
        conjugateGradient(A, bx, ux, CG_ITERATIONS, CG_TOLERANCE);
        conjugateGradient(A, by, uy, CG_ITERATIONS, CG_TOLERANCE);
        // Converged: no vertex moved more than a sliver of the piece.
        let moved = 0;
        for (let i = 0; i < n; i++) moved = Math.max(moved, hypot2(ux[i] - prevX[i], uy[i] - prevY[i]));
        if (moved <= STEADY_REL * extent) { it++; break; }
    }

    const flat = Array.from({ length: n }, (_, i) => new Vector2(ux[i] + ox, uy[i] + oy));
    let maxStrain = 0, maxEdgeMismatch = 0, orientationPreserved = true;
    const strain = triangles.map(([i0, i1, i2], t) => {
        const dst: [Vector2, Vector2, Vector2] = [flat[i0], flat[i1], flat[i2]];
        const cross = (dst[1].x - dst[0].x) * (dst[2].y - dst[0].y) - (dst[1].y - dst[0].y) * (dst[2].x - dst[0].x);
        if (!(cross > 0)) orientationPreserved = false;
        const [s1, s2] = principalStretches(frames[t], dst);
        maxStrain = Math.max(maxStrain, s1 - 1, 1 - s2);
        for (const [a, b] of [[i0, i1], [i1, i2], [i2, i0]] as const) {
            maxEdgeMismatch = Math.max(maxEdgeMismatch, Math.abs(flat[a].distanceTo(flat[b]) - positions[a].distanceTo(positions[b])));
        }
        return { stretch: s1, compression: s2 };
    });
    return { flat, strain, maxStrain, maxEdgeMismatch, orientationPreserved, iterations: it };
}
