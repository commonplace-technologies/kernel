import type { Matrix4 } from './linear';

/**
 * A bound on the factor by which the linear part `L` of `m` stretches a
 * length: the square root of the largest row sum of `|LᵀL|`, which bounds
 * its largest eigenvalue (Gershgorin). Exact for a rigid motion (1), a
 * uniform scale by `s` (`s`) and a stretch along a world axis; above the
 * true stretch otherwise, never below it, so a scaled tube still covers.
 * @internal
 */
export function largestStretch(m: Matrix4): number {
    const e = m.elements;
    const dot = (i: number, j: number) => Math.abs(e[i] * e[j] + e[i + 1] * e[j + 1] + e[i + 2] * e[j + 2]);
    return Math.sqrt(Math.max(
        dot(0, 0) + dot(0, 4) + dot(0, 8),
        dot(4, 0) + dot(4, 4) + dot(4, 8),
        dot(8, 0) + dot(8, 4) + dot(8, 8),
    ));
}
