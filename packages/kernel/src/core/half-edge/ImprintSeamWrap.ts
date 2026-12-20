/**
 * Whether an imprint stretch crosses a closed band's seam ruling, read on
 * the band's rails (`Imprint.ts`, step 2 of planning a curve).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { type RailPairValue, projectToRailPair, railPairPoint } from '../math/RailPairSurface';

/**
 * Does the stretch `[t0, t1]` cross a closed band's seam (its `u` jumps a whole turn)?
 * A jump with every sample from it to the stretch's end within `tol` of
 * the seam ruling is the stretch ending on the seam, read a hair past it
 * (fuzz hunt 2af00a2824: a box's side plane met the cylinder's wall 3e-7
 * across the seam, where the box's top lay along the seam ruling), not a
 * crossing.
 * @internal
 */
export function wrapsSeam(rails: RailPairValue, at: (t: number) => Vector3, t0: number, t1: number, tol = 0): boolean {
    const N = 16;
    const tOf = (dir: number, k: number) => t0 + (t1 - t0) * (0.5 + (dir * k) / N);
    // Walked out from the middle both ways, each sample read next to the
    // one before it: a stretch that ENDS on the seam ruling (cut there,
    // ADR-026 4c-X) reads its end on its own side, where a walk from the
    // end could start on either.
    const mid = projectToRailPair(rails, at(t0 + (t1 - t0) * 0.5));
    for (const dir of [1, -1]) {
        let prev: { u: number; v: number } = { u: mid.u, v: mid.v };
        for (let k = 1; k <= N / 2; k++) {
            const q = projectToRailPair(rails, at(tOf(dir, k)), prev);
            if (Math.abs(q.u - prev.u) > 0.5) return !endsOnSeam(rails, at, (j) => tOf(dir, j), k, N / 2, prev.u > 0.5 ? 1 : 0, tol);
            prev = { u: q.u, v: q.v };
        }
    }
    return false;
}

/** Whether the samples `k..last` (at `tOf(j)`) all lie within `tol` of the seam ruling at `u = seamU`. */
function endsOnSeam(rails: RailPairValue, at: (t: number) => Vector3, tOf: (j: number) => number, k: number, last: number, seamU: number, tol: number): boolean {
    if (!(tol > 0)) return false;
    for (let j = k; j <= last; j++) {
        const p = at(tOf(j));
        const q = projectToRailPair(rails, p);
        if (p.distanceTo(railPairPoint(rails, seamU, q.v)) > tol) return false;
    }
    return true;
}
