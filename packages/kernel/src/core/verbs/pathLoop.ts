/**
 * A closed path for `sweep`: one loop of free wire edges, every corner
 * shared by exactly two of them. The sweep welds the last station to the
 * first, so the loop has no ends; it is run from the edge the profile
 * stands on, the way the profile faces.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { edgeOf } from '../half-edge/RadialRingCore';
import { newellNormal } from '../half-edge/ShortCurvedLoop';

/**
 * A path the sweep consumes: its half-edges head to tail, the ids to clean up.
 * @internal
 */
export interface PathLoop {
    pathHalfEdges: HalfEdge[];
    pathEdgeIds: string[];
    pathVertexIds: string[];
}

/**
 * The selected wire edges as one closed loop, run from the edge nearest the
 * profile's centroid in the direction its normal points along that edge
 * (either way when the edge lies across it); `null` when the edges are not
 * one simple loop.
 * @internal
 */
export function resolveClosedPathLoop(mesh: HalfEdgeMesh, selection: ReadonlySet<string>, profileFace: Face): PathLoop | null {
    const edges = new Map<string, HalfEdge>();
    const ids = new Set<string>();
    for (const id of selection) {
        const he = mesh.halfEdges.get(id);
        if (!he || !he.twin || he.face !== null || he.twin.face !== null) continue;
        if (he.vertex === he.twin.vertex) return null;
        edges.set(edgeOf(he).id, he);
        ids.add(he.id);
        ids.add(he.twin.id);
    }
    if (edges.size < 3) return null;
    const around = new Map<Vertex, HalfEdge[]>();
    for (const he of edges.values()) {
        for (const h of [he, he.twin!]) {
            const from = h.twin!.vertex;
            const list = around.get(from) ?? [];
            list.push(h);
            around.set(from, list);
        }
    }
    if (around.size !== edges.size || [...around.values()].some((l) => l.length !== 2)) return null;

    const corners = mesh.getFaceVertices(profileFace).map((v) => v.position);
    if (corners.length === 0) return null;
    const centroid = corners.reduce((s, p) => s.add(p), new Vector3()).multiplyScalar(1 / corners.length);
    const normal = newellNormal(corners);
    let first: HalfEdge | null = null;
    let nearest = Infinity;
    for (const he of edges.values()) {
        const a = he.twin!.vertex.position;
        const ab = he.vertex.position.clone().sub(a);
        const t = Math.min(1, Math.max(0, centroid.clone().sub(a).dot(ab) / ab.lengthSq()));
        const d = a.clone().addScaledVector(ab, t).distanceTo(centroid);
        if (d < nearest) {
            nearest = d;
            first = ab.dot(normal) < 0 ? he.twin! : he;
        }
    }
    if (!first) return null;

    const path: HalfEdge[] = [first];
    for (let h = first; path.length <= edges.size;) {
        const next = around.get(h.vertex)!.find((n) => n !== h.twin)!;
        if (next === first) break;
        path.push(next);
        h = next;
    }
    if (path.length !== edges.size || around.get(path[path.length - 1].vertex)!.indexOf(first) < 0) return null;
    return { pathHalfEdges: path, pathEdgeIds: [...ids], pathVertexIds: path.map((h) => h.twin!.vertex.id) };
}
