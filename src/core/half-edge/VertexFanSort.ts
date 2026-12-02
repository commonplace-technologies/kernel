/**
 * VertexFanSort — the vertex sort's entry points: sorting a vertex's ring (or one fan of it) and splicing a new edge pair into it.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { editLane } from './EditLane';
import { NonManifoldRejection } from './NonManifoldRejection';
import { collectVertexFans, edgeStoresRadialRing, requireRadialEdgeOps } from './RadialRingCore';
import { collectVertexRing, isDetachedWire, VertexRingCorruption, writeFanOrder } from './VertexRing';
import type { Face, HalfEdgeMesh, Vertex, HalfEdge } from './HalfEdgeMesh';
import { sectorCycleSortAndRelink } from './SectorCycleSort';
import type { AddedEdge } from './OpenFanSort';
import { invalidateFaceSimpleCacheForEdgeFan } from './MeshFaceSimple';

/**
 * Re-sort the rotation ring around `v` based on the current set of
 * surviving outgoing half-edges.
 *
 * `deleteEntities` patches face-cycle `.next`/`.prev` for the
 * remaining half-edges around the deletion site, but it doesn't
 * re-sort the vertex rotation as a whole. Tools that perform local
 * topology surgery (e.g. the fillet tool's wing-trim path) need to
 * call this on each affected vertex after the deletion so that
 * `findHalfEdge` and other rotation-walking queries stay
 * navigable.
 *
 * Bails silently when the vertex has fewer than 2 outgoing edges
 * (nothing to sort), and updates `v.halfEdge` to a surviving edge
 * if its current pointer was deleted.
 *
 * @internal
 */
export function relinkVertexRotation(mesh: HalfEdgeMesh, v: Vertex): void {
    // ADR-109 phase 3 — the set to sort is the stored ring at `v`.
    // `deleteEntities` takes deleted half-edges out of the ring and
    // keeps `v.halfEdge` on a survivor, so neither the anchor search
    // nor the sort needs to scan every half-edge any more. An anchor
    // that is not in the mesh, or a ring that does not close, is
    // corruption and throws `VertexRingCorruption`.
    if (v.halfEdge && !mesh.halfEdges.has(v.halfEdge.id)) {
        throw new VertexRingCorruption('relinkVertexRotation', v.id, 'stale-anchor', `half-edge ${v.halfEdge.id}`);
    }
    // Re-sort the rotation from the current set of outgoing edges.
    // sortEdgesAtVertex sorts them and rewires next/prev, exactly
    // what we need post-deletion (no insertion of new edges).
    sortEdgesAtVertex(mesh, v, collectVertexRing(v, mesh.loopWalkBound(), 'relinkVertexRotation'));
}

/**
 * ADR-109 phase 4 — re-sort the ring at `v` from scratch: its members
 * are found by scanning every half-edge (not by walking a ring that
 * may not be one), and ordered by the vertex sort, which writes the
 * ring and the threading through `v`. For the load migration of an
 * older document, whose threading through a Path Y slit web is not a
 * rotation of its vertices. O(H).
 *
 * @internal
 */
export function resortVertexRingByScan(mesh: HalfEdgeMesh, v: Vertex): void {
    const edges: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) if (h.twin && h.twin.vertex === v) edges.push(h);
    if (edges.length === 0) { v.halfEdge = null; return; }
    for (let i = 0; i < edges.length; i++) edges[i].rotationNext = edges[(i + 1) % edges.length];
    if (!v.halfEdge || !edges.includes(v.halfEdge)) v.halfEdge = edges[0];
    sortEdgesAtVertex(mesh, v, edges);
}

/**
 * ADR-110 phase 3 — sort one fan of `v` (`edges`, outgoing half-edges
 * that are one cycle of the ring once sorted): the vertex sort writes
 * that fan's ring and the threading through it, and leaves every other
 * fan of `v` as it is. For a vertex with more than one fan (D4), where
 * the sort must be handed one. Keeps `v.halfEdge` when it is still a
 * threaded half-edge leaving `v` outside `edges`.
 *
 * @internal
 */
export function resortFan(mesh: HalfEdgeMesh, v: Vertex, edges: HalfEdge[]): void {
    if (edges.length === 0) return;
    const anchor = v.halfEdge;
    for (let i = 0; i < edges.length; i++) edges[i].rotationNext = edges[(i + 1) % edges.length];
    sortEdgesAtVertex(mesh, v, edges);
    if (anchor && !edges.includes(anchor) && mesh.halfEdges.get(anchor.id) === anchor
        && anchor.twin?.vertex === v && !isDetachedWire(anchor)) {
        v.halfEdge = anchor;
    }
}

/**
 * ADR-034 Phase 2 — pre-flight gate for `filletEdgePair` surgery.
 *
 * The fillet's `trimFilletWings` step deletes the wing-twin pair
 * adjacent to each operand edge at the corner vertex. On a free
 * 2D sketch face, every wing-twin's `twin.face === null`, so the
 * deletion is harmless. On a **closed shell**, the wing-twins
 * belong to wall faces — deleting them leaves the wall faces'
 * outer loops referencing deleted half-edges, which trips
 * `validateMesh`'s rule-3 ("face X: half-edge Y in loop has
 * face=Z instead of X") on every subsequent mutation that walks
 * those loops.
 *
 * Callers (the fillet tool's commit, the L2 fillet fuzz op)
 * invoke this method BEFORE running the surgery. On rejection
 * the method throws {@link NonManifoldRejection}; the caller
 * must not mutate the mesh further. On `ok` the caller proceeds
 * with the canonical split-edge × 2 + makeArcEdge + wing-delete
 * sequence.
 *
 * The limitation regression
 * `filletedgepair-dangling-loop-cleanup-on-closed-shell-faces.test.ts`
 * exercises this method directly — it asserts the throw fires before any
 * mutation reaches the wing-delete step.
 *
 * @internal
 */
export function assertFilletEdgePair(mesh: HalfEdgeMesh, edgeA: HalfEdge, edgeB: HalfEdge): void {
    const result = editLane().checkManifoldInput(mesh, {
        kind: 'fillet-edge-pair',
        edgeA,
        edgeB,
    });
    if (!result.ok) throw new NonManifoldRejection(result);
}

/**
 * Inserts the new edge pair (hOut, hIn) into the rotation around vertex v.
 * hOut starts at v. hIn ends at v.
 *
 * @internal Non-`private` so the curved-surface builder family
 * (`CurvedSurfaceBuilders.ts`) can splice
 * freshly-minted edge pairs into vertex rotations with the exact
 * pre-extraction call sequence. Not public kernel API.
 *
 * `host`: the face the new edge is made in (a face split's chord), for
 * the sort to place it in that face's sector where it lies in more than
 * one face's wedge at `v`.
 */
export function linkEdgePairAtVertex(mesh: HalfEdgeMesh, v: Vertex, hOut: HalfEdge, hIn: HalfEdge, detach = false, host?: Face) {
    // ADR-109 phase 3 — the fan to sort is the stored ring at `v`
    // (the ring as it stood before mesh edge, which the pre-splice
    // below does not touch) plus `hOut`, last: the order the threaded
    // walk from `v.halfEdge` visits after the pre-splice. Collected
    // before the pre-splice, so a caller that has already relinked
    // `.next` at `v` (the shell builders that wire a face loop first)
    // does not change it. Replaces the threaded walk and its
    // full-scan fallback.
    let fan = collectVertexRing(v, mesh.loopWalkBound(), 'linkEdgePairAtVertex');
    // ADR-110 D4 — at a vertex with more than one fan, the new edge
    // joins the fan whose face sector it leaves through (else the
    // anchor's), and only that fan is sorted.
    const keepAnchor = v.halfEdge;
    let otherFan = false;
    if (fan.some((e) => edgeStoresRadialRing(e))) {
        const fans = collectVertexFans(v, mesh.loopWalkBound(), 'linkEdgePairAtVertex');
        if (fans.length > 1) {
            const i = requireRadialEdgeOps('linkEdgePairAtVertex').fanForDirection(mesh, v, fans, hOut);
            if (i > 0) { fan = [...fans[i]]; otherFan = true; }
        }
    }
    // ADR-109 phase 4 — the detached wires already at `v` (and the new
    // edge, when it is one). They are in the ring and threaded into
    // nothing, so the pre-splice below avoids them.
    const detached = new Set<HalfEdge>();
    for (const e of fan) if (isDetachedWire(e)) detached.add(e);
    if (!fan.includes(hOut)) fan.push(hOut);
    if (detach) detached.add(hOut);
    if (!v.halfEdge) v.halfEdge = hOut;
    if (!detach) {
        // Temporarily splice into the threading at a threaded anchor
        // (the old fast path's provisional position; the sort relinks
        // every pointer it touches). With no threaded edge at `v`
        // yet, the new edge closes on itself (the tip of a wire).
        const anchor = !otherFan && !detached.has(v.halfEdge) && v.halfEdge !== hOut
            ? v.halfEdge
            : fan.find((e) => e !== hOut && !detached.has(e)) ?? null;
        if (!anchor) {
            hIn.next = hOut;
            hOut.prev = hIn;
        } else {
            const existingOut = anchor;
            const existingIn = existingOut.prev!;

            existingIn.next = hOut;
            hOut.prev = existingIn;

            hIn.next = existingOut;
            existingOut.prev = hIn;
        }
    }

    // Sort edges geometrically to ensure correct topology.
    sortEdgesAtVertex(mesh, v, fan, detached, host ? { edge: hOut, face: host } : undefined);
    if (otherFan && keepAnchor && mesh.halfEdges.get(keepAnchor.id) === keepAnchor) v.halfEdge = keepAnchor;
}

/**
 * Sorts all outgoing half-edges around a vertex into a cyclic
 * order consistent with the existing face loops, and relinks each
 * face-bound half-edge's `next` / `prev` pointers so the surrounding
 * face sectors stay valid.
 *
 * **Invariant (ADR-053).** At any vertex `v` with at least one
 * face-bound outgoing edge, the cyclic order of `v`'s outgoing
 * edges is fully determined by the existing face loops. The
 * tangent-plane angular sort is consulted only for placing
 * wire-only edges within their sectors, and never for ordering
 * face-bound edges. Mid-construction states where face loops are
 * transiently inconsistent fall back to the legacy tangent-plane
 * sort.
 *
 * See ADR-053.
 *
 * @param v - The vertex whose edge fan to sort.
 * @param edges - Every outgoing half-edge of `v`: the stored ring
 *   (plus the edge being added, from `linkEdgePairAtVertex`). Sorted
 *   in place.
 * @param added - The edge being added and the face it is made in (from
 *   `linkEdgePairAtVertex`); every other wire is in the stored ring.
 *
 * @internal
 */
export function sortEdgesAtVertex(mesh: HalfEdgeMesh, v: Vertex, edges: HalfEdge[], detachedIn?: ReadonlySet<HalfEdge>, added?: AddedEdge) {
    // ADR-109 phase 4 — the detached wires in the fan: ordered with
    // the rest, threaded into nothing (see `writeFanOrder`).
    const detached = detachedIn ?? new Set(edges.filter(isDetachedWire));
    // Step 1: the fan. ADR-109 phase 3 — the callers read it from
    // the stored ring (`collectVertexRing`), which throws on a ring
    // that does not close. Before phase 3 this step walked the
    // threaded rotation `h → h.twin.next` and fell back
    // to scanning every half-edge of the mesh whenever that walk did
    // not close or missed the edge being added: the threading at
    // `v` is relinked by the operation that calls the sort (the
    // pre-splice, a shell builder's face loop, a deletion), so it
    // could not be trusted here. The stored ring is written only
    // once an operation has finished, so it can.

    // sortEdgesAtVertex rewires next/prev on every
    // face whose loop walks through `v` (the locus of the
    // figure-eight corruption). Invalidate the simplicity cache
    // for every incident face before the relink runs, so a
    // subsequent `isFaceOuterLoopSimple` recomputes. We reuse
    // the `edges` fan collected above (Step 1) — pure O(|fan|)
    // and avoids re-scanning `mesh.halfEdges`.
    invalidateFaceSimpleCacheForEdgeFan(mesh, edges);

    // Step 2: degree < 2 → nothing to sort. The lone outgoing edge
    // already has consistent prev/next via `linkEdgePairAtVertex`'s
    // pre-splice (`HalfEdgeMesh.ts` ~`linkEdgePairAtVertex`).
    if (edges.length < 2) {
        // ADR-109 phase 1 — a lone edge's ring is itself (or empty).
        // Phase 4: written as a fan of one, so a lone threaded edge
        // closes on itself (the wire tip) and a detached one does not.
        writeFanOrder(edges, detached);
        return;
    }

    // Step 3: order the fan and relink prev/next so each CCW-
    // adjacent pair forms a valid face sector. Mutates `edges` in
    // place (the relinked order is what step 4 then walks).
    //
    // **Sector-cycle splice (ADR-053).** Derive the fan order from
    // the existing face loops via the sector graph — no tangent-
    // plane projection for face-bound edges. Wire-only edges still
    // consult the tangent plane within their sector (Phase 4). The
    // helper internally falls back to
    // `legacyTangentPlaneSortAndRelink` when there are no face
    // anchors (all-wire fans) or when the cycle walk fails to
    // close (transient mid-construction state from
    // `linkEdgePairAtVertex`'s pre-splice).
    const sectorOrdered = sectorCycleSortAndRelink(mesh, v, edges, added);
    // sectorCycleSortAndRelink mutates `edges` in place when it
    // succeeds. If it fell back to legacy (returned null), the
    // legacy code already ran inside that helper.
    void sectorOrdered;

    // Step 4: write the ring, and the threading through `v`, from the
    // order step 3 decided (`writeFanOrder`): identical to step 3's own
    // relink except that a detached wire is threaded into nothing.
    //
    // ADR-109 phase 4 — no slit pass. ADR-058 Path Y labeled a wire
    // the sort had placed in a face's sector with that face on both
    // halves and kept it threaded into the face's loop; a wire is now
    // face-less on both sides and detached once both its ends are
    // linked (`detachIfFree`). Which face it lies in is its place in
    // the ring (`FaceRegion.wireInFaceAt`).
    writeFanOrder(edges, detached);

    // Step 5: anchor the vertex's halfEdge pointer on the first
    // outgoing edge in the sorted order, so future
    // `findHalfEdge` walks have a stable starting point. A threaded
    // edge when there is one: the threaded walks start from it.
    v.halfEdge = edges.find((e) => !detached.has(e)) ?? edges[0];
}
