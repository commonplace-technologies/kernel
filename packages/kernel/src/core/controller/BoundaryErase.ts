/**
 * The erase that merges nothing (plan 080 P4): every edge asked for is a
 * free wire, or a boundary whose faces each lie on a plane of their own
 * (an edge of a solid, between two faces at an angle; the open edge of a
 * sheet). A face cannot outlive its boundary, so every face on such an
 * edge dies, as it does when the edge is taken out of each face's plane
 * arrangement; its other edges stay, as wires. A free wire bounds no face,
 * so taking it out changes none. Then each edge leaves both vertex rings,
 * an end with nothing left on it goes, and an end left a straight
 * pass-through is healed.
 *
 * The heal runs once every edge is gone, so the result does not depend
 * on the order the edges are named in.
 *
 * `EraseController.eraseEdges` takes this route when the planar
 * arrangement declines. It declines (returns `null`, changing nothing)
 * when an edge needs a merge (two faces on one plane), has one face on
 * both sides (a line across an opening), has more than two uses, or has
 * no twin: the legacy erase takes those.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { isDetachedWire, removeFromRing } from '../half-edge/VertexRing';
import { deletePair, demoteFaceToWires, unthreadWirePair } from '../half-edge/WireSurgery';
import { edgeStoresRadialRing, halfEdgesOfEdge, requireRadialEdgeOps } from '../half-edge/RadialRingCore';
import { MergeController } from './MergeController';
import {
    cleanupOrphanVertex,
    detachFreed,
    detachFreeWires,
    faceLoopHalves,
    facesAreCoplanarFlat,
    planarFacesAt,
    refreshFlatSurface,
    storedRingsOf,
} from './EraseSurgery';
import type { EraseEdgesResult } from './EraseController';

/**
 * The live edges `ids` names, each once, and the faces on them, when no
 * edge needs a merge; `null` otherwise (see the module comment).
 */
function plan(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): { targets: HalfEdge[]; dying: Face[] } | null {
    const targets: HalfEdge[] = [];
    const dying = new Set<Face>();
    const seen = new Set<string>();
    for (const id of ids) {
        const he = mesh.halfEdges.get(id);
        if (!he || seen.has(he.id)) continue;
        if (!he.twin || edgeStoresRadialRing(he)) return null;
        const a = he.face, b = he.twin.face;
        if (a && b && (a === b || facesAreCoplanarFlat(mesh, a, b))) return null;
        for (const x of halfEdgesOfEdge(he)) seen.add(x.id);
        if (a) dying.add(a);
        if (b) dying.add(b);
        targets.push(he);
    }
    return targets.length > 0 ? { targets, dying: [...dying] } : null;
}

/**
 * Erase the edges `ids` names when none of them needs a merge, or return
 * `null` (and change nothing). `keepUnhealed` is the vertex a vertex-erase
 * is taking apart: no heal takes it.
 * @internal
 */
export function eraseWithoutMerge(
    mesh: HalfEdgeMesh,
    ids: ReadonlySet<string>,
    keepUnhealed: Vertex | null = null,
): EraseEdgesResult | null {
    const p = plan(mesh, ids);
    if (!p) return null;
    const { targets, dying } = p;
    // ADR-110 phase 4: a dying face may hold a use of an edge with more
    // than one (a fin on a box's edge); its stored ring is settled once
    // the face is gone.
    const radialRecords = dying.flatMap((f) => storedRingsOf(mesh, f));
    const dyingLoops = radialRecords.length > 0 ? dying.flatMap((f) => faceLoopHalves(mesh, f)) : [];
    for (const f of dying) demoteFaceToWires(mesh, f);

    const touched: Vertex[] = [];
    for (const he of targets) {
        const twin = he.twin!;
        touched.push(twin.vertex, he.vertex);
        if (isDetachedWire(he)) {
            removeFromRing(he);
            removeFromRing(twin);
        } else {
            unthreadWirePair(he, twin);
        }
        deletePair(mesh, he, twin);
    }
    if (radialRecords.length > 0) {
        // Limitation 22: the dying faces' other edges are detached before
        // their rings are settled (see `EraseController.eraseOne`).
        detachFreed(mesh, dyingLoops);
        requireRadialEdgeOps('eraseEdges').settleRadialRings(mesh, radialRecords);
    }
    // The dying faces' other edges bound nothing now: wires, detached.
    if (dying.length > 0) detachFreeWires(mesh);
    for (const v of touched) cleanupOrphanVertex(mesh, v);
    // An end left between two straight edges is a pass-through: heal it,
    // and give a flat face that gets its fourth edge back its ruled
    // descriptor (ADR-003), as the other erases do.
    const live = [...new Set(touched)].filter((v) => v !== keepUnhealed && mesh.vertices.get(v.id) === v);
    const healed = live.flatMap((v) => planarFacesAt(mesh, v));
    new MergeController(mesh).mergeCollinearEdges(new Set(live.map((v) => v.id)));
    for (const f of healed) refreshFlatSurface(mesh, f);
    return { edgesErased: targets.length, facesMerged: 0, facesDeleted: dying.length };
}
