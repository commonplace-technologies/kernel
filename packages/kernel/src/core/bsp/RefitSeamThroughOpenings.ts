/**
 * ADR-026 §G — the re-fit's seam for a closed band whose
 * openings leave no ruling clear from rim to rim (two staggered rows of
 * windows: every ruling crosses an opening of one row or the other).
 *
 * The re-fit opens a closed band along a ruling of its facets, from one
 * rim to the other. When every ruling meets an opening, the seam runs
 * THROUGH openings instead, as the tessellator's does
 * (`ClosedBandSeam.resolveSeamThroughRings`): along a ruling from the rim
 * to an opening's rim, across the opening to the vertex of its rim on the
 * same ruling, and on, to the other rim. Traced with the seam, the band's
 * outer loop takes in each opening it crosses, so in `(u, v)` it is the
 * unit square with a bite out of each side edge per opening
 * (`SeamBite.seamBittenDomain`).
 *
 * The ruling chosen is the one furthest, across each opening it crosses,
 * from that opening's sides, and from every other opening.
 * @internal
 */
import type { HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';

/**
 * One step along the ruling `u0` from where `into` arrives, inside the region; `null` at the region's edge.
 * @internal
 */
export type RulingStep = (into: HalfEdge, u0: number, visited: Set<Vertex>) => HalfEdge | null;

/**
 * A seam through openings: its half-edges rim to rim (the spans across openings left out), its ruling, its clearance.
 * @internal
 */
export interface SeamThroughOpenings {
    u: number;
    path: HalfEdge[];
    score: number;
}

/**
 * The seam from `from` to `to` (the two wrapping loops) along one ruling,
 * crossing openings among `holes`; `null` when no ruling reaches across.
 * `rawU` reads a vertex's ruling, `same` whether two rulings are one, and
 * `circ` their distance round the band.
 * @internal
 */
export function seamThroughOpenings(
    from: readonly HalfEdge[],
    to: readonly HalfEdge[],
    holes: ReadonlyArray<readonly HalfEdge[]>,
    rawU: (v: Vertex) => number,
    same: (a: number, b: number) => boolean,
    circ: (a: number, b: number) => number,
    step: RulingStep,
    cap: number,
): SeamThroughOpenings | null {
    const holeOf = new Map<Vertex, number>();
    holes.forEach((loop, i) => { for (const h of loop) holeOf.set(h.vertex, i); });
    const target = new Set(to.map((h) => h.vertex));
    // Each opening's extent either side of a ruling `u0`.
    const signed = (u: number, u0: number) => { let d = u - u0; d -= Math.round(d); return d; };
    const clearance = (i: number, u0: number) => {
        let lo = Infinity, hi = -Infinity;
        for (const h of holes[i]) { const d = signed(rawU(h.vertex), u0); lo = Math.min(lo, d); hi = Math.max(hi, d); }
        return Math.min(-lo, hi);
    };
    let best: SeamThroughOpenings | null = null;
    for (const start of from) {
        const u0 = rawU(start.vertex);
        const path: HalfEdge[] = [];
        const visited = new Set<Vertex>([start.vertex]);
        const crossed = new Set<number>();
        let into: HalfEdge = start;
        let reached = false;
        for (let k = 0; k <= cap && !reached; k++) {
            const next = step(into, u0, visited);
            if (!next) break;
            path.push(next);
            visited.add(next.vertex);
            into = next;
            if (target.has(next.vertex)) { reached = true; break; }
            const hole = holeOf.get(next.vertex);
            if (hole === undefined) continue;
            if (crossed.has(hole)) break;
            crossed.add(hole);
            // Across the opening: its rim's other vertex on this ruling.
            const exit = holes[hole].find((h) => h.vertex !== next.vertex && !visited.has(h.vertex) && same(rawU(h.vertex), u0));
            if (!exit) break;
            visited.add(exit.vertex);
            into = exit;
        }
        if (!reached || crossed.size === 0) continue;
        let score = Infinity;
        holes.forEach((loop, i) => {
            if (crossed.has(i)) score = Math.min(score, clearance(i, u0));
            else for (const h of loop) score = Math.min(score, circ(rawU(h.vertex), u0));
        });
        if (!best || score > best.score) best = { u: u0, path, score };
    }
    return best;
}
