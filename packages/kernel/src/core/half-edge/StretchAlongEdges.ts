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

/**
 * Where `p` lies along `loop`: the length run from the loop's first edge
 * to the foot of `p` on the edge nearest it, how far `p` is off that
 * edge, and the loop's length, each edge measured as its chord.
 */
function runTo(loop: readonly HalfEdge[], p: Vector3): { s: number; off: number; total: number } {
    let at = 0, best = { s: 0, off: Infinity };
    for (const h of loop) {
        const a = originOf(h).position, b = h.vertex.position;
        const len = a.distanceTo(b);
        const t = len > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(b.clone().sub(a)) / (len * len))) : 0;
        const off = p.distanceTo(a.clone().lerp(b, t));
        if (off < best.off) best = { s: at + t * len, off };
        at += len;
    }
    return { ...best, total: at };
}

/**
 * Does the stretch `at(0)` to `at(1)` cross its face rather than run along
 * its boundary: on a loop both its ends lie on within `band`, is the way
 * round the loop between their feet more than twice the stretch's length
 * and the band? A stretch across a sliver near its apex lies within the
 * band of both long sides all the way, so every test of nearness reads it
 * as along, yet it leaves one side for the other (Thingi10K 61201: a fan
 * of sliver triangles cut 0.008 to 0.015 from their apex, 4e-5 to 8e-5
 * wide there, at a band of 4.5e-5). The way round is the chord length of
 * the loop's edges.
 * @internal
 */
export function stretchCrossesFace(loops: readonly (readonly HalfEdge[])[], at: (k: number) => Vector3, band: number): boolean {
    let length = 0;
    for (let k = 1; k <= 8; k++) length += at((k - 1) / 8).distanceTo(at(k / 8));
    let way = Infinity;
    for (const loop of loops) {
        const a = runTo(loop, at(0)), b = runTo(loop, at(1));
        if (a.off > band || b.off > band) continue;
        const d = Math.abs(a.s - b.s);
        way = Math.min(way, d, a.total - d);
    }
    return way < Infinity && way > 2 * (length + band);
}
