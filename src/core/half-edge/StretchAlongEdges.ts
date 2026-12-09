/**
 * Whether an imprint stretch lies along its face's boundary
 * (`Imprint.ts`, where a stretch along the boundary is not a cut).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';

/** The start of `h` (a loop edge has its twin, as `Imprint.ts` reads it). */
const originOf = (h: HalfEdge) => h.twin!.vertex;

/** Do two edges share an end? */
function meet(h: HalfEdge, g: HalfEdge): boolean {
    const ends = [h.vertex, originOf(h)];
    return ends.includes(g.vertex) || ends.includes(originOf(g));
}

/**
 * Does the stretch from `ends[0]` to `ends[1]` through `mid` lie along
 * `edges`: one of them holds `mid` (`nearMid`), and each end lies on that
 * edge or on one meeting it (`holds`)? `mid` alone is not enough on a face
 * narrower than two bands, where it is near both long sides of a stretch
 * that crosses the face from one to the other (verb soak seed 3,
 * 2026-11-28: a cut across a wall's 2e-6 end, at a weld of 1e-6, was
 * skipped on the wall and kept on the solid it crosses,
 * `imprint:unpartnered`).
 * @internal
 */
export function stretchAlongEdges(
    edges: readonly HalfEdge[],
    mid: Vector3,
    ends: readonly Vector3[],
    nearMid: (h: HalfEdge, p: Vector3) => boolean,
    holds: (h: HalfEdge, p: Vector3) => boolean,
): boolean {
    for (const h of edges) {
        if (!nearMid(h, mid)) continue;
        if (ends.every((p) => holds(h, p) || edges.some((g) => g !== h && meet(h, g) && holds(g, p)))) return true;
    }
    return false;
}
