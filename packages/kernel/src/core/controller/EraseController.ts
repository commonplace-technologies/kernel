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
import { isDetachedWire, removeFromRing } from '../half-edge/VertexRing';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { MergeController } from './MergeController';
import { eraseWithoutMerge } from './BoundaryErase';
import { cleanupOrphanVertex, detachFreed, detachFreeWires, faceLoopHalves, facesAreCoplanarFlat, planarFacesAt, refreshFlatSurface, storedRingsOf } from './EraseSurgery';
import { deletePair, demoteFaceToWires, unthreadWirePair } from '../half-edge/WireSurgery';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { tryArrangementErase } from '../arrangement/ArrangementFaceSync';
import { collectCluster, facesShareClusterPlane } from '../arrangement/PlanarClusters';
import { planeTolerance } from '../arrangement/ArrangementSync';
import { bridgedHoleLoops, unbridgeLoops } from '../half-edge/HoleBridge';
import { flatFaceNormal, rebuildFaceRegion } from '../half-edge/FaceRegion';
import { CHECK_LOCAL_READS } from '../half-edge/LocalReach';
import { releaseOrphanedSurfaceTrims } from '../half-edge/OrphanedSurfaceTrims';
import { edgeStoresRadialRing, halfEdgesOfEdge, requireRadialEdgeOps } from '../half-edge/RadialRingCore';
import { faceHasDoubleSidedEdge } from '../half-edge/MeshKill';
import { joinCircleArcsAt } from '../half-edge/JoinCircleArcs';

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
    // The ends of the erased edges: an arc a line or arc split where it
    // touched is whole again once that line or arc goes
    // (https://github.com/commonplace-technologies/kernel/issues/1797), as
    // a straight edge is by the collinear heal.
    const ends = new Set<Vertex>();
    for (const id of ids) {
        const he = mesh.halfEdges.get(id);
        if (!he) continue;
        ends.add(he.vertex);
        if (he.twin) ends.add(he.twin.vertex);
    }
    const result = eraseEdgeSetByRoute(mesh, ids, keepUnhealed);
    if (keepUnhealed) ends.delete(keepUnhealed);
    joinCircleArcsAt(mesh, ends);
    return result;
}

function eraseEdgeSetByRoute(mesh: HalfEdgeMesh, ids: ReadonlySet<string>, keepUnhealed: Vertex | null): EraseEdgesResult {
    // ADR-080 Phase 1 — a z=0 sketch-plane erase routes segment-removal
    // through the arrangement sync: faces DERIVE from the cell-diff (the
    // KEF-merge / face-kill / slit-unthread semantics of the legacy path
    // are what the diff produces structurally). Returns null — and the
    // legacy path runs unchanged — when any target is off-plane/curved,
    // or the plane fails the purity gate (solids, entangled 3D geometry).
    const routed = tryArrangementErase(mesh, ids, keepUnhealed);
    if (!routed) {
        // Plan 080 P4: an erase that merges nothing (free wires, edges
        // between faces on planes of their own) kills, and needs no
        // per-edge classification.
        const killed = eraseWithoutMerge(mesh, ids, keepUnhealed);
        if (killed) {
            tallyEngine(killed.facesDeleted > 0 ? 'erase:kill' : 'erase:wire');
            killed.facesDeleted += releaseOrphanedSurfaceTrims(mesh).facesRemoved;
            return killed;
        }
        // A selection that mixes the two: the merges first, each through
        // the arrangement, then the rest, which merges nothing. Removing
        // them together from the plane gives the same faces. So does one
        // whose merges are in more than one sheet (a line across the panes
        // of a divided opening and on across the face round it).
        const parts = splitByMerge(mesh, ids) ?? splitBySheet(mesh, ids);
        if (parts) {
            // The per-op postcondition runs once the whole set is erased,
            // as `eraseEdgeByEdge` runs it: the merges alone can leave a
            // face that the rest's erase puts right (a line taken in
            // pieces, 3D corpus seed 63971448 (#919)).
            const hook = HalfEdgeMesh.debugEdgeConstructionValidator;
            HalfEdgeMesh.debugEdgeConstructionValidator = null;
            let merged: EraseEdgesResult;
            let rest: EraseEdgesResult;
            try {
                merged = eraseEdgeSet(mesh, parts.first, keepUnhealed);
                rest = eraseEdgeSet(mesh, new Set([...parts.rest].filter((id) => mesh.halfEdges.has(id))), keepUnhealed);
            } finally {
                HalfEdgeMesh.debugEdgeConstructionValidator = hook;
            }
            hook?.(mesh, 'eraseEdges');
            return {
                edgesErased: merged.edgesErased + rest.edgesErased,
                facesMerged: merged.facesMerged + rest.facesMerged,
                facesDeleted: merged.facesDeleted + rest.facesDeleted,
            };
        }
        if (CHECK_LOCAL_READS && [...ids].some((id) => needsFlatMerge(mesh, mesh.halfEdges.get(id))) && !wireEndsInsideEdge(mesh)) {
            throw new Error('eraseEdges: an edge with one flat plane on both sides that no arrangement route took');
        }
        tallyEngine('erase:edges');
        if (engineTallyOn()) tallyEngine(`erase:edges:${erasedKinds(mesh, ids)}`);
        return eraseEdgeByEdge(mesh, ids, keepUnhealed);
    }
    tallyEngine('erase:routed');
    routed.facesDeleted += releaseOrphanedSurfaceTrims(mesh).facesRemoved;
    return routed;
}

/**
 * Has the edge one flat plane on both sides: two faces on it to merge, or
 * one face whose two loops it divides (a line across an opening)?
 */
function needsFlatMerge(mesh: HalfEdgeMesh, he: HalfEdge | undefined): boolean {
    const a = he?.face, b = he?.twin?.face;
    if (!he || !a || !b || edgeStoresRadialRing(he)) return false;
    return a === b ? flatFaceNormal(mesh, a) !== null : facesAreCoplanarFlat(mesh, a, b);
}

/**
 * Does a loose line end inside a straight edge that has no vertex there? A
 * draw between raw points leaves one (a tool resolves its ends first,
 * `resolveDrawVertex`): the arrangement cannot read that plane, and the
 * erase goes edge by edge.
 */
function wireEndsInsideEdge(mesh: HalfEdgeMesh): boolean {
    const tol = planeTolerance(mesh, []);
    const ends = new Set([...mesh.halfEdges.values()].filter(isDetachedWire).map((h) => h.vertex));
    return [...mesh.halfEdges.values()].some((h) => {
        if (h.curve.type !== 'line' || !h.twin) return false;
        const a = h.twin.vertex.position;
        const d = h.vertex.position.clone().sub(a);
        const len = d.length();
        if (!(len > 2 * tol)) return false;
        d.divideScalar(len);
        return [...ends].some((v) => {
            const x = v.position.clone().sub(a);
            const t = x.dot(d);
            return t > tol && t < len - tol && x.addScaledVector(d, -t).length() <= tol;
        });
    });
}

/** An erase taken in two: `first`, then what is left of `rest`. */
interface EraseParts { first: Set<string>; rest: Set<string> }

/**
 * `ids` split into the edges that need a merge (two faces on one plane,
 * or one face on both sides) and those that merge nothing (an edge with
 * more than two uses among them: every face on it goes), when it holds
 * both; `null` otherwise.
 */
function splitByMerge(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): EraseParts | null {
    const merge = new Set<string>();
    const kill = new Set<string>();
    for (const id of ids) {
        const he = mesh.halfEdges.get(id);
        if (!he) continue;
        const a = he.face, b = he.twin?.face;
        (a && b && !edgeStoresRadialRing(he) && (a === b || facesAreCoplanarFlat(mesh, a, b)) ? merge : kill).add(id);
    }
    return merge.size > 0 && kill.size > 0 ? { first: merge, rest: kill } : null;
}

/**
 * `ids` split into the edges of one sheet of flat faces, joined by edges
 * with two uses, and the rest, when it holds both; `null` otherwise.
 */
function splitBySheet(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): EraseParts | null {
    const faceOf = (id: string) => mesh.halfEdges.get(id)?.face ?? null;
    const seed = [...ids].map(faceOf).find((f) => f !== null);
    const sheet = seed && collectCluster(mesh, seed, planeTolerance(mesh, []));
    if (!sheet) return null;
    const first = new Set<string>();
    const rest = new Set<string>();
    for (const id of ids) {
        const f = faceOf(id);
        (f && sheet.faceIds.has(f.id) ? first : rest).add(id);
    }
    return first.size > 0 && rest.size > 0 ? { first, rest } : null;
}

/**
 * The kinds of edge `ids` names, for the engine tally of an erase that
 * reached {@link eraseEdgeByEdge}.
 */
function erasedKinds(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): string {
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
 * The erase one edge at a time, each by its own classification
 * (`eraseOne`): the path {@link eraseEdges} takes for an edge with more
 * than two uses, and for whatever else the arrangement declines. No edge
 * that merges flat faces comes here (plan 080 P7, checked under vitest).
 * Exported so tests can compare the two routes directly.
 * @internal
 */
export function eraseEdgeByEdge(mesh: HalfEdgeMesh, ids: ReadonlySet<string>, keepUnhealed: Vertex | null = null): EraseEdgesResult {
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
        result = eraseEdgeByEdgeUnhooked(mesh, ids, keepUnhealed);
    } finally {
        HalfEdgeMesh.debugEdgeConstructionValidator = hook;
    }
    hook?.(mesh, 'eraseEdges');
    return result;
}

function eraseEdgeByEdgeUnhooked(mesh: HalfEdgeMesh, ids: ReadonlySet<string>, keepUnhealed: Vertex | null): EraseEdgesResult {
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
    // A corner between two arcs of one circle heals the same way.
    if (mesh.vertices.has(v.id)) joinCircleArcsAt(mesh, [v]);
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
        // loop it divided (the inverse of drawing it): E −1, H −1.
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

