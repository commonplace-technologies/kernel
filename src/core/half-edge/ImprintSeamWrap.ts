/**
 * Whether an imprint stretch crosses a closed band's seam ruling, read on
 * the band's rails (`Imprint.ts`, step 2 of planning a curve).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { type RailPairValue, projectToRailPair } from '../math/RailPairSurface';

/**
 * Does the stretch `[t0, t1]` cross a closed band's seam (its `u` jumps a whole turn)?
 * @internal
 */
export function wrapsSeam(rails: RailPairValue, at: (t: number) => Vector3, t0: number, t1: number): boolean {
    const N = 16;
    // Walked out from the middle both ways, each sample read next to the
    // one before it: a stretch that ENDS on the seam ruling (cut there,
    // ADR-026 4c-X) reads its end on its own side, where a walk from the
    // end could start on either.
    const mid = projectToRailPair(rails, at(t0 + (t1 - t0) * 0.5));
    for (const dir of [1, -1]) {
        let prev: { u: number; v: number } = { u: mid.u, v: mid.v };
        for (let k = 1; k <= N / 2; k++) {
            const q = projectToRailPair(rails, at(t0 + (t1 - t0) * (0.5 + (dir * k) / N)), prev);
            if (Math.abs(q.u - prev.u) > 0.5) return true;
            prev = { u: q.u, v: q.v };
        }
    }
    return false;
}
