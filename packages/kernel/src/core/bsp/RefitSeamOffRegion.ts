/**
 * ADR-026 §G — where the re-fit puts `u = 0` on a closed band for a
 * region that does not run round it (its loops wind zero times) but
 * whose loops cross the band's own seam.
 *
 * The seam must be a ruling no loop crosses, or a loop read in `(u, v)`
 * jumps a whole turn there and the face describes another part of the
 * band (the region's complement: a re-fit that validates but encloses
 * the wrong volume). Two kinds of ruling qualify:
 *
 * - one in a stretch of rulings the region does not reach (the widest
 *   gap between its vertices' rulings, as long as no edge spans it);
 * - the ruling through a vertex where the region touches itself (a cut
 *   that reaches one rim at one point, such as a notch whose tip sits on
 *   a box's edge: the region covers every ruling but is pinched there).
 *
 * The first that no loop crosses is taken; `null` when none.
 * @internal
 */
import type { Vertex } from '../half-edge/HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';

/** Distance between two rulings round a closed band. */
function circ(a: number, b: number): number {
    const d = Math.abs(a - b) % 1;
    return Math.min(d, 1 - d);
}

/**
 * The ruling to re-origin a closed band's rails at, so that no loop of
 * the region crosses `u = 0`; `null` when every candidate is crossed.
 * `rawU` reads a vertex's ruling on the band as it stands.
 * @internal
 */
export function seamOffRegion(loops: ReadonlyArray<readonly Vertex[]>, rawU: (v: Vertex) => number): number | null {
    const us: number[] = [];
    for (const loop of loops) for (const v of loop) us.push(rawU(v));
    const sorted = us.sort((a, b) => a - b);
    const candidates: number[] = [];
    let gap = sorted[0] + 1 - sorted[sorted.length - 1];
    let mid = (sorted[sorted.length - 1] + sorted[0] + 1) / 2;
    for (let i = 0; i + 1 < sorted.length; i++) {
        if (sorted[i + 1] - sorted[i] > gap) {
            gap = sorted[i + 1] - sorted[i];
            mid = (sorted[i + 1] + sorted[i]) / 2;
        }
    }
    if (gap >= TOLERANCES.refitSeamClearance) candidates.push(mid - Math.floor(mid));
    const seen = new Set<Vertex>();
    for (const loop of loops) {
        for (const v of loop) {
            if (seen.has(v)) candidates.push(rawU(v));
            seen.add(v);
        }
    }
    const crossed = (seam: number): boolean => loops.some((loop) => loop.some((v, i) => {
        const w = loop[(i + 1) % loop.length];
        const [a, b] = [rawU(v), rawU(w)];
        // A vertex on the seam is at either end of the domain.
        if (circ(a, seam) <= TOLERANCES.refitSameRuling || circ(b, seam) <= TOLERANCES.refitSameRuling) return false;
        const shift = (u: number): number => u - seam - Math.floor(u - seam);
        return Math.abs(shift(a) - shift(b)) > 0.5;
    }));
    return candidates.find((seam) => !crossed(seam)) ?? null;
}
