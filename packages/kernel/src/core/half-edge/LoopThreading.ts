/**
 * Would giving a face to a candidate loop found through detached wires
 * thread that loop into another face's corner? Face detection threads such
 * a loop from the stored vertex rings (`threadVertexFromRing`): at each of
 * its vertices, a half-edge arriving there continues along the next
 * threaded member of the ring. Where the loop's two wires sit in a sector
 * of a face already there (two lines leaving a solid's corner, which the
 * vertex sort filed between two of the corner's faces), that face's loop
 * then steps onto the new face's outside, and the new face's outside onto
 * that face: both loops are broken (fuzz hunt bucket fbecf17b68, a loop of
 * lines and a Bézier closed through a box's top corner).
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing } from './VertexRingWalk';
import { isDetachedWire, threadVertexFromRing } from './VertexRing';

/**
 * Whether threading `loop` (to be given one new face) from the rings
 * would link a half-edge to a successor on another face: at a vertex of
 * the loop, a ring member next to one of the loop's halves (skipping the
 * detached wires the threading skips) bounds a different face than the
 * one the link would put it in. Only links the new loop makes are read.
 * @internal
 */
export function loopThreadsIntoOtherFaces(loop: readonly HalfEdge[], bound: number): boolean {
    const inLoop = new Set<HalfEdge>(loop);
    // The face each half-edge will bound: the loop's own, or what it bounds now.
    const NEW = {};
    const faceAfter = (h: HalfEdge): unknown => (inLoop.has(h) ? NEW : h.face);
    const live = (h: HalfEdge): boolean => inLoop.has(h) || (h.twin !== null && inLoop.has(h.twin)) || !isDetachedWire(h);
    const seen = new Set<Vertex>();
    for (const e of loop) {
        const v = e.vertex;
        if (seen.has(v)) continue;
        seen.add(v);
        const ring = collectVertexRing(v, bound, 'loopThreadsIntoOtherFaces', e.twin).filter(live);
        if (ring.length < 2) continue;
        for (let i = 0; i < ring.length; i++) {
            const x = ring[i];
            const s = ring[(i + 1) % ring.length];
            // `x.twin` arrives at `v` and goes on along `s`.
            const touches = inLoop.has(x.twin!) || inLoop.has(s) || inLoop.has(x) || (s.twin !== null && inLoop.has(s.twin));
            if (touches && faceAfter(x.twin!) !== faceAfter(s)) return true;
        }
    }
    return false;
}

/**
 * ADR-109 phase 4 — write the threading through every vertex of `loop`
 * from the stored ring, leaving the ring as it is
 * (`threadVertexFromRing`; of a corner's fans, the loop's). Called once a loop found through detached
 * wires has been given a face: its half-edges are no longer detached and
 * must be in `.next` chains (the face's loop, and the boundary on the
 * other side). O(Σ degree).
 * @internal
 */
export function threadLoopFromRing(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): void {
    const bound = mesh.loopWalkBound();
    const seen = new Set<Vertex>();
    for (const e of loop) {
        if (seen.has(e.vertex)) continue;
        seen.add(e.vertex);
        threadVertexFromRing(e.vertex, bound, 'detectFace', e.twin);
    }
}

/**
 * Give the half-edges of `loop` to `face`, and thread the loop when it was
 * found through detached wires, which are in no `.next` chain
 * ({@link threadLoopFromRing}). What is detached is read before the labels
 * change it.
 * @internal
 */
export function takeLoop(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], face: Face): void {
    const wasDetached = loop.some(isDetachedWire);
    for (const e of loop) e.face = face;
    if (wasDetached) threadLoopFromRing(mesh, loop);
}
