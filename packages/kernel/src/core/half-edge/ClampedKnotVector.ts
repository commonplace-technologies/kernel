/**
 * ADR-035 helper: validate a 1D clamped non-decreasing knot vector of
 * length `n + p + 1` for a degree-`p` NURBS with `n + 1` controls.
 *
 * Checks:
 *  - Non-decreasing.
 *  - Multiplicity `p + 1` at the start (`knots[0..p]` all equal).
 *  - Multiplicity `p + 1` at the end (`knots[end - p..end]` all equal).
 *  - Non-degenerate range (`knots[0] !== knots[end]`).
 *
 * Mirrors the math substrate's `validateKnotVector` in
 * `NurbsSurfaceMath.ts` but returns a boolean rather than throwing,
 * for use in `make*` builder rejection paths (return `null` on
 * malformed input rather than propagate the throw).
 *
 * `length` is not checked here — the caller is expected to validate
 * the array's length against `n + p + 1` before invoking this helper.
 * @internal
 */
export function isValidClampedKnotVector(
    knots: readonly number[],
    p: number,
): boolean {
    if (knots.length < 2 * (p + 1)) return false;
    for (let i = 1; i < knots.length; i++) {
        if (!Number.isFinite(knots[i])) return false;
        if (knots[i] < knots[i - 1]) return false;
    }
    if (!Number.isFinite(knots[0])) return false;
    const k0 = knots[0];
    for (let i = 1; i <= p; i++) {
        if (knots[i] !== k0) return false;
    }
    const kEnd = knots[knots.length - 1];
    for (let i = knots.length - p - 1; i < knots.length - 1; i++) {
        if (knots[i] !== kEnd) return false;
    }
    if (k0 === kEnd) return false;
    return true;
}
