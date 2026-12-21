/**
 * Rotations as row-major 3×3 matrices, for the rigid fold solver
 * (`RigidFoldSolver`): from an axis and an angle, their product, and back
 * to a rotation vector.
 *
 * @module
 */
import { hypot3 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * `out` = the rotation by `angle` about the unit vector at `axis[o..o+2]` (Rodrigues), row-major.
 * @internal
 */
export function rotation(axis: Float64Array, o: number, angle: number, out: Float64Array): void {
    const x = axis[o], y = axis[o + 1], z = axis[o + 2];
    const c = libm.cos(angle), s = libm.sin(angle), k = 1 - c;
    out[0] = c + x * x * k; out[1] = x * y * k - z * s; out[2] = x * z * k + y * s;
    out[3] = y * x * k + z * s; out[4] = c + y * y * k; out[5] = y * z * k - x * s;
    out[6] = z * x * k - y * s; out[7] = z * y * k + x * s; out[8] = c + z * z * k;
}

/**
 * `out = a b` for row-major 3×3 matrices.
 * @internal
 */
export function multiply(a: Float64Array, b: Float64Array, out: Float64Array): void {
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
            out[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
        }
    }
}

/**
 * The rotation vector `θ·axis` of the rotation `m` (row-major 3×3), into
 * `out`: the log map, `θ` in `[0, π]` from the trace and the skew part
 * together, and near `θ = π` (where the skew part vanishes) the axis from
 * the symmetric part `(M + I)/2 = a·aᵀ`.
 * @internal
 */
export function rotationVector(m: Float64Array, out: Float64Array): void {
    const sx = (m[7] - m[5]) / 2, sy = (m[2] - m[6]) / 2, sz = (m[3] - m[1]) / 2;
    const sin = hypot3(sx, sy, sz);
    const cos = Math.max(-1, Math.min(1, (m[0] + m[4] + m[8] - 1) / 2));
    const theta = libm.atan2(sin, cos);
    if (cos > 0 || sin > Math.SQRT1_2) {
        // Away from a half turn: the skew part's direction is the axis.
        const k = sin > 0 ? theta / sin : 1;
        out[0] = sx * k; out[1] = sy * k; out[2] = sz * k;
        return;
    }
    // Near a half turn: the column of (M + I)/2 with the largest norm is
    // the axis times one of its components; the skew part, while it is
    // not lost, says which way it points.
    let best = 0, bestNorm = -1;
    for (let c = 0; c < 3; c++) {
        const x = (m[c] + (c === 0 ? 1 : 0)) / 2, y = (m[3 + c] + (c === 1 ? 1 : 0)) / 2, z = (m[6 + c] + (c === 2 ? 1 : 0)) / 2;
        const norm = hypot3(x, y, z);
        if (norm > bestNorm) { bestNorm = norm; best = c; }
    }
    let ax = (m[best] + (best === 0 ? 1 : 0)) / 2, ay = (m[3 + best] + (best === 1 ? 1 : 0)) / 2, az = (m[6 + best] + (best === 2 ? 1 : 0)) / 2;
    const len = hypot3(ax, ay, az);
    ax /= len; ay /= len; az /= len;
    if (ax * sx + ay * sy + az * sz < 0) { ax = -ax; ay = -ay; az = -az; }
    out[0] = ax * theta; out[1] = ay * theta; out[2] = az * theta;
}
