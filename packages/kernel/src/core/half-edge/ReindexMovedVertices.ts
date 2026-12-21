/**
 * Re-index a mesh's spatial index after vertices moved: every edge and
 * face around them. A mesh operation (the transforms, the Fold verb), so
 * it lives in the kernel; `scene/TransformCore` re-exports it.
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { collectVertexFans, halfEdgesOfEdge } from './RadialRingCore';

/**
 * Re-index `vertices` and every edge and face around them after they moved.
 * @internal
 */
export function reindexMovedVertices(mesh: HalfEdgeMesh, vertices: ReadonlySet<string>): void {
    for (const vId of vertices) {
        const v = mesh.vertices.get(vId);
        if (!v) continue;
        // The vertex's own entry first (an isolated vertex has no edges).
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        if (!v.halfEdge) continue;
        // ADR-110 phase 2: every fan at `v`, every half of each edge.
        for (const fan of collectVertexFans(v, mesh.loopWalkBound(), 'updateSpatialIndexForVertices')) {
            for (const h of fan) {
                for (const x of halfEdgesOfEdge(h)) {
                    const startV = x.twin ? x.twin.vertex : x.vertex;
                    const endV = x.vertex;
                    mesh.spatialIndex.update({
                        id: x.id, position: startV.position, type: 'edge', start: startV.position, end: endV.position,
                    } as Parameters<HalfEdgeMesh['spatialIndex']['update']>[0]);
                }
            }
        }
    }
    const updatedFaces = new Set<string>();
    for (const vId of vertices) {
        const v = mesh.vertices.get(vId);
        if (!v || !v.halfEdge) continue;
        for (const fan of collectVertexFans(v, mesh.loopWalkBound(), 'updateSpatialIndexForVertices')) {
            for (const h of fan) {
                if (h.face && !updatedFaces.has(h.face.id)) {
                    updatedFaces.add(h.face.id);
                    mesh.reindexFace(h.face);
                }
            }
        }
    }
}
