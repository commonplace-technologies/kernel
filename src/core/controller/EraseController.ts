/**
 * EraseController — the user-facing ERASE gesture as a real Euler-operator
 * composition.
 *
 * Drawing a chord across a face is MEF (E+1, F+1); erasing it must be the
 * exact inverse, KEF (E−1, F−1). Before this module, the eraser routed
 * half-edge ids straight into `deleteEntities`, which removes *half an
 * edge* — an operation outside the Euler algebra — leaving no merge, a
 * surviving twin with `twin = null`, and dangling ruled-surface rail
 * references. Every erase of a face-bounded edge silently corrupted the
 * mesh, and the damage surfaced later as "unreliable" offset / face-split
 * behavior (reported 2026-07-03).
 *
 * The erase semantic, per edge classification:
 *
 * - **Wire** (no face on either side: a free wire, or a slit or bridge
 *   lying in a face, ADR-109 phase 4) — take it out of both vertex rings,
 *   delete it, delete endpoints stranded at degree 0. A face it lies in
 *   is untouched: the wire was in no face loop. An island a bridge joined
 *   to the outline is an inner loop of the face before and after.
 * - **A line drawn across an opening of a face** (ADR-108 K9 row 2, the
 *   one edge with the same face on both sides) — the two loops it
 *   divided are joined back (`unbridgeLoops`).
 * - **Boundary edge of one face** — the face cannot outlive its
 *   boundary: the face dies, its remaining edges demote to wires.
 * - **Edge between two coplanar flat faces** — KEF merge (`killEdge`),
 *   then repair what the raw operator leaves behind: refresh the
 *   survivor's surface descriptor (ADR-003 quad-ruled rails reference
 *   half-edges by object — a killed rail dangles) and KVE-collapse the
 *   endpoints that became degree-2 collinear pass-throughs
 *   (`MergeController.mergeCollinearEdges`, which carries the ADR-002
 *   rail guard). A split-then-erase round-trips to the original face.
 * - **Edge between two non-coplanar faces** — both faces die (no heal
 *   across a fold); their remaining edges demote to
 *   wires.
 *
 * Bounded scope (documented, safe-side): merge requires both faces flat —
 * `kind: 'planar'` or effectively-planar ruled (flat rails + coplanar
 * corners) — with a well-defined normal: the Newell normal of its
 * corners when it has three or more, else (a half-disk, a disk cut by a
 * chord) the plane of its boundary curves, densified.
 *
 * An earlier change extended the same discipline to VERTEX erase
 * (`eraseVertices`): a degree-2 collinear joint heals by KVE (the
 * inverse of `splitEdge`); any other vertex composes `eraseEdges` over
 * its incident edges — bounded faces die, survivors demote to wires —
 * and the stranded vertex is removed. Raw `deleteEntities`' vertex
 * branch instead cascade-deleted incident half-edges one at a time,
 * leaving the bounded face ALIVE with a broken `.next` loop and a
 * dangling rail descriptor (the identical earlier corruption shape).
 */
import { engineTallyOn, tallyEngine } from '../arrangement/EngineTally';
import { detachWire, isDetachedWire, removeFromRing } from '../half-edge/VertexRing';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { MergeController } from './MergeController';
import { eraseFreeWires } from './WireErase';
import { deletePair, demoteFaceToWires, unthreadWirePair } from '../half-edge/WireSurgery';
import { TOLERANCES } from '../math/KernelTolerances';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { tryArrangementErase } from '../arrangement/ArrangementFaceSync';
import { facesShareClusterPlane } from '../arrangement/PlanarClusters';
import { planeTolerance } from '../arrangement/ArrangementSync';
import { bridgedHoleLoops, unbridgeLoops } from '../half-edge/HoleBridge';
import { flatFaceNormal, rebuildFaceRegion } from '../half-edge/FaceRegion';
import { releaseOrphanedSurfaceTrims } from '../half-edge/OrphanedSurfaceTrims';
import { captureStoredRing, edgeStoresRadialRing, halfEdgesOfEdge, requireRadialEdgeOps } from '../half-edge/RadialRingCore';
import { ZERO_NORMAL_LENGTH_SQ } from '../math/tolerances/other';
import { faceHasDoubleSidedEdge } from '../half-edge/MeshKill';

/** @internal */
export interface EraseEdgesResult {
    /** Logical edges (half-edge pairs) removed. */
    edgesErased: number;
    /** Coplanar KEF merges performed (two faces became one). */
    facesMerged: number;
    /** Faces killed because their boundary was erased (non-coplanar / open-sheet cases). */
    facesDeleted: number;
}

/** @internal */
export interface EraseVerticesResult extends EraseEdgesResult {
    /** Vertices removed (heals + compositions + free vertices). */
    verticesErased: number;
    /** Subset removed by the degree-2 collinear KVE heal (faces survived). */
    verticesHealed: number;
}

/**
 * Erase a set of selected half-edge ids with these semantics.
 *
 * Accepts raw selection ids: duplicates, twin-of-already-processed, and
 * stale ids are all tolerated (skipped). Mutates the mesh; the caller
 * owns command wrapping / undo (the host's scoped delete runs this inside
 * a snapshot command).
 * @internal
 */
export function eraseEdges(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): EraseEdgesResult {
    return eraseEdgeSet(mesh, ids, null);
}

/**
 * {@link eraseEdges}, with one vertex no heal may take: the vertex a
 * vertex-erase is taking apart. Healing it would fuse its two remaining
 * collinear edges into one and keep them, when the gesture asked for
 * every edge at that vertex to go. Honored on every path: both
 * arrangement routes, and every branch of `eraseOne` (the coplanar merge,
 * the embedded wire, the restored ring and the free wire).
 */
function eraseEdgeSet(mesh: HalfEdgeMesh, ids: ReadonlySet<string>, keepUnhealed: Vertex | null): EraseEdgesResult {
    // ADR-080 Phase 1 — a z=0 sketch-plane erase routes segment-removal
    // through the arrangement sync: faces DERIVE from the cell-diff (the
    // KEF-merge / face-kill / slit-unthread semantics of the legacy path
    // are what the diff produces structurally). Returns null — and the
    // legacy path runs unchanged — when any target is off-plane/curved,
    // or the plane fails the purity gate (solids, entangled 3D geometry).
    const routed = tryArrangementErase(mesh, ids, keepUnhealed);
    if (!routed) {
        // Plan 080 P4: free wires bound no face; taking them out is a plain kill.
        const wires = eraseFreeWires(mesh, ids, keepUnhealed);
        if (wires) {
            tallyEngine('erase:wire');
            return wires;
        }
        tallyEngine('erase:legacy');
        if (engineTallyOn()) tallyEngine(`erase:legacy:${legacyEraseKinds(mesh, ids)}`);
        return legacyEraseEdges(mesh, ids, keepUnhealed);
    }
    tallyEngine('erase:routed');
    routed.facesDeleted += releaseOrphanedSurfaceTrims(mesh).facesRemoved;
    return routed;
}

/**
 * The kinds of edge `ids` names, for the engine tally of an erase that
 * reached {@link legacyEraseEdges} (plan 080 P4 retires it kind by kind).
 */
function legacyEraseKinds(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): string {
    const kinds = new Set<string>();
    const tol = planeTolerance(mesh, []);
    const flat = (f: Face) => f.surface.kind === 'planar' || isEffectivelyPlanar(mesh, f);
    for (const id of ids) {
        const he = mesh.halfEdges.get(id);
        if (!he) continue;
        const a = he.face, b = he.twin?.face ?? null;
        if (edgeStoresRadialRing(he)) kinds.add('radial');
        else if (he.curve.type !== 'line') kinds.add('curved');
        else if (!a && !b) kinds.add('wire');
        else if (!a || !b) kinds.add('open');
        else if (a === b) kinds.add('same-face');
        else if (!flat(a) || !flat(b)) kinds.add('nonflat-face');
        else kinds.add(facesShareClusterPlane(mesh, a, b, tol) ? 'coplanar' : 'angled');
    }
    return [...kinds].sort().join('+') || 'none';
}

/**
 * The legacy erase: each edge by its own classification (`eraseOne`), the
 * path {@link eraseEdges} takes when the arrangement declines. Exported so
 * tests can compare the two routes directly (ADR-080 W22 removed the
 * switch that chose between them); W23 retires it.
 * @internal
 */
export function legacyEraseEdges(mesh: HalfEdgeMesh, ids: ReadonlySet<string>, keepUnhealed: Vertex | null = null): EraseEdgesResult {
    // The per-op postcondition runs once, when the whole set
    // is erased, as `MergeController.mergeCoplanarFaces` runs it once a
    // chain of merges is done: a coplanar merge can leave the merged face
    // with an edge it has on both sides until its region is re-derived
    // (`killEdge` alone), and one piece of a line erased leaves the face
    // its next piece's erase puts right (a line across a tunnel's mouth
    // with the piece beside it, 3D corpus seed 63971448).
    const hook = HalfEdgeMesh.debugEdgeConstructionValidator;
    HalfEdgeMesh.debugEdgeConstructionValidator = null;
    let result: EraseEdgesResult;
    try {
        result = legacyEraseEdgesUnhooked(mesh, ids, keepUnhealed);
    } finally {
        HalfEdgeMesh.debugEdgeConstructionValidator = hook;
    }
    hook?.(mesh, 'eraseEdges');
    return result;
}

function legacyEraseEdgesUnhooked(mesh: HalfEdgeMesh, ids: ReadonlySet<string>, keepUnhealed: Vertex | null): EraseEdgesResult {
    const result: EraseEdgesResult = { edgesErased: 0, facesMerged: 0, facesDeleted: 0 };
    const merge = new MergeController(mesh);

    const processed = new Set<string>();
    for (const id of ids) {
        const he = mesh.halfEdges.get(id);
        if (!he || processed.has(he.id)) continue;
        // ADR-110 phase 3 — an edge is one entity: every use of it.
        for (const x of halfEdgesOfEdge(he)) processed.add(x.id);
        eraseOne(mesh, merge, he, result, keepUnhealed);
    }
    detachFreeWires(mesh);
    // A face that died may have been a curved wall with lines drawn on it
    // (surface trims naming it, rule 15): they become lines, and what lay
    // on the wall goes with it, as `deleteEntities` does.
    result.facesDeleted += releaseOrphanedSurfaceTrims(mesh).facesRemoved;
    return result;
}

/**
 * ADR-109 phase 4 — an erase leaves wires with no face on either side
 * (the edges of a face that died, a wire tree cut loose from a face's
 * boundary). A free wire is detached: in both vertex rings, in no
 * `.next` chain, as a drawn one is. Done once the whole set is erased,
 * so each `eraseOne` reads the threading it always read. O(H).
 */
function detachFreeWires(mesh: HalfEdgeMesh): void {
    const bound = mesh.loopWalkBound();
    for (const h of [...mesh.halfEdges.values()]) {
        if (h.face === null && h.twin && h.twin.face === null && !isDetachedWire(h)) {
            detachWire(h, bound, 'eraseEdges');
        }
    }
}

/**
 * Erase a set of selected vertex ids with the same Euler-operator
 * discipline as {@link eraseEdges} (the vertex branch of
 * raw `deleteEntities` cascade-deletes incident half-edges one at a
 * time, which has exactly the earlier failure shape: the bounded face
 * SURVIVES the loss of its own boundary with a broken `.next` loop and
 * a dangling rail descriptor).
 *
 * Per-vertex semantics:
 *
 * - **Degree-2 collinear pass-through** (the residue of a `splitEdge`)
 *   — KVE heal via `MergeController.mergeCollinearEdges` (rail-guarded,
 *   ADR-002): the two incident edges fuse into one, incident faces
 *   survive. This is the exact inverse of `splitEdge`.
 * - **Everything else** — compose {@link eraseEdges} over the incident
 *   edges (bounded faces die, since a face cannot outlive its boundary;
 *   surviving neighbors demote to wires), then remove the stranded
 *   vertex. Erasure goes one logical edge at a time, re-reading the
 *   incidence after each step, because an erase can heal or replace the
 *   neighboring edges (staling any pre-collected ids). Dividing edges
 *   (two distinct faces) are deferred to LAST, so a face the vertex's
 *   boundary edges bound is killed, never merged first: the result
 *   counts do not depend on Map order. No step heals this very vertex
 *   (`eraseEdgeSet`'s `keepUnhealed`, honored by `eraseOne` and by the
 *   arrangement routes): once an erased edge leaves it a collinear
 *   pass-through, a heal would fuse its two remaining edges into one
 *   and keep them (a T erased at its foot kept its bar).
 * - **Free vertex** — plain removal (registry + spatial index).
 *
 * Stale ids (including vertices consumed by an earlier erase in the
 * same batch) are tolerated and skipped, mirroring `eraseEdges`.
 * @internal
 */
export function eraseVertices(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): EraseVerticesResult {
    const result: EraseVerticesResult = {
        verticesErased: 0,
        verticesHealed: 0,
        edgesErased: 0,
        facesMerged: 0,
        facesDeleted: 0,
    };
    const merge = new MergeController(mesh);

    for (const id of ids) {
        const v = mesh.vertices.get(id);
        if (!v) continue; // stale / already consumed by a prior erase
        eraseOneVertex(mesh, merge, v, result);
    }
    return result;
}

function eraseOneVertex(
    mesh: HalfEdgeMesh,
    merge: MergeController,
    v: Vertex,
    out: EraseVerticesResult,
): void {
    // --- Degree-2 collinear joint → KVE heal (the inverse of splitEdge).
    // `mergeCollinearEdges` internally checks degree-2 + collinearity +
    // the ADR-002 rail guard; a decline simply falls through to the
    // structural composition below.
    merge.mergeCollinearEdges(new Set([v.id]));
    if (!mesh.vertices.has(v.id)) {
        out.verticesHealed++;
        out.verticesErased++;
        return;
    }

    // --- Structural composition: erase incident edges one at a time. ---
    // Each eraseEdges call removes at least one half-edge pair, so the
    // guard is a defense-in-depth bound, not a live loop condition.
    let guard = mesh.halfEdges.size + 1;
    while (mesh.vertices.has(v.id) && guard-- > 0) {
        const he = pickIncidentHalfEdge(mesh, v);
        if (!he) break; // degree 0 — fall through to direct removal
        const r = eraseEdgeSet(mesh, new Set([he.id]), v);
        out.edgesErased += r.edgesErased;
        out.facesMerged += r.facesMerged;
        out.facesDeleted += r.facesDeleted;
        if (r.edgesErased === 0) break; // no progress (corrupt input) — bail safe
    }

    // The final incident-edge erase normally strands the vertex at
    // degree 0 and `cleanupOrphanVertex` removes it; this covers the
    // free-vertex case (no incident edges at all).
    if (mesh.vertices.has(v.id)) {
        mesh.spatialIndex.remove(v.id);
        mesh.vertices.delete(v.id);
    }
    out.verticesErased++;
}

/**
 * Pick the next incident half-edge to erase for a vertex-erase
 * composition. Prefers non-dividing edges (wire / slit / single-face
 * boundary) over dividing edges (two distinct faces), so face-kills
 * happen before any KEF-merge-eligible edge is touched — see
 * {@link eraseVertices} for why the order matters.
 */
function pickIncidentHalfEdge(mesh: HalfEdgeMesh, v: Vertex): HalfEdge | null {
    let dividing: HalfEdge | null = null;
    for (const he of mesh.halfEdges.values()) {
        const origin = he.twin ? he.twin.vertex : null;
        if (he.vertex !== v && origin !== v) continue;
        const faceA = he.face;
        const faceB = he.twin ? he.twin.face : null;
        if (faceA && faceB && faceA !== faceB) {
            if (!dividing) dividing = he;
            continue;
        }
        return he;
    }
    return dividing;
}

function eraseOne(
    mesh: HalfEdgeMesh,
    merge: MergeController,
    he: HalfEdge,
    out: EraseEdgesResult,
    keepUnhealed: Vertex | null,
): void {
    const twin = he.twin;
    if (!twin) {
        // Half-open edge — already-corrupt input (no valid B-rep is on
        // the other side of any surgery here). Raw delete is the only
        // honest move; `deleteEntities` handles the pointer hygiene.
        mesh.deleteEntities(new Set([he.id]));
        out.edgesErased++;
        return;
    }

    const faceA = he.face;
    const faceB = twin.face;
    const vOrigin = twin.vertex; // he runs vOrigin → vDest
    const vDest = he.vertex;
    // The ends a collinear heal may take: never the vertex a vertex-erase
    // is taking apart (see `eraseEdgeSet`).
    const healable = new Set([vOrigin, vDest].filter((v) => v !== keepUnhealed).map((v) => v.id));

    // --- ADR-110 Q2: an edge with more than one use (three or more faces
    //     on it) — every face on it goes, as erasing an edge between two
    //     faces that are not coplanar does. The faces' other edges stay,
    //     as wires; `deleteEntities` settles every radial ring the faces
    //     touched and gives each fan at the ends its way back (D4). ---
    if (edgeStoresRadialRing(he)) {
        const halves = halfEdgesOfEdge(he);
        const faces = new Set<Face>();
        for (const x of halves) if (x.face) faces.add(x.face);
        const ids = new Set<string>();
        for (const f of faces) ids.add(f.id);
        for (const x of halves) ids.add(x.id);
        mesh.deleteEntities(ids);
        out.facesDeleted += faces.size;
        out.edgesErased++;
        for (const v of [vOrigin, vDest]) {
            if (mesh.vertices.get(v.id) === v && !v.halfEdge) {
                mesh.spatialIndex.remove(v.id);
                mesh.vertices.delete(v.id);
            }
        }
        const ends = [vOrigin, vDest].filter((v) => healable.has(v.id) && mesh.vertices.has(v.id));
        merge.mergeCollinearEdges(new Set(ends.map((v) => v.id)));
        return;
    }

    // --- Coplanar dividing edge → KEF merge (the heal gesture) ---
    if (faceA && faceB && faceA !== faceB && facesAreCoplanarFlat(mesh, faceA, faceB)) {
        const survivor = faceA;
        if (mesh.killEdge(he)) {
            out.edgesErased++;
            out.facesMerged++;
            // killEdge is pure topology: the survivor may still carry a
            // ruled descriptor whose rail IS the killed edge. Refresh
            // FIRST so the collinear-heal's ADR-002 rail guard doesn't
            // refuse the endpoint collapse over a dangling rail.
            refreshFlatSurface(mesh, survivor);
            // ADR-109 phase 4 — what the merge left with the survivor on both
            // sides (the three edges of a pane once one is erased) is
            // re-derived from the face's region: an edge that bounds nothing
            // becomes a wire, detached.
            if (mesh.faces.has(survivor.id) && faceHasDoubleSidedEdge(mesh, survivor)) {
                rebuildFaceRegion(mesh, survivor);
            }
            // The erased edge's endpoints are now degree-2 pass-throughs
            // wherever the boundary continues straight; collapse them
            // (KVE) so split-then-erase round-trips to the original
            // face. Non-collinear endpoints (a real boundary bend) stay.
            merge.mergeCollinearEdges(healable);
            // The heal may have brought the loop back to 4 edges — let
            // ADR-003 re-derive the quad-ruled descriptor.
            refreshFlatSurface(mesh, survivor);
            return;
        }
        // killEdge refused (precondition failed) — fall through to the
        // structural path rather than silently doing nothing.
    }

    // --- Same face on both sides: a line drawn across an opening ---
    if (faceA && faceB && faceA === faceB) {
        const host = faceA;
        // ADR-108 K9 row 2 — a line drawn across an opening of the face:
        // its two halves are on two different loops of the face (two holes,
        // or the outline and a hole). Erasing it joins them back into the
        // loop it divided (the inverse of `bridgeHole`): E −1, H −1.
        const holes = he.next === twin || twin.next === he ? null : bridgedHoleLoops(mesh, host, he);
        if (holes) {
            unbridgeLoops(mesh, host, he, holes);
            deletePair(mesh, he, twin);
            out.edgesErased++;
            merge.mergeCollinearEdges(healable);
            refreshFlatSurface(mesh, host);
            return;
        }
        // ADR-109 phase 4 — no other edge has a face on both sides: a slit
        // or a bridge is a wire, in no face loop. Anything else left so is
        // put right by re-deriving the face from its region; an edge that
        // bounds nothing is a wire after that, and is erased as one below.
        rebuildFaceRegion(mesh, host);
        if (he.face !== host || twin.face !== host) {
            eraseOne(mesh, merge, he, out, keepUnhealed);
            return;
        }
        // Still on two loops of the face it does not divide: the face
        // cannot keep a boundary that is not one (below).
    }

    // --- Faces cannot outlive their boundary: kill bounded faces, then the edge ---
    const dying: Face[] = [];
    if (faceA) dying.push(faceA);
    if (faceB && faceB !== faceA) dying.push(faceB);
    // ADR-110 phase 4 — a dying face may hold a use of an edge with more
    // than one (a fin on a box's edge): its stored ring, as it stands, is
    // settled once the face is gone (the use goes; the edge is one use
    // again when two faces are left and pair, D3).
    const radialRecords = dying.flatMap((f) => storedRingsOf(mesh, f));
    const dyingLoops = radialRecords.length > 0 ? dying.flatMap((f) => faceLoopHalves(mesh, f)) : [];
    for (const f of dying) {
        demoteFaceToWires(mesh, f);
        out.facesDeleted++;
    }
    if (isDetachedWire(he)) {
        // ADR-109 phase 4 — a detached wire is in the rings and in no
        // `.next` chain: take it out of the rings at both ends.
        removeFromRing(he);
        removeFromRing(twin);
    } else {
        unthreadWirePair(he, twin);
    }
    deletePair(mesh, he, twin);
    out.edgesErased++;
    if (radialRecords.length > 0) {
        // Limitation 22 (a pane in a tunnel's mouth): the dying face's
        // other edges that bound nothing now are detached BEFORE its
        // rings are settled. Settling re-sorts the fans at the ends of
        // a use that went, and a faceless wire still threaded there is
        // read as a sector: the face beside it (the top) is threaded
        // into the wire and back.
        detachFreed(mesh, dyingLoops);
        requireRadialEdgeOps('eraseEdges').settleRadialRings(mesh, radialRecords);
    }
    cleanupOrphanVertex(mesh, vOrigin);
    cleanupOrphanVertex(mesh, vDest);
    // An endpoint that sat mid-edge (the wire met a straight edge there)
    // is now a degree-2 collinear pass-through; heal it as the other
    // branches do, so what is left does not depend on the erase order.
    // A planar face that gets its fourth edge back this way re-derives
    // its ADR-003 quad-ruled descriptor.
    const ends = [vOrigin, vDest].filter((v) => healable.has(v.id) && mesh.vertices.has(v.id));
    const healed = ends.flatMap((v) => planarFacesAt(mesh, v));
    merge.mergeCollinearEdges(new Set(ends.map((v) => v.id)));
    for (const f of healed) refreshFlatSurface(mesh, f);
}

/** Every half-edge on `face`'s loops, outer and inner. */
function faceLoopHalves(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    return [mesh.getFaceHalfEdges(face, 'outer'), ...face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i))].flat();
}

/**
 * Detach each of `halves` still in the mesh that has no face on either
 * side, stores no radial ring (`settleRadialRings` decides those) and is
 * still threaded.
 */
function detachFreed(mesh: HalfEdgeMesh, halves: readonly HalfEdge[]): void {
    const bound = mesh.loopWalkBound();
    for (const h of halves) {
        if (mesh.halfEdges.get(h.id) !== h || !h.twin || h.face || h.twin.face) continue;
        if (edgeStoresRadialRing(h) || isDetachedWire(h)) continue;
        detachWire(h, bound, 'eraseEdges');
    }
}

/** The `planar`-kind faces with a corner at `v`. */
function planarFacesAt(mesh: HalfEdgeMesh, v: Vertex): Face[] {
    const faces = new Set<Face>();
    for (const he of mesh.halfEdges.values()) {
        if (he.vertex === v && he.face && he.face.surface.kind === 'planar') faces.add(he.face);
    }
    return [...faces];
}

/**
 * Merge eligibility: both faces flat (planar kind, or effectively-planar
 * ruled per ADR-002/003) with well-defined unit Newell normals that
 * agree, and both on one plane as the arrangement's cluster reads it
 * (`facesShareClusterPlane`: every loop vertex within the scale-relative
 * plane tolerance). Normals agreeing within a fixed angle are not enough:
 * two faces meeting at 2.5° along a shared edge passed that test, merged,
 * and the heal dropped the corners on the edge, moving them off the face
 * by their distance from its plane.
 */
function facesAreCoplanarFlat(mesh: HalfEdgeMesh, a: Face, b: Face): boolean {
    const nA = flatNormal(mesh, a);
    const nB = flatNormal(mesh, b);
    if (!nA || !nB) return false;
    if (nA.dot(nB) <= TOLERANCES.coplanarNormalDot) return false;
    const planeTol = planeTolerance(mesh, []);
    return planeTol > 0 && facesShareClusterPlane(mesh, a, b, planeTol);
}

/**
 * The unit normal of a flat face, or `null` when it is not flat or has
 * none. Three or more corners: their Newell normal. Fewer (a half-disk,
 * a monogon disk): the corners say nothing, so the plane comes from the
 * boundary curves themselves (`flatFaceNormal`, which densifies arcs and
 * checks the loop lies in one plane).
 */
function flatNormal(mesh: HalfEdgeMesh, f: Face): Vector3 | null {
    if (f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f)) return null;
    if (f.surface.kind !== 'planar' && f.surface.kind !== 'ruled') return null;
    const corners = mesh.getFaceVertices(f, 'outer');
    if (corners.length < 3) return flatFaceNormal(mesh, f);
    const n = mesh.computePathNormal(corners);
    return n.lengthSq() < ZERO_NORMAL_LENGTH_SQ ? null : n;
}

/**
 * Re-derive the surface descriptor of a flat face whose boundary just
 * changed. Only planar/ruled kinds are touched — the merge path never
 * reaches Bezier/NURBS kinds. `makeQuadRuledSurface` returns
 * `{kind:'planar'}` for anything but a rulable 4-edge loop, so this both
 * clears dangling rails (killed edge was a rail) and restores ADR-003
 * quad-ruled descriptors when a heal brings the loop back to 4 edges.
 */
function refreshFlatSurface(mesh: HalfEdgeMesh, face: Face): void {
    if (!mesh.faces.has(face.id)) return;
    if (face.surface.kind !== 'planar' && face.surface.kind !== 'ruled') return;
    face.surface = makeQuadRuledSurface(mesh.getFaceEdges(face, 'outer'));
}

/**
 * ADR-110 phase 4 — the stored radial rings of the edges on `face`'s
 * loops, as they stand (`captureStoredRing`), for `settleRadialRings`
 * once the face is gone.
 */
function storedRingsOf(mesh: HalfEdgeMesh, face: Face): Array<{ members: HalfEdge[]; ends: Vertex[] }> {
    const out: Array<{ members: HalfEdge[]; ends: Vertex[] }> = [];
    const seen = new Set<HalfEdge>();
    const loops = [mesh.getFaceHalfEdges(face, 'outer'), ...face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i))];
    for (const loop of loops) {
        for (const h of loop) {
            if (seen.has(h) || !edgeStoresRadialRing(h)) continue;
            const rec = captureStoredRing(h);
            if (!rec) continue;
            for (const m of rec.members) { seen.add(m); if (m.twin) seen.add(m.twin); }
            out.push(rec);
        }
    }
    return out;
}

/** Delete a vertex stranded at degree 0 by the erase (naked endpoints are erased). */
function cleanupOrphanVertex(mesh: HalfEdgeMesh, v: Vertex): void {
    if (!mesh.vertices.has(v.id)) return;
    if (v.halfEdge !== null) return; // rescue found a survivor → still in use
    // `rescueVertexPointer` scanned for outgoing halves; in a twinned
    // graph no outgoing means no incident edges at all.
    mesh.spatialIndex.remove(v.id);
    mesh.vertices.delete(v.id);
}
