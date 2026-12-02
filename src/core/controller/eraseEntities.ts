/**
 * Erase faces, edges and vertices of one mesh by id: the one body behind
 * the host's Delete (the scoped delete, Cut) and the kernel's
 * public `erase` verb, so the two cannot drift apart.
 *
 * The order is the Delete gesture's: edges first, through the erase
 * operators (`EraseController.eraseEdges`: a wire leaves, an edge between
 * two coplanar flat faces merges them, any other bounding edge takes its
 * faces with it, their other edges left as wires); then vertices
 * (`eraseVertices`: a collinear joint heals, any other vertex takes its
 * edges with it); then faces (`HalfEdgeMesh.deleteEntities`: the face
 * goes, its edges stay). An id an earlier step consumed is skipped.
 *
 * The erase operators load off first paint, so they come
 * in through `operators`, asked for only when an edge or a vertex is to
 * be erased.
 * @internal
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { EraseEdgesResult, EraseVerticesResult } from './EraseController';

/**
 * The erase operators `eraseKernelEntities` composes.
 * @internal
 */
export interface EraseOperators {
    eraseEdges(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): EraseEdgesResult;
    eraseVertices(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): EraseVerticesResult;
}

/**
 * What an erase did, counted.
 * @internal
 */
export interface EraseCounts {
    /** Edges (half-edge pairs) removed, those a vertex took with it included. */
    readonly edgesErased: number;
    /** Vertices removed. */
    readonly verticesErased: number;
    /** Of those, the collinear joints healed: the two edges at it became one. */
    readonly verticesHealed: number;
    /** Two coplanar flat faces made one, where an edge between them was erased. */
    readonly facesMerged: number;
    /** Faces removed: named outright, or taken with an erased edge of their boundary. */
    readonly facesDeleted: number;
}

/**
 * Erase `ids` (face, half-edge and vertex ids of `mesh`; unknown ids are
 * skipped) in place. The caller wraps it in its undo step.
 * @internal
 */
export function eraseKernelEntities(mesh: HalfEdgeMesh, ids: ReadonlySet<string>, operators: () => EraseOperators): EraseCounts {
    const edgeIds = new Set<string>();
    const vertexIds = new Set<string>();
    const otherIds = new Set<string>();
    for (const id of ids) {
        if (mesh.halfEdges.has(id)) edgeIds.add(id);
        else if (mesh.vertices.has(id)) vertexIds.add(id);
        else otherIds.add(id);
    }
    let edgesErased = 0;
    let verticesErased = 0;
    let verticesHealed = 0;
    let facesMerged = 0;
    let facesDeleted = 0;
    if (edgeIds.size > 0 || vertexIds.size > 0) {
        const { eraseEdges, eraseVertices } = operators();
        if (edgeIds.size > 0) {
            const r = eraseEdges(mesh, edgeIds);
            edgesErased += r.edgesErased; facesMerged += r.facesMerged; facesDeleted += r.facesDeleted;
        }
        if (vertexIds.size > 0) {
            const r = eraseVertices(mesh, vertexIds);
            edgesErased += r.edgesErased; facesMerged += r.facesMerged; facesDeleted += r.facesDeleted;
            verticesErased += r.verticesErased; verticesHealed += r.verticesHealed;
        }
    }
    if (otherIds.size > 0) {
        const facesBefore = mesh.faces.size;
        mesh.deleteEntities(otherIds);
        facesDeleted += Math.max(0, facesBefore - mesh.faces.size);
    }
    return { edgesErased, verticesErased, verticesHealed, facesMerged, facesDeleted };
}
