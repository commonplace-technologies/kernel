/**
 * MeshFaceSimple — loop simplicity and its per-face cache.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { collectVertexFans, facesAroundEdge, isRingCorruption } from './RadialRingCore';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';

/**
 * ADR-109 phase 4 — whether `face`'s loop may run both ways along one
 * edge: the seam of a curved face (a closed band's pillar, between rails
 * that are not straight). A `planar` face and a ruled quad between
 * straight rails may not.
 */
function loopMayCarrySeam(face: Face): boolean {
    const s = face.surface;
    if (s.kind === 'planar') return false;
    if (s.kind === 'ruled' && s.railA.curve.type === 'line' && s.railB.curve.type === 'line') return false;
    return true;
}

/**
 * Test whether the half-edge loop starting at `startEdge` is "simple":
 * it closes within {@link loopWalkBound} steps without revisiting a
 * half-edge, and no edge has both halves on it.
 *
 * A non-coplanar 3+ degree corner could corrupt a face
 * loop into a figure-eight: both halves of a face-bounding edge in the
 * same face's outer loop. Validator rule 13 uses this to report it.
 *
 * ADR-109 phase 4 — a face loop is the face's boundary in the data: a
 * slit or bridge is a wire in the vertex rings and in no face loop. So
 * any twin pair on a loop is corruption; the balanced-bracket matcher
 * that let ADR-058 Path Y's threaded slits (and slit chains) through
 * is gone. The one twin pair a loop may carry is a curved face's seam
 * (a closed band's pillar), so every face but a curved one (a
 * `planar` face, a ruled quad between straight rails) is checked for
 * twin pairs. Monogon loops (one closed-curve edge) and digon loops
 * (two edges between the same vertices, not twins) are simple.
 *
 * A "simple" boundary loop is the precondition for every face
 * surface descriptor (`planar`, `ruled`, `developable-bezier`, …).
 *
 * @internal
 */
export function isLoopSimple(mesh: HalfEdgeMesh, startEdge: HalfEdge): boolean {
    const seen = new Set<HalfEdge>();
    let curr = startEdge;
    // Walk bound: the number of half-edges in the mesh (+1). A simple
    // loop can be at most that long, and the `seen` re-entry check
    // already short-circuits any non-closing walk (an earlier change retired
    // the fixed 50-edge cap that mislabeled long simple loops).
    const maxWalk = mesh.loopWalkBound();
    for (let i = 0; i < maxWalk; i++) {
        seen.add(curr);
        if (!curr.next) return false;     // open loop
        curr = curr.next;
        if (curr === startEdge) {
            // A curved face's loop may run both ways along its seam
            // (a cylinder wall's pillar: rail, pillar up, rail, pillar
            // down); a flat face's may not.
            if (startEdge.face && loopMayCarrySeam(startEdge.face)) return true;
            for (const e of seen) if (e.twin && seen.has(e.twin)) return false;
            return true;
        }
        if (seen.has(curr)) return false; // re-entered without closing
    }
    return false; // didn't close within mesh.halfEdges.size + 1 steps
}

/**
 * Lazily-cached simplicity check for a face's outer
 * boundary loop. Reads `face.isSimpleCache`; if null/undefined,
 * recomputes via `isLoopSimple(face.outerLoop)` and stores the
 * result. Returns `true` for faces with a null `outerLoop` (no
 * loop = vacuously simple; rule 2 already catches null-outer-loop).
 *
 * Cache invariants:
 *   - Mutations that affect a face's outer loop call
 *     `invalidateFaceSimpleCache(face)` to set the cache back to null.
 *   - `sortEdgesAtVertex` invalidates every face incident to the
 *     vertex (the locus of the figure-eight corruption).
 *   - Bulk operations (`fromJSON`) create fresh Face objects whose
 *     cache field is naturally undefined.
 *
 * This is the validator-friendly read path; rule 13 in
 * `MeshValidator.ts` consults this method on every face so the
 * O(loop-walk) cost only re-fires after relevant mutations.
 *
 * @internal
 */
export function isFaceOuterLoopSimple(mesh: HalfEdgeMesh, face: Face): boolean {
    if (!face.outerLoop) return true;
    if (face.isSimpleCache === undefined || face.isSimpleCache === null) {
        face.isSimpleCache = mesh.isLoopSimple(face.outerLoop);
    }
    return face.isSimpleCache;
}

/**
 * Clear a face's cached simplicity result, forcing
 * the next `isFaceOuterLoopSimple` call to recompute. Cheap (sets
 * one field to null). Safe to call on any Face, including faces
 * that were never cached.
 *
 * Call this from every mutation point that could change the face's
 * outer-loop topology (the wired `.next`/`.prev` chain or the
 * set of half-edges belonging to the face). The known set is
 * audited in `Face.isSimpleCache`'s doc-comment; the list maps
 * 1:1 to invalidation call sites in this file.
 *
 * @internal
 */
export function invalidateFaceSimpleCache(_mesh: HalfEdgeMesh, face: Face | null | undefined): void {
    if (face) face.isSimpleCache = null;
}

/**
 * Invalidate the simplicity cache for every face that
 * has at least one outgoing half-edge originating at vertex `v`.
 * Used by deletion paths (`killVertex`) whose impact set we can't
 * bound more tightly than "all faces incident to v".
 *
 * Walks the rotation `h = h.twin.next` from `v.halfEdge` (the
 * standard DCEL outgoing-edge circulation; same pattern as
 * `findHalfEdge` and `findCommonFace`). Cost is O(degree(v)) —
 * one step per outgoing edge — rather than the O(E) scan over
 * `this.halfEdges` the prior implementation used.
 *
 * For each outgoing edge `h` we invalidate the cache on both
 * `h.face` and `h.twin.face`: the loop on either side of an
 * incident edge walks through `v`, so both faces' simplicity
 * may be affected by mutations at `v`.
 *
 * If the call site has the edge fan already in hand (e.g.
 * `sortEdgesAtVertex` collects it before this runs), prefer
 * `invalidateFaceSimpleCacheForEdgeFan` to skip the rotation
 * walk entirely.
 */
/** @internal (`MeshKill.ts`) */
export function invalidateFaceSimpleCacheAtVertex(mesh: HalfEdgeMesh, v: Vertex): void {
    if (!v.halfEdge) return;
    // ADR-110 phase 2 — every fan at `v` (D4). The walk is capped at
    // the half-edge count so a corrupted fan cannot loop here; a ring
    // that does not close drops every face's cache instead (a cache
    // dropped needlessly is recomputed, never wrong), since mesh runs
    // inside operations and must not throw.
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, mesh.loopWalkBound(), 'invalidateFaceSimpleCacheAtVertex');
    } catch (e) {
        if (!isRingCorruption(e)) throw e;
        for (const f of mesh.faces.values()) f.isSimpleCache = null;
        return;
    }
    const seen = new Set<Face>();
    for (const fan of fans) invalidateFaceSimpleCacheForEdgeFan(mesh, fan, seen);
}

/**
 * Fan-based variant of `invalidateFaceSimpleCacheAtVertex`
 * for call sites (e.g. `sortEdgesAtVertex`) that already collected
 * the outgoing-edge fan. Avoids re-walking the rotation; pure
 * O(|fan|) over the supplied array, with O(1) work per edge.
 *
 * Each fan entry is an outgoing half-edge from `v`; we invalidate
 * the cache on `h.face` (the face whose loop walks through `v`
 * via this outgoing edge) and `h.twin.face` (the face on the
 * other side of the same edge — its loop also walks through `v`,
 * just in the opposite direction).
 */
/** @internal (`VertexFanSort.ts`) */
export function invalidateFaceSimpleCacheForEdgeFan(_mesh: HalfEdgeMesh, fan: HalfEdge[], seen = new Set<Face>()): void {
    // ADR-110 phase 2: every face on each fan edge (`h.face`, then
    // the faces across: `h.twin.face` on a one-use edge).
    for (const h of fan) {
        for (const f of facesAroundEdge(h)) {
            if (seen.has(f)) continue;
            seen.add(f);
            f.isSimpleCache = null;
        }
    }
}
