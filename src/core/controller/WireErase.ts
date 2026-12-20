/**
 * The erase of free wires (plan 080 P4): edges with no face on any use.
 * No face is bounded by a wire, so taking one out changes no face: the
 * edge leaves both vertex rings, an end with nothing else on it goes,
 * and an end left a straight pass-through between two lines is healed,
 * as every other erase heals it.
 *
 * `EraseController.eraseEdges` takes this route when the planar
 * arrangement declines and every edge asked for is a free wire (a
 * polyline off any plane, the leftovers of a face that died).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { isDetachedWire, removeFromRing } from '../half-edge/VertexRing';
import { deletePair, unthreadWirePair } from '../half-edge/WireSurgery';
import { edgeStoresRadialRing, halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { MergeController } from './MergeController';
import type { EraseEdgesResult } from './EraseController';

/**
 * The live edges `ids` name, each once (by any of its half-edges), when
 * every one is a free wire; `null` when any is not (a face on a use, a
 * stored radial ring, a half with no twin), or when none is live.
 */
function freeWireTargets(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): HalfEdge[] | null {
    const targets: HalfEdge[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
        const he = mesh.halfEdges.get(id);
        if (!he || seen.has(he.id)) continue;
        if (!he.twin || he.face || he.twin.face || edgeStoresRadialRing(he)) return null;
        for (const x of halfEdgesOfEdge(he)) seen.add(x.id);
        targets.push(he);
    }
    return targets.length > 0 ? targets : null;
}

/**
 * Erase the free wires `ids` names, or return `null` (and change nothing)
 * when any of them is not one. `keepUnhealed` is the vertex a vertex-erase
 * is taking apart: no heal takes it.
 * @internal
 */
export function eraseFreeWires(
    mesh: HalfEdgeMesh,
    ids: ReadonlySet<string>,
    keepUnhealed: Vertex | null = null,
): EraseEdgesResult | null {
    const targets = freeWireTargets(mesh, ids);
    if (!targets) return null;
    const ends = new Map<string, Vertex>();
    let edgesErased = 0;
    for (const he of targets) {
        // An earlier heal can have joined this wire into a longer one.
        if (mesh.halfEdges.get(he.id) !== he) continue;
        const twin = he.twin!;
        const [a, b] = [twin.vertex, he.vertex];
        if (isDetachedWire(he)) {
            removeFromRing(he);
            removeFromRing(twin);
        } else {
            unthreadWirePair(he, twin);
        }
        deletePair(mesh, he, twin);
        edgesErased++;
        for (const v of [a, b]) {
            if (mesh.vertices.get(v.id) !== v) continue;
            if (v.halfEdge === null) {
                mesh.spatialIndex.remove(v.id);
                mesh.vertices.delete(v.id);
            } else if (v !== keepUnhealed) {
                ends.set(v.id, v);
            }
        }
    }
    // An end left between two straight edges is a pass-through: heal it,
    // and give a flat face that gets its fourth edge back its ruled
    // descriptor (ADR-003), as the other erases do.
    const live = [...ends.values()].filter((v) => mesh.vertices.get(v.id) === v);
    const flat = new Set<Face>();
    for (const h of mesh.halfEdges.values()) {
        if (h.face && h.face.surface.kind === 'planar' && live.includes(h.vertex)) flat.add(h.face);
    }
    new MergeController(mesh).mergeCollinearEdges(new Set(live.map((v) => v.id)));
    for (const f of flat) {
        if (mesh.faces.has(f.id) && (f.surface.kind === 'planar' || f.surface.kind === 'ruled')) {
            f.surface = makeQuadRuledSurface(mesh.getFaceEdges(f, 'outer'));
        }
    }
    return { edgesErased, facesMerged: 0, facesDeleted: 0 };
}
