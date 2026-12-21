/**
 * The rank of a small dense matrix, for counting a system's degrees of
 * freedom: variables less the rank of the constraints' Jacobian (the
 * full-rank test of Light and Gossard, "Modification of geometric models
 * through variational geometry", Computer-Aided Design 14(4), 1982).
 *
 * @module
 */
import { PARAM_RESOLUTION } from '../math/tolerances/basis';

/**
 * Rank of a dense row-major matrix, by Gaussian elimination with partial
 * pivoting; a pivot under {@link PARAM_RESOLUTION} counts as zero.
 * Overwrites `m`.
 * @internal
 */
export function denseRank(m: Float64Array, rows: number, cols: number): number {
    let rank = 0;
    for (let col = 0; col < cols && rank < rows; col++) {
        let pivot = rank;
        for (let r = rank + 1; r < rows; r++) if (Math.abs(m[r * cols + col]) > Math.abs(m[pivot * cols + col])) pivot = r;
        if (Math.abs(m[pivot * cols + col]) < PARAM_RESOLUTION) continue;
        if (pivot !== rank) {
            for (let k = 0; k < cols; k++) {
                const t = m[rank * cols + k];
                m[rank * cols + k] = m[pivot * cols + k];
                m[pivot * cols + k] = t;
            }
        }
        for (let r = rank + 1; r < rows; r++) {
            const f = m[r * cols + col] / m[rank * cols + col];
            if (f === 0) continue;
            for (let k = col; k < cols; k++) m[r * cols + k] -= f * m[rank * cols + k];
        }
        rank++;
    }
    return rank;
}
