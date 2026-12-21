/**
 * Step 3a of `HalfEdgeMesh.deleteEntities` (ADR-109 phase 3): taking the
 * deleted half-edges out of the stored ring of every vertex that survives
 * them. Split out of `HalfEdgeMesh.ts` (file-size entry).
 * @internal
 */
import type { HalfEdge, Vertex } from './HalfEdgeMesh';
import { collectVertexFans, isRingCorruption } from './RadialRingCore';
import { collectVertexRing, removeDeletedFromCycle, removeDeletedFromRing } from './VertexRing';

/**
 * Take every deleted half-edge out of the ring cycles of its surviving
 * ends: the anchor's cycle (`removeDeletedFromRing`), each fan an edge with
 * more than one use joins to it (ADR-110 D4), and the deleted half-edge's
 * own cycle when the vertex holds more than one that no radial ring joins
 * (two fans meeting only at the vertex, ADR-110 ruling 5 as amended
 * 2026-11-25). Run before any pointer is cleared: the walks read the old
 * ring through the deleted members.
 *
 * Returns the vertices whose anchor ring was rebuilt, those whose ring
 * did not close (the caller's fallback), and a surviving member of each
 * other cycle rewritten (step 3c threads their free arrivals).
 * @internal
 */
export function releaseDeletedFromRings(
    edgesToDelete: Iterable<string>,
    halfEdgeOf: (id: string) => HalfEdge | undefined,
    alive: (v: Vertex) => boolean,
    isDeleted: (h: HalfEdge) => boolean,
    bound: number,
): { ringRebuilt: Set<Vertex>; ringFallback: Set<Vertex>; extraFanStarts: HalfEdge[] } {
    const ringRebuilt = new Set<Vertex>();
    const ringFallback = new Set<Vertex>();
    const extraFanStarts: HalfEdge[] = [];
    // The members of every cycle rewritten (or read), so a deleted
    // half-edge on another cycle of its vertex is found.
    const cycled = new Set<HalfEdge>();
    const keepsMember = (m: HalfEdge): boolean => !isDeleted(m) && !!m.twin && !isDeleted(m.twin);
    for (const heId of edgesToDelete) {
        const he = halfEdgeOf(heId);
        if (!he) continue;
        for (const v of [he.twin ? he.twin.vertex : null, he.vertex]) {
            if (!v || !alive(v)) continue;
            if (!ringRebuilt.has(v) && !ringFallback.has(v)) {
                let fans: HalfEdge[][] = [];
                try {
                    fans = collectVertexFans(v, bound, 'deleteEntities');
                } catch (e) {
                    if (!isRingCorruption(e)) throw e;
                }
                for (const fan of fans) for (const m of fan) cycled.add(m);
                for (const fan of fans.slice(1)) {
                    removeDeletedFromCycle(fan, isDeleted);
                    const kept = fan.find(keepsMember);
                    if (kept) extraFanStarts.push(kept);
                }
                if (removeDeletedFromRing(v, isDeleted, bound)) ringRebuilt.add(v);
                else ringFallback.add(v);
            }
            if (ringFallback.has(v)) continue;
            const out = he.twin?.vertex === v ? he : he.vertex === v ? he.twin : null;
            if (!out || cycled.has(out)) continue;
            let cycle: HalfEdge[];
            try {
                cycle = collectVertexRing(v, bound, 'deleteEntities', out);
            } catch (e) {
                if (!isRingCorruption(e)) throw e;
                continue;
            }
            for (const m of cycle) cycled.add(m);
            removeDeletedFromCycle(cycle, isDeleted);
            const kept = cycle.find(keepsMember);
            if (kept) extraFanStarts.push(kept);
        }
    }
    return { ringRebuilt, ringFallback, extraFanStarts };
}
