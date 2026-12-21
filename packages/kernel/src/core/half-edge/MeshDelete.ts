/**
 * MeshDelete — `deleteEntities`: remove faces, edges and vertices from a
 * mesh in dependency order (faces, then half-edges, then vertices; a
 * vertex takes its edges with it), and settle the rings, loops and trims
 * the removal leaves.
 *
 * Plan 122 H7 named this module; the body moved here
 * unchanged. The class keeps `deleteEntities` as a
 * delegating method (the kernel's public verb surface is frozen).
 * @module
 */
import type { HalfEdgeMesh, HalfEdge, Vertex } from './HalfEdgeMesh';
import { isDetachedWire, threadedSuccessor, VertexRingCorruption, writeRingFromThreading } from './VertexRing';
import { isSurfaceTrim } from './EdgeCurve';
import { setOutgoing } from './LinkSplice';
import { halfEdgesAtVertices, outgoingAnchors, survivingLoopMember, trimDependentFaces, trimHostOf } from './DeleteBookkeeping';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { releaseDeletedFromRings } from './DeleteRingRelease';
import { captureStoredRing, edgeStoresRadialRing, requireRadialEdgeOps } from './RadialRingCore';

/**
 * Delete a set of entities (face, half-edge or vertex ids) from `mesh`;
 * see `HalfEdgeMesh.deleteEntities`.
 * @internal
 */
export function deleteEntitiesFrom(mesh: HalfEdgeMesh, ids: Set<string>): void {
    // We process in order: faces first, then half-edges, then vertices.
    // Deleting a vertex cascades to its connected half-edges.

    const facesToDelete = new Set<string>();
    const edgesToDelete = new Set<string>();
    const verticesToDelete = new Set<string>();

    for (const id of ids) {
        if (mesh.faces.has(id)) facesToDelete.add(id);
        else if (mesh.halfEdges.has(id)) edgesToDelete.add(id);
        else if (mesh.vertices.has(id)) verticesToDelete.add(id);
    }

    // --- 0. SurfaceTrim delete contract (ADR-026 Phase 3 Consequences /
    //        "Negative"): a `surface-trim` edge references its host
    //        face by id for its geometry. If a host face is being
    //        deleted, the edges that lie on its surface would be
    //        left with a dangling `hostFaceId`. We CASCADE-DELETE
    //        those edges (and their twins) rather than reject the
    //        whole operation — `deleteEntities` is a non-throwing,
    //        already-cascading primitive (vertex → connected edges),
    //        used by undo/redo (`GranularCommands`) and the host's sign conversion
    //        with no error-return channel, so cascade is the
    //        contract that keeps the mesh free of dangling references
    //        without surprising those callers. Both half-edges of a
    //        pair share the same curve object, so we sweep every
    //        half-edge and queue it + its twin. ---
    // ADR-026 4c-3a — the same contract for `host-patch` faces: a
    // pane / decal lying on a deleted host has no surface left, so it
    // goes with the host (before the trim sweep, so its own trims are
    // swept by the same rule). Patches name the rail host directly
    // (rule 18: no chains), so one pass is a fixpoint.
    // An Offset bump's wall, ruled ON two rims trimmed on the host
    // (4c-7), goes too (`trimHostOf`). Both sweeps read journal-kept
    // sets, so a mesh with no such face or edge pays nothing.
    if (facesToDelete.size > 0) {
        for (const f of trimDependentFaces(mesh)) {
            const host = trimHostOf(f);
            if (host !== null && facesToDelete.has(host)) facesToDelete.add(f.id);
        }
        for (const he of mesh.curvedHalfEdges()) {
            if (!isSurfaceTrim(he.curve) || !facesToDelete.has(he.curve.hostFaceId)) continue;
            edgesToDelete.add(he.id);
            if (he.twin) edgesToDelete.add(he.twin.id);
        }
    }

    // --- 1. Delete faces: null out h.face for all half-edges in the face loop ---
    // ADR-109 phase 4: the half-edges it un-labels, some of which are
    // left as free wires (detached at the end).
    const unlabeled: HalfEdge[] = [];
    for (const faceId of facesToDelete) {
        const face = mesh.faces.get(faceId);
        if (!face) continue;

        // Outer loop AND inner loops (review: nulling only
        // the outer loop leaked inner-loop half-edges pointing at a
        // deleted face).
        const loopHeads = face.outerLoop
            ? [face.outerLoop, ...face.innerLoops]
            : [...face.innerLoops];
        for (const loopHead of loopHeads) {
            let h = loopHead;
            const start = h;
            const maxSteps = mesh.halfEdges.size + 1;
            let steps = 0;
            do {
                if (h.face === face) {
                    h.face = null;
                    // Its (u, v) trim was in the face's surface (ADR-002 D1): it goes with the face.
                    if (h.paramTrim) h.paramTrim = undefined;
                    unlabeled.push(h);
                }
                if (!h.next) break;
                h = h.next;
                if (++steps > maxSteps) {
                    mesh.warnStepCapExceeded(
                        /* internal */ `deleteEntities: face ${face.id} loop`, maxSteps);
                    break;
                }
            } while (h !== start);
        }

        mesh.spatialIndex.remove(faceId);
        mesh.faces.delete(faceId);
    }

    // --- 2. Delete vertices: cascade-delete all connected half-edges
    //     (into or out of any of them: one pass, not one per vertex) ---
    for (const heId of halfEdgesAtVertices(mesh, verticesToDelete)) edgesToDelete.add(heId);
    for (const vertexId of verticesToDelete) {
        mesh.spatialIndex.remove(vertexId);
        mesh.vertices.delete(vertexId);
    }

    // --- 3a. ADR-109 phase 3: take the deleted half-edges out of the
    //     stored ring of every vertex that survives them. The ring
    //     keeps its cyclic order and `v.halfEdge` stays on a
    //     survivor, so `relinkVertexRotation` can sort the stored ring
    //     instead of scanning the mesh, and step (d) below needs no
    //     scan either. Done before any pointer is cleared: the walk
    //     reads the old ring through the deleted members. A vertex
    //     whose old ring does not close keeps the pre-phase-3
    //     handling (a scan for its anchor, the ring written from the
    //     threading). ---
    const ringBound = mesh.loopWalkBound();
    const isDeletedEdge = (h: HalfEdge): boolean => edgesToDelete.has(h.id);
    // ADR-110 phase 3 — the stored radial rings of every edge this
    // deletion touches, as they stand, for `settleRadialRings` below
    // (a member that lost its face leaves its ring; a use with no face
    // left goes; two faces left on two uses pair again, D3).
    const radialRecords: { members: HalfEdge[]; ends: Vertex[] }[] = [];
    {
        const seenEdge = new Set<HalfEdge>();
        const capture = (h: HalfEdge | undefined | null) => {
            if (!h || seenEdge.has(h) || !edgeStoresRadialRing(h)) return;
            const rec = captureStoredRing(h);
            if (!rec) return;
            for (const m of rec.members) { seenEdge.add(m); if (m.twin) seenEdge.add(m.twin); }
            radialRecords.push(rec);
        };
        for (const h of unlabeled) capture(h);
        for (const heId of edgesToDelete) capture(mesh.halfEdges.get(heId));
    }
    const { ringRebuilt, ringFallback, extraFanStarts } = releaseDeletedFromRings(
        edgesToDelete, (id) => mesh.halfEdges.get(id), (v) => mesh.vertices.has(v.id), isDeletedEdge, ringBound,
    );
    // A vertex whose anchor cycle lost every member may hold another
    // cycle no deleted edge is on (a sheet meeting a solid only at that
    // vertex, the solid deleted): the anchor moves there, else a vertex
    // its surviving edges name reads as free (nightly tool soak,
    // 2026-12-12).
    const stranded = new Set([...ringRebuilt].filter((v) => v.halfEdge === null));
    if (stranded.size > 0) {
        const anchors = outgoingAnchors(mesh, stranded);
        const gone = (h: HalfEdge): boolean => isDeletedEdge(h) || !h.twin || isDeletedEdge(h.twin);
        for (const v of stranded) setOutgoing(v, anchors.anchor(v, gone));
    }

    // --- 3b. Delete half-edges with proper pointer cleanup ---
    // ADR-109 phase 1: surviving half-edges whose `.next` or `.twin`
    // step 3 reassigns; their ring entries are rewritten after it
    // (only at a vertex whose ring 3a could not rebuild).
    const ringTouched: HalfEdge[] = [];
    const fallbackAnchors = outgoingAnchors(mesh, ringFallback);
    for (const heId of edgesToDelete) {
        const he = mesh.halfEdges.get(heId);
        if (!he) continue;
        const origin = he.twin ? he.twin.vertex : null;

        // (a) If it has a twin, unlink the twin's twin pointer
        if (he.twin && mesh.halfEdges.has(he.twin.id) && !edgesToDelete.has(he.twin.id)) {
            if (ringFallback.has(he.vertex)) ringTouched.push(he.twin);
            he.twin.twin = null;
        }

        // (b) If it has a prev, update prev.next to skip this half-edge
        if (he.prev && mesh.halfEdges.has(he.prev.id) && !edgesToDelete.has(he.prev.id)) {
            if (origin && ringFallback.has(origin)) ringTouched.push(he.prev);
            he.prev.next = (he.next && mesh.halfEdges.has(he.next.id) && !edgesToDelete.has(he.next.id)) ? he.next : null;
        }

        // (c) If it has a next, update next.prev to skip this half-edge
        if (he.next && mesh.halfEdges.has(he.next.id) && !edgesToDelete.has(he.next.id)) {
            he.next.prev = (he.prev && mesh.halfEdges.has(he.prev.id) && !edgesToDelete.has(he.prev.id)) ? he.prev : null;
        }

        // (d) If any vertex's halfEdge pointer references this
        // half-edge, update it. A vertex 3a rebuilt already has a
        // surviving anchor; one whose ring did not close takes its
        // first surviving outgoing half-edge (an index built once).
        for (const v of [origin, he.vertex]) {
            if (v && mesh.vertices.has(v.id) && v.halfEdge === he && !ringRebuilt.has(v)) {
                v.halfEdge = fallbackAnchors.anchor(v, isDeletedEdge);
            }
        }

        // (e) If this half-edge's face still exists and a root of one
        // of its loops is this half-edge, the root moves along ITS OWN
        // loop (never to another loop of the face); a loop deleted
        // whole leaves the face's loops (the root used to
        // be any half-edge of the face, an inner loop's included, and
        // a deleted inner loop stayed listed).
        const face = he.face;
        if (face && mesh.faces.has(face.id)) {
            // The surviving face just lost a half-edge
            // from its outer loop walk; recompute on next read.
            invalidateFaceSimpleCache(mesh, face);
            if (face.outerLoop === he) face.outerLoop = survivingLoopMember(he, face, isDeletedEdge, ringBound);
            const k = face.innerLoops.indexOf(he);
            if (k >= 0) {
                const root = survivingLoopMember(he, face, isDeletedEdge, ringBound);
                face.innerLoops = root ? face.innerLoops.map((r, i) => (i === k ? root : r)) : face.innerLoops.filter((_, i) => i !== k);
            }
        }

        mesh.spatialIndex.remove(heId);
        mesh.halfEdges.delete(heId);
    }
    writeRingFromThreading(ringTouched);

    // --- 3c. ADR-109 phase 3: at every vertex whose ring 3a rebuilt,
    //     an arriving half-edge with NO face (a wire, or the open
    //     boundary of a sheet) continues around the vertex: its
    //     `.next` is its twin's ring successor. Step (b) above
    //     patched it to the deleted edge's successor or to `null`,
    //     neither of which is a ring step; this keeps the threading
    //     equal to the stored ring there (rule 25), and is the
    //     boundary loop the sheet now has. A face-bound arrival is
    //     left as step (b) left it: its face lost an edge, and the
    //     caller rebuilds or deletes it. ---
    const fanStarts: HalfEdge[] = [];
    for (const v of ringRebuilt) if (v.halfEdge) fanStarts.push(v.halfEdge);
    for (const x of extraFanStarts) if (mesh.halfEdges.get(x.id) === x) fanStarts.push(x);
    for (const start of fanStarts) {
        let h: HalfEdge = start;
        let steps = 0;
        do {
            const x = h.twin!;
            // Phase 4: a detached wire is threaded into nothing, and
            // the threading steps over it.
            if (x.face === null && !isDetachedWire(h)) {
                const n = threadedSuccessor(h);
                if (n) {
                    x.next = n;
                    n.prev = x;
                }
            }
            h = h.rotationNext!;
        } while (h !== start && ++steps <= ringBound);
    }

    // --- 4. ADR-109 phase 4: an edge whose faces were both deleted
    //     is a free wire, detached (in both rings, in no `.next`
    //     chain), as a drawn one is. `deleteEntities` does not
    //     throw: where a ring does not close the wire stays threaded. ---
    for (const h of unlabeled) {
        if (!mesh.halfEdges.has(h.id) || !h.twin || !mesh.halfEdges.has(h.twin.id)) continue;
        try {
            mesh.detachIfFree(h);
        } catch (e) {
            if (!(e instanceof VertexRingCorruption)) throw e;
        }
    }

    // --- 5. ADR-110 phase 3: the radial rings this deletion touched
    //     (captured above). Lazy: a mesh holds a stored ring only once
    //     the radial ring module has loaded. ---
    if (radialRecords.length > 0) {
        requireRadialEdgeOps('deleteEntities').settleRadialRings(mesh, radialRecords);
    }
}
