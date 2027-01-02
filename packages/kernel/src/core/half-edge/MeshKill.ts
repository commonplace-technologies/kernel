/**
 * MeshKill — the Euler kills: killVertex (join the two edges through a degree-2 vertex) and killEdge (remove an edge, joining or opening its faces).
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { editLane } from './EditLane';
import { collectRadialRing, edgeStoresRadialRing, requireRadialEdgeOps } from './RadialRingCore';
import { isDetachedWire, releaseFromRing, ringNext, writeRingFromThreading } from './VertexRing';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { invalidateFaceSimpleCache, invalidateFaceSimpleCacheAtVertex } from './MeshFaceSimple';
import { noteFaceMerged, noteHalfEdgeMerged } from './FaceLineage';
import { joinedFaceSource } from './FaceSource';

/**
 * Inverse Euler Operator: Kill Vertex (KEV-like).
 *
 * Removes a degree-2 vertex and merges its two incident edges into a
 * single edge. Commonly used to clean up collinear subdivisions after
 * edge splits. Isolated vertices (degree 0) are simply deleted.
 *
 * @param v - The vertex to remove. Must have exactly 0 or 2 incident edges.
 * @param rejoinCurvedWire - Rejoin the two halves of a detached wire even when they are curved; the caller sets the joined curve.
 * @returns True if the vertex was successfully removed, false if its
 *          degree is not 0 or 2 (including a vertex whose `halfEdge`
 *          pointer is null while a half-edge is still headed at it).
 *
 * @internal
 */
export function killVertex(mesh: HalfEdgeMesh, v: Vertex, rejoinCurvedWire = false): boolean {
    // 1. Validate Degree 2
    // We need to count edges.
    let edgeCount = 0;
    let h = v.halfEdge;
    if (!h) {
        // Isolated vertex, just delete. A null pointer alone is not
        // "isolated" (it is transiently null mid-`makeFaceEdge` /
        // mid-`splitEdge`); the complete test is the validator's
        // (`isolatedVertices`): no half-edge is headed at `v`.
        // Deleting a vertex that is still a head would dangle it.
        for (const he of mesh.halfEdges.values()) {
            if (he.vertex === v) return false;
        }
        mesh.spatialIndex.remove(v.id);
        mesh.vertices.delete(v.id);
        return true;
    }
    // Merging two edges into one across `v` rewires
    // every face whose loop walks through `v`. Invalidate up front
    // (cheap; bounded by vertex degree) so the post-merge loop
    // walk recomputes.
    invalidateFaceSimpleCacheAtVertex(mesh, v);

    {
        // Bounded rotation walk (see warnStepCapExceeded).
        const maxSteps = mesh.halfEdges.size + 1;
        let steps = 0;
        do {
            edgeCount++;
            if (h!.twin) h = ringNext(h!);
            else break;
            if (++steps > maxSteps) {
                mesh.warnStepCapExceeded(
                    /* internal */ `killVertex: vertex ${v.id} rotation`, maxSteps);
                return false; // refuse the merge — safe no-op
            }
        } while (h !== v.halfEdge && h);
    }

    if (edgeCount !== 2) return false; // Can only simple-merge degree 2 vertices

    // ADR-110 phase 3 — where a split edge with more than one use met,
    // `v` has a fan per use, each the two halves leaving it: every use
    // rejoins (D6), and the merged edge keeps the ring of the piece
    // before `v`. A vertex whose other fans are not such pairs is not
    // a pass-through of every use, and is left.
    let otherOuts: HalfEdge[] = [];
    let ringBefore: HalfEdge[] = [];
    const ringMap = new Map<HalfEdge, HalfEdge>();
    {
        const a0 = v.halfEdge!;
        const b0 = a0.rotationNext!;
        if (edgeStoresRadialRing(a0) || edgeStoresRadialRing(b0)) {
            const impl = requireRadialEdgeOps('killVertex');
            const fans = impl.otherUsesThrough(mesh, v, [a0, b0]);
            if (!fans) return false;
            const vNext = a0.vertex;
            const hIn0 = a0.prev;
            if (!hIn0 || !hIn0.twin || !a0.twin) return false;
            otherOuts = fans.map((f) => f.find((x) => x.vertex === vNext)!);
            if (otherOuts.some((x) => !x || !x.prev || !x.prev.twin || !x.twin)) return false;
            ringBefore = collectRadialRing(hIn0, mesh.loopWalkBound(), 'killVertex');
            ringMap.set(hIn0, hIn0);
            ringMap.set(hIn0.twin, a0.twin);
            for (const o of otherOuts) {
                ringMap.set(o.prev!, o.prev!);
                ringMap.set(o.prev!.twin!, o.twin!);
            }
        }
    }

    // ADR-109 phase 4 — a vertex in the middle of a detached wire (a
    // line through a solid, split): the two halves rejoin into one
    // detached wire. Nothing is threaded, so only the twins, the end
    // vertices and the ring at `v` change; the far halves keep their
    // places in their own rings. A curved half is not rejoined, unless
    // the caller asks and then gives the joined edge its curve
    // (`joinCircleArcsAt`).
    {
        const a = v.halfEdge!;
        const b = a.rotationNext!;
        if (isDetachedWire(a) || isDetachedWire(b)) {
            if (!isDetachedWire(a) || !isDetachedWire(b)) return false;
            if (!rejoinCurvedWire && (a.curve.type !== 'line' || b.curve.type !== 'line')) return false;
            const toB = b.twin!; // A → v, becomes A → B
            const toA = a.twin!; // B → v, becomes B → A
            toB.vertex = a.vertex;
            toA.vertex = b.vertex;
            toB.twin = toA;
            toA.twin = toB;
            for (const h of [a, b]) {
                mesh.spatialIndex.remove(h.id);
                mesh.halfEdges.delete(h.id);
            }
            for (const h of [toB, toA]) {
                const start = h.twin!.vertex.position;
                mesh.spatialIndex.update({ id: h.id, position: start, type: 'edge', start, end: h.vertex.position });
            }
            mesh.spatialIndex.remove(v.id);
            mesh.vertices.delete(v.id);
            return true;
        }
    }

    // 2. Identify the two edges
    // h1 starts at v. h2 starts at v.
    // We want to merge the SEGMENTS.
    // e_in -> v -> e_out.

    // Let h_out be v.halfEdge. (v -> v_next)
    // Let h_in be h_out.prev (v_prev -> v)
    // Check if they are collinear? The caller checks geometry. We just do topology.

    const h_out = v.halfEdge!;
    const h_in = h_out.prev!;

    // We will keep h_in and extend it to h_out.vertex.
    // And remove h_out.


    const v_next = h_out.vertex;

    // 3. Relink
    // h_in.vertex becomes v_next.
    h_in.vertex = v_next;

    // h_in.next becomes h_out.next
    h_in.next = h_out.next;
    if (h_in.next) h_in.next.prev = h_in;

    // Spatial-index hygiene for the merge survivors (deferred follow-up
    // flagged in `KillVertex.spatialIndex.audit.test.ts` docstring
    // point 2, and re-surfaced when an earlier change added a BSP-assembler
    // caller of `MergeController.mergeCollinearEdges`). A half-edge whose
    // destination moves during the merge keeps its OLD spatial-index
    // rasterization, which still covers the pre-merge SHORT segment — so
    // a marquee `queryBox` / `raycast` over the newly-covered span can
    // miss the extended edge. This local helper re-rasterizes such a
    // survivor at its NEW endpoints, mirroring the `splitEdge` mitigation
    // (retired limitation, 2026-05-27). Pre-`splitEdge`-patch a stale
    // superset entry masked mesh by coincidence; that crutch is now gone.
    //   start = origin (the twin's destination, or — for a twin-less wire
    //           segment — the destination of `.prev`)
    //   end   = current destination (`he.vertex`)
    // No-op if the origin can't be resolved (degenerate wire fragment).
    const reindexExtendedSurvivor = (he: HalfEdge) => {
        const start = he.twin ? he.twin.vertex.position : he.prev?.vertex.position;
        const end = he.vertex.position;
        if (!start) return;
        mesh.spatialIndex.update({
            id: he.id,
            position: start,
            type: 'edge',
            start,
            end,
        });
    };

    // If h_in has a twin, and h_out has a twin:
    // h_out.twin (v_next -> v).
    // h_in.twin (v -> v_prev).
    // We want to merge these too.
    // Keep h_in.twin? No, h_in.twin ends at v_prev.
    // h_out.twin starts at v_next.
    // We want a single edge v_next -> v_prev.

    // Captured outside the twin branch so the loop-root repoint in 4b
    // can see which half-edge (if any) died on the twin side.
    let oldInTwin: HalfEdge | null = null;

    if (h_out.twin && h_in.twin) {
        // Capture the old h_in.twin BEFORE reassignment so we can delete the right one
        oldInTwin = h_in.twin;

        // h_out.twin.vertex = v (dest). We want it to be v_prev (dest of h_in.twin).
        h_out.twin.vertex = oldInTwin.vertex;
        h_out.twin.next = oldInTwin.next;
        if (h_out.twin.next) h_out.twin.next.prev = h_out.twin;

        // So we kept h_out.twin and extended it.
        // And we kept h_in and extended it.
        // We need to make sure they are twins.
        h_in.twin = h_out.twin;
        h_out.twin.twin = h_in;

        // Remove the old h_in.twin and h_out
        mesh.spatialIndex.remove(oldInTwin.id);
        mesh.halfEdges.delete(oldInTwin.id);
        mesh.spatialIndex.remove(h_out.id);
        mesh.halfEdges.delete(h_out.id);
        noteHalfEdgeMerged(h_out, h_in); noteHalfEdgeMerged(oldInTwin, h_out.twin);

        // Both survivors EXTENDED across the killed vertex:
        //   h_in       now spans v_prev -> v_next (was v_prev -> v)
        //   h_out.twin now spans v_next -> v_prev (was v_next -> v)
        reindexExtendedSurvivor(h_in);
        reindexExtendedSurvivor(h_out.twin);
    } else {
        // Handle wire/open cases... simpler for now to assume manifold-ish or consistent structure.
        // If only one side has twins, it's messy.
        // Proceeding with assumption that we are cleaning up standard edges.
        mesh.spatialIndex.remove(h_out.id);
        mesh.halfEdges.delete(h_out.id);
        noteHalfEdgeMerged(h_out, h_in);

        // Single-sided survivor: `h_in` still extended from v_prev -> v to
        // v_prev -> v_next (the `h_in.vertex = v_next` assignment above),
        // so its spatial entry is stale even though no twin pair merged.
        reindexExtendedSurvivor(h_in);
    }

    // 4. Update vertex pointers
    // v_next might have pointed to h_out.twin. It stays h_out.twin (which is now valid).
    // v_prev might have pointed to h_in. It stays h_in.
    // BUT v_next.halfEdge might have been h_out.twin.next? No.

    // We need to ensure v_next.halfEdge is valid.
    if (v_next.halfEdge === h_out.twin) {
        // It still points to h_out.twin, which is fine.
    }

    // 4b. Repoint face loop roots that referenced the deleted
    // half-edges. Exactly two half-edges can die here: `h_out`
    // (absorbed by `h_in`, its predecessor on the SAME loop) and —
    // in the twin branch — `oldInTwin` (absorbed by `h_out.twin`,
    // likewise on its own loop). Each replacement is the survivor
    // that extended over the dead half-edge's span, so a loop root
    // never jumps rings. `innerLoops` roots matter as much as
    // `outerLoop`: leaving one dangling gives the face a dead root
    // whose stale `.next` walks into the live ring and never closes
    // (the BSP through-tunnel mouth annulus), and an
    // arbitrary `he.face === face` replacement could re-root an
    // inner ring onto the outer boundary.
    const repointLoopRoots = (dead: HalfEdge, survivor: HalfEdge) => {
        const face = dead.face;
        if (!face) return;
        if (face.outerLoop === dead) face.outerLoop = survivor;
        for (let i = 0; i < face.innerLoops.length; i++) {
            if (face.innerLoops[i] === dead) face.innerLoops.splice(i, 1, survivor);
        }
    };
    repointLoopRoots(h_out, h_in);
    if (oldInTwin && h_out.twin) repointLoopRoots(oldInTwin, h_out.twin);

    // ADR-109: nothing to write in the stored ring. The merge keeps
    // `h_in` (leaving `v_prev`) and `h_out.twin` (leaving `v_next`),
    // so each keeps its place in its vertex's ring: its own entry is
    // the same half-edge (`h_in`'s successor is still the one after
    // it at `v_prev`, `h_out.twin`'s the one after it at `v_next`),
    // and the entries that lead to it are unchanged. The two half-
    // edges that die, `h_out` and `oldInTwin`, both left `v`, whose
    // ring goes with it. The face-loop splices above follow the ring
    // and change neither (validator rule 25).

    if (otherOuts.length > 0) {
        const impl = requireRadialEdgeOps('killVertex');
        for (const o of otherOuts) impl.mergeOneUse(mesh, o);
        const members = ringBefore.map((m) => ringMap.get(m)).filter((x): x is HalfEdge => !!x && !!x.face);
        impl.linkRing(members, [...ringMap.values()]);
    }

    // 5. Cleanup
    mesh.vertices.delete(v.id);
    mesh.spatialIndex.remove(v.id);

    mesh.debugValidateAfterEdgeConstruction('killVertex');
    return true;
}

/**
 * For {@link killEdge}: which loop of `face` holds `h` — -1 its outer
 * loop, `k` its `innerLoops[k]`, `null` none (a loop that does not
 * close, mid-construction).
 *
 * @internal
 */
function loopHolding(mesh: HalfEdgeMesh, face: Face, h: HalfEdge): number | null {
    const roots = [face.outerLoop, ...face.innerLoops];
    const maxSteps = mesh.halfEdges.size + 1;
    for (let r = 0; r < roots.length; r++) {
        let cur: HalfEdge | null = roots[r];
        for (let i = 0; cur && i < maxSteps; i++) {
            if (cur === h) return r - 1;
            cur = cur.next;
            if (cur === roots[r]) break;
        }
    }
    return null;
}

/**
 * Point every half-edge of the cycle through `root` at `face`.
 *
 * @internal
 */
function assignLoopFace(mesh: HalfEdgeMesh, root: HalfEdge | null, face: Face): void {
    const maxSteps = mesh.halfEdges.size + 1;
    let h: HalfEdge | null = root;
    for (let i = 0; h && i < maxSteps; i++) {
        h.face = face;
        h = h.next;
        if (h === root) break;
    }
}

/**
 * For {@link killEdge}: register the cycle through `root` as a hole of
 * `face`. When it encloses nothing (every half-edge's twin is on it
 * too: the edges left of a pane once one is erased), the region
 * rebuild at the end of `killEdge` turns it into wires.
 *
 * @internal
 */
function registerJoinedLoop(_mesh: HalfEdgeMesh, face: Face, root: HalfEdge): void {
    face.innerLoops.push(root);
}

/**
 * Whether some edge on `face`'s loops has the face on both sides.
 *
 * {@link killEdge} can leave such edges (the three edges of a pane once
 * one is erased, the rest of a chain of edges two faces shared); the
 * caller that is done merging re-derives the face from its region
 * (`FaceRegion.rebuildFaceRegion`), which makes the ones that bound
 * nothing wires. `killEdge` itself does not: a merge of many fragments
 * (the triangle-soup build) passes through such states on its way.
 * @internal
 */
export function faceHasDoubleSidedEdge(mesh: HalfEdgeMesh, face: Face): boolean {
    const bound = mesh.loopWalkBound();
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = root;
        let steps = 0;
        while (h && steps++ <= bound) {
            if (h.twin && h.twin.face === face) return true;
            h = h.next;
            if (h === root) break;
        }
    }
    return false;
}

/**
 * Inverse Euler Operator: Kill Edge (KEF-like).
 *
 * Removes an interior edge that separates two distinct faces, merging
 * those faces into one. The half-edge pair is deleted and all edges
 * formerly belonging to the second face are reassigned to the first.
 *
 * This is the ONE edge-dissolve splice: `EulerOperators.KEF` wraps it
 * (throwing preconditions + validate postcondition). The splice keeps
 * KEF's null-tolerant guards for open-boundary (mid-construction)
 * loops with null `prev`/`next`; a self-looped side (monogon boundary,
 * e.g. the cap↔wall circle edge of a `makeCircleEdge` + `extrudeFace`
 * cylinder) is REJECTED — both pre-unification splices silently
 * corrupted that input (dangling loop roots / dead half-edges left
 * threaded in the survivor's loop; see `KillEdge.degenerate.test.ts`),
 * and a monogon dissolve is never a meaningful merge (the surviving
 * boundary would need the dying side's seam structure).
 *
 * @param edge - The half-edge to remove. Must have a twin, and both
 *        sides must border distinct faces, neither a self-loop.
 * @returns True if the edge was removed and faces merged, false if the
 *          preconditions were not met.
 *
 * @internal
 */
export function killEdge(mesh: HalfEdgeMesh, edge: HalfEdge): boolean {
    // Can't delete if no twin (wire edge doesn't separate faces)
    if (!edge.twin) return false;

    const twin = edge.twin;
    const faceA = edge.face;
    const faceB = twin.face;

    if (!faceA || !faceB) return false;
    if (faceA === faceB) return false; // Bridge edge or dangling edge inside face. Don't merge same face.
    // Self-loop (monogon boundary) bail — see the doc comment.
    if (edge.next === edge || twin.next === twin) return false;
    // ADR-110 Q3 — an edge another face stands on holds it: the two
    // faces of mesh use are not merged while it is there.
    if (edgeStoresRadialRing(edge)) return false;

    // Which loop of its face each half is on: -1 the outer loop, k
    // `innerLoops[k]`, null neither (an open, mid-construction loop).
    // A face sitting in the other's hole (a pane in its host) shares
    // an edge with that hole's ring, not with the host's outline.
    const sideA = loopHolding(mesh, faceA, edge);
    const sideB = loopHolding(mesh, faceB, twin);
    // Both on inner rings: the two faces only touch inside each
    // other's holes, which no valid embedding gives.
    if (sideA !== null && sideA >= 0 && sideB !== null && sideB >= 0) return false;

    // Merging faceB into faceA produces a new outer
    // loop for the survivor (faceA) by splicing in faceB's edges.
    // faceB is deleted, so it doesn't need invalidation.
    invalidateFaceSimpleCache(mesh, faceA);

    // We will keep Face A and delete Face B.

    // 1. Relink Edges
    // Edge loop A: ... -> e_prev -> edge -> e_next -> ...
    // Edge loop B: ... -> t_prev -> twin -> t_next -> ...
    //
    // Directions: edge: A->B. twin: B->A.
    // e_prev ends at A. e_next starts at B.
    // t_prev ends at B. t_next starts at A.
    //
    // e_prev -> t_next. (A -> A... loop)
    // t_prev -> e_next. (B -> B... loop)
    //
    // Null-tolerant (open-boundary / mid-construction loops): a
    // missing neighbor falls back to the same-vertex neighbor on the
    // other side of the dissolve, and absent pointers are skipped
    // rather than dereferenced.
    const e_prev = edge.prev;
    const e_next = edge.next;
    const t_prev = twin.prev;
    const t_next = twin.next;
    // ADR-109 phase 4 — the ring entries the threading below does not
    // write (a detached wire just before the pair in a ring).
    releaseFromRing(edge);
    releaseFromRing(twin);

    if (e_prev) e_prev.next = t_next ?? e_next;
    if (t_next) t_next.prev = e_prev ?? t_prev;
    if (t_prev) t_prev.next = e_next ?? t_next;
    if (e_next) e_next.prev = t_prev ?? e_prev;
    writeRingFromThreading([e_prev, t_prev]); // ADR-109 phase 1

    // 2. Reassign Faces
    // All edges belonging to Face B must now point to Face A.
    // Traverse from t_next (which was in B); when the open-boundary
    // splice has no t_next, fall back to faceB's loop root (skipping
    // it when it is the dying twin itself — nothing left to reassign).
    const reassignRoot =
        t_next ?? (faceB.outerLoop !== twin ? faceB.outerLoop : null);
    if (reassignRoot) {
        let h = reassignRoot;
        const start = reassignRoot;
        // Bounded walk (see warnStepCapExceeded).
        const reassignMaxSteps = mesh.halfEdges.size + 1;
        let reassignSteps = 0;
        do {
            h.face = faceA;
            if (!h.next) break;
            h = h.next;
            if (++reassignSteps > reassignMaxSteps) {
                mesh.warnStepCapExceeded(
                    /* internal */ `killEdge: face ${faceA.id} loop reassignment`,
                    reassignMaxSteps);
                break;
            }
        } while (h !== start);
    }

    // 3. Update Face Pointer
    // Make sure Face A points to a valid edge (not the one we are
    // deleting). Left untouched when already valid.
    if (faceA.outerLoop === edge || faceA.outerLoop === twin) {
        faceA.outerLoop = e_next ?? t_next ?? null;
    }

    // 3b. The loops the splice did not join. Face B's holes become
    //     face A's. When the edge was on a hole's ring — face A a
    //     pane in face B's hole (sideB), or face B a pane in face
    //     A's (sideA) — the joined cycle is no longer anyone's
    //     outline: the outer face's outline is the merged face's,
    //     and the joined cycle is a hole of it, or, when every
    //     half-edge on it has its twin on it too (the edges left of
    //     a pane once one is erased), free wires.
    const joined = t_next ?? e_next ?? null;
    for (let k = 0; k < faceB.innerLoops.length; k++) {
        if (k === sideB) continue;
        assignLoopFace(mesh, faceB.innerLoops[k], faceA);
        faceA.innerLoops.push(faceB.innerLoops[k]);
    }
    if (sideB !== null && sideB >= 0) {
        assignLoopFace(mesh, faceB.outerLoop, faceA);
        faceA.outerLoop = faceB.outerLoop;
        faceA.surface = faceB.surface;
        if (joined) registerJoinedLoop(mesh, faceA, joined);
    } else if (sideA !== null && sideA >= 0) {
        faceA.innerLoops.splice(sideA, 1);
        if (joined) registerJoinedLoop(mesh, faceA, joined);
    }
    faceA.innerLoops = faceA.innerLoops.filter((r) => r !== edge && r !== twin);

    // 4. Cleanup. De-index the dying face and reindex the surviving
    // face — its outer loop just absorbed `faceB`'s edges, so the
    // centroid has moved.
    //
    // ADR-058 cleanup parity: rescue the endpoint vertices'
    // `halfEdge` pointers before deletion. `edge.twin.vertex` is
    // edge's origin (vertex A), and its `halfEdge` may point to
    // `edge` (an outgoing half-edge of A that's about to be
    // deleted); `edge.vertex` is edge's destination (vertex B) and
    // its `halfEdge` may point to `edge.twin`. This closes the
    // dangling-pointer signature `Vertex …: halfEdge … not found
    // in mesh.halfEdges` that fires when an auto-merge during a
    // face Move triggers `killEdge`.
    const vA = twin.vertex;
    const vB = edge.vertex;
    if (vA.halfEdge === edge) vA.halfEdge = t_next ?? null;
    if (vB.halfEdge === twin) vB.halfEdge = e_next ?? null;
    mesh.halfEdges.delete(edge.id);
    mesh.halfEdges.delete(twin.id);
    mesh.spatialIndex.remove(edge.id);
    mesh.spatialIndex.remove(twin.id);
    mesh.spatialIndex.remove(faceB.id);
    mesh.faces.delete(faceB.id);
    noteFaceMerged(faceB, faceA);
    const source = joinedFaceSource(faceA.source, faceB.source);
    if (source !== faceA.source) faceA.source = source;
    mesh.reindexFace(faceA);

    // Post-dissolve descriptor repair (mirrors splitEdge's
    // conservative ruled→planar downgrade). If the surviving merged
    // face is ruled and the dissolved half-edge pair carried one of
    // its rails, the rail reference now dangles ("railB not in
    // mesh" under validator rule 7a) — a latent gap surfaced the
    // moment the per-op hook below gained killEdge coverage
    // (the ADR-080 R3 3D fuzz corpus hits it on an erase step).
    // Downgrade conservatively rather than leave a corrupt
    // descriptor; rails that survive the merge keep the ruled tag.
    if (faceA.surface.kind === 'ruled') {
        const { railA, railB } = faceA.surface;
        if (railA === edge || railA === twin || railB === edge || railB === twin) {
            faceA.surface = { kind: 'planar' };
        }
    }
    if (faceA.surface.kind === 'ruled-chain') {
        const { rulingA, rulingB } = faceA.surface;
        // A dissolved ruling leaves the descriptor dangling; replan.
        if (rulingA === edge || rulingA === twin || rulingB === edge || rulingB === twin) {
            faceA.surface = { kind: 'ruled-chain', rulingA: faceA.outerLoop!, rulingB: faceA.outerLoop! };
        }
        editLane().reconcileRuledChain(mesh, faceA);
    }


    // ADR-109 phase 4 — an edge left with the merged face on both sides
    // (the three edges of a pane once one is erased, the rest of a chain
    // of edges the two faces shared) is a state the caller resolves once
    // it is done merging (`faceHasDoubleSidedEdge`, then
    // `rebuildFaceRegion`): a merge of many fragments passes through
    // such states on its way (`MergeController.mergeCoplanarFaces` runs
    // the per-op postcondition once, at the end).
    mesh.debugValidateAfterEdgeConstruction('killEdge');
    return true;
}
