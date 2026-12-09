/**
 * The moments a face contributes to its shell's mass properties
 * (`MassProperties.ts`), as one flat array every area route
 * (`FaceArea`, `TrimmedRail`, `TrimmedPatch`) fills from its own
 * quadrature samples.
 *
 * A sample is a point `p` (taken from an origin `o` near the shell), its
 * vector area element `dA⃗` (on the face's front side, or on its
 * surface's `S_u × S_v` side before a route orients it) and its scalar
 * area element `dA`. The volume integrals ride on `q = p · dA⃗` by the
 * divergence theorem, since `∇·(p·f) = (3 + deg f)·f` for a homogeneous
 * polynomial `f` in `p`:
 *
 * - `∭ dV        = ⅓ ∯ q`
 * - `∭ p_i dV    = ¼ ∯ p_i q`
 * - `∭ p_i p_j dV = ⅕ ∯ p_i p_j q`
 *
 * so each needs only the face's own surface and the position field, the
 * same integrand the volume readout already sums (`computeFaceFlux`).
 * Every entry is linear in the samples, so a Richardson step or a hole is
 * a linear combination of arrays ({@link axpyMoments}), and turning a
 * face over negates the vector entries ({@link flipMoments}).
 *
 * The array also carries `∬ p_i dA⃗_k` and `∬ p_i p_j dA⃗_k`, which no
 * readout uses: with them every entry about one origin is a polynomial in
 * the shift from another ({@link translateMoments}), so a face's moments
 * are measured once, about a point of its own, and moved to whichever
 * origin a shell sums about (`FaceMomentCache.ts`).
 * @internal
 */
import type { Vector3 } from '../math/linear';

/**
 * `∬ dA` (unsigned).
 * @internal
 */
export const M_AREA = 0;
/**
 * `∬ p dA`: x, y, z.
 * @internal
 */
export const M_AREA_P = 1;
/**
 * `∬ p_i p_j dA`: xx, yy, zz, xy, yz, zx.
 * @internal
 */
export const M_AREA_PP = 4;
/**
 * `∬ dA⃗`: x, y, z.
 * @internal
 */
export const M_VEC = 10;
/**
 * `∬ q` (3 × the volume the face sweeps toward `o`).
 * @internal
 */
export const M_Q = 13;
/**
 * `∬ p q`: x, y, z.
 * @internal
 */
export const M_QP = 14;
/**
 * `∬ p_i p_j q`: xx, yy, zz, xy, yz, zx.
 * @internal
 */
export const M_QPP = 17;
/**
 * `∬ p_i dA⃗_k`, `i` major: xx, xy, xz, yx, … (for {@link translateMoments}).
 * @internal
 */
export const M_NP = 23;
/**
 * `∬ p_i p_j dA⃗_k`: the pairs `ij` as in {@link M_AREA_PP}, each with `k` = x, y, z
 * (for {@link translateMoments}).
 * @internal
 */
export const M_NPP = 32;
/**
 * Entries in a moment array.
 * @internal
 */
export const MOMENT_COUNT = 50;
/** The pairs `ij` of the symmetric entries, in their order. */
const PAIRS: ReadonlyArray<readonly [number, number]> = [[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [2, 0]];
/** Entries from {@link M_VEC} on change sign when the face turns over. */
const ORIENTED_FROM = M_VEC;

/**
 * A face's moments about an origin; see the module header for the layout.
 * @internal
 */
export type SurfaceMoments = Float64Array;

/**
 * A zeroed moment array.
 * @internal
 */
export const newMoments = (): SurfaceMoments => new Float64Array(MOMENT_COUNT);

/**
 * Add one sample: point `(px, py, pz)` from the origin, vector area
 * element `(nx, ny, nz)`, scalar area element `a`.
 * @internal
 */
export function addMomentSample(
    m: SurfaceMoments, px: number, py: number, pz: number, nx: number, ny: number, nz: number, a: number,
): void {
    const q = px * nx + py * ny + pz * nz;
    m[M_AREA] += a;
    m[M_AREA_P] += a * px; m[M_AREA_P + 1] += a * py; m[M_AREA_P + 2] += a * pz;
    m[M_AREA_PP] += a * px * px; m[M_AREA_PP + 1] += a * py * py; m[M_AREA_PP + 2] += a * pz * pz;
    m[M_AREA_PP + 3] += a * px * py; m[M_AREA_PP + 4] += a * py * pz; m[M_AREA_PP + 5] += a * pz * px;
    m[M_VEC] += nx; m[M_VEC + 1] += ny; m[M_VEC + 2] += nz;
    m[M_Q] += q;
    m[M_QP] += q * px; m[M_QP + 1] += q * py; m[M_QP + 2] += q * pz;
    m[M_QPP] += q * px * px; m[M_QPP + 1] += q * py * py; m[M_QPP + 2] += q * pz * pz;
    m[M_QPP + 3] += q * px * py; m[M_QPP + 4] += q * py * pz; m[M_QPP + 5] += q * pz * px;
    m[M_NP] += px * nx; m[M_NP + 1] += px * ny; m[M_NP + 2] += px * nz;
    m[M_NP + 3] += py * nx; m[M_NP + 4] += py * ny; m[M_NP + 5] += py * nz;
    m[M_NP + 6] += pz * nx; m[M_NP + 7] += pz * ny; m[M_NP + 8] += pz * nz;
    const xx = px * px, yy = py * py, zz = pz * pz, xy = px * py, yz = py * pz, zx = pz * px;
    m[M_NPP] += xx * nx; m[M_NPP + 1] += xx * ny; m[M_NPP + 2] += xx * nz;
    m[M_NPP + 3] += yy * nx; m[M_NPP + 4] += yy * ny; m[M_NPP + 5] += yy * nz;
    m[M_NPP + 6] += zz * nx; m[M_NPP + 7] += zz * ny; m[M_NPP + 8] += zz * nz;
    m[M_NPP + 9] += xy * nx; m[M_NPP + 10] += xy * ny; m[M_NPP + 11] += xy * nz;
    m[M_NPP + 12] += yz * nx; m[M_NPP + 13] += yz * ny; m[M_NPP + 14] += yz * nz;
    m[M_NPP + 15] += zx * nx; m[M_NPP + 16] += zx * ny; m[M_NPP + 17] += zx * nz;
}

/**
 * {@link addMomentSample} with the point and the vector element as vectors.
 * @internal
 */
export const addMomentVectors = (m: SurfaceMoments, p: Vector3, n: Vector3, a: number): void =>
    addMomentSample(m, p.x, p.y, p.z, n.x, n.y, n.z, a);

/**
 * `y += k·x`, entry by entry.
 * @internal
 */
export function axpyMoments(y: SurfaceMoments, k: number, x: SurfaceMoments): SurfaceMoments {
    for (let i = 0; i < MOMENT_COUNT; i++) y[i] += k * x[i];
    return y;
}

/**
 * The face turned over: the vector and volume entries negated, in place.
 * @internal
 */
export function flipMoments(m: SurfaceMoments): SurfaceMoments {
    for (let i = ORIENTED_FROM; i < MOMENT_COUNT; i++) m[i] = -m[i];
    return m;
}

/**
 * One Richardson step, `(4·fine − coarse) / 3`, into `fine`.
 * @internal
 */
export function richardsonMoments(fine: SurfaceMoments, coarse: SurfaceMoments): SurfaceMoments {
    for (let i = 0; i < MOMENT_COUNT; i++) fine[i] = (4 * fine[i] - coarse[i]) / 3;
    return fine;
}

/**
 * `m`, measured about an origin `o`, re-expressed about `o − d` (every
 * sample point `p` becomes `p + d`), in place. Exact: each entry is a
 * polynomial in `p` of degree at most two times a vector or scalar
 * element, and the array holds every lower moment the shift needs.
 * @internal
 */
export function translateMoments(m: SurfaceMoments, d: readonly [number, number, number]): SurfaceMoments {
    if (d[0] === 0 && d[1] === 0 && d[2] === 0) return m;
    const a = m[M_AREA];
    const P = [m[M_AREA_P], m[M_AREA_P + 1], m[M_AREA_P + 2]];
    const V = [m[M_VEC], m[M_VEC + 1], m[M_VEC + 2]];
    const Q = m[M_Q];
    const QP = [m[M_QP], m[M_QP + 1], m[M_QP + 2]];
    const NP = (i: number, k: number): number => m[M_NP + 3 * i + k];
    const old = m.slice();
    const oNP = (i: number, k: number): number => old[M_NP + 3 * i + k];
    const dV = d[0] * V[0] + d[1] * V[1] + d[2] * V[2];
    /** `Σ_k d_k ∬ p_i dA⃗_k` (old). */
    const dNP = [0, 1, 2].map((i) => d[0] * NP(i, 0) + d[1] * NP(i, 1) + d[2] * NP(i, 2));
    for (let i = 0; i < 3; i++) m[M_AREA_P + i] = P[i] + d[i] * a;
    for (let p = 0; p < 6; p++) {
        const [i, j] = PAIRS[p];
        m[M_AREA_PP + p] = old[M_AREA_PP + p] + d[i] * P[j] + d[j] * P[i] + d[i] * d[j] * a;
        // ∬ (p_i + d_i)(p_j + d_j)(q + d·n)
        let dNPP = 0;
        for (let k = 0; k < 3; k++) {
            dNPP += d[k] * (old[M_NPP + 3 * p + k] + d[i] * oNP(j, k) + d[j] * oNP(i, k) + d[i] * d[j] * V[k]);
        }
        m[M_QPP + p] = old[M_QPP + p] + d[i] * QP[j] + d[j] * QP[i] + d[i] * d[j] * Q + dNPP;
        for (let k = 0; k < 3; k++) {
            m[M_NPP + 3 * p + k] = old[M_NPP + 3 * p + k] + d[i] * oNP(j, k) + d[j] * oNP(i, k) + d[i] * d[j] * V[k];
        }
    }
    m[M_Q] = Q + dV;
    for (let i = 0; i < 3; i++) m[M_QP + i] = QP[i] + d[i] * Q + dNP[i] + d[i] * dV;
    for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) m[M_NP + 3 * i + k] = oNP(i, k) + d[i] * V[k];
    return m;
}
