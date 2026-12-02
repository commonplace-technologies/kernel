/**
 * The connected components of a half-edge mesh, for rule 14
 * (Euler–Poincaré) in MeshValidator.ts. Moved out of MeshValidator.ts
 * for the file-size ratchet.
 */
import type { HalfEdgeMesh, HalfEdge, Vertex, Face } from './HalfEdgeMesh';

/**
 * BFS over the half-edge twin / next graph and over isolated vertices
 * to count connected components. Used by rule 14 (Euler–Poincaré).
 *
 * Components are formed by:
 *   - vertices linked through their outgoing half-edges
 *   - half-edges linked through `twin` and `next`
 *   - faces linked through their boundary edges
 *
 * Vertices in `skip` are not seeded and never open a component of
 * their own — `computeEulerPoincareCounts` (MeshValidator.ts) passes the mesh's
 * isolated vertices, which are not cells of the complex being counted
 * (see that function for why counting them breaks `G`). They are
 * unreachable from anything else by construction, so skipping them
 * removes exactly one component each and changes nothing else.
 *
 * Equivalent to union-find over the twin / incidence graph; BFS is
 * simpler and runs in O(V + E + F) which is fine for steady-state
 * validation.
 *
 * @internal
 */
export function countConnectedComponents(mesh: HalfEdgeMesh, skip?: ReadonlySet<Vertex>): number {
    // Identity-keyed traversal (2026-09-14 perf pass): the previous
    // version pushed a fresh `{ kind, id }` object per visit and resolved
    // every id through `mesh.vertices/halfEdges/faces.get` with
    // `Set<string>` visited sets — ~100 ms per call at 12k faces, and it
    // ran on EVERY command via the shell-orientation normalizer. The
    // connectivity relation is unchanged: a vertex reaches its outgoing
    // half-edges (and their twins), a half-edge reaches its vertex, twin,
    // next, prev and face, a face reaches its outer and inner loops.
    const visitedV = new Set<Vertex>();
    const visitedH = new Set<HalfEdge>();
    const visitedF = new Set<Face>();
    let components = 0;

    // Outgoing half-edges per ORIGIN vertex. `h.vertex` is the head, so
    // the origin is `h.twin.vertex`; a twin-less half-edge is unreachable
    // from any vertex here — matching the previous behavior exactly.
    const outgoingByVertex = new Map<Vertex, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin) continue;
        const origin = h.twin.vertex;
        const list = outgoingByVertex.get(origin);
        if (list) list.push(h);
        else outgoingByVertex.set(origin, [h]);
    }

    const stackV: Vertex[] = [];
    const stackH: HalfEdge[] = [];
    const stackF: Face[] = [];

    for (const v of mesh.vertices.values()) {
        if (visitedV.has(v)) continue;
        if (skip?.has(v)) continue;
        components++;
        stackV.push(v);
        while (stackV.length > 0 || stackH.length > 0 || stackF.length > 0) {
            const vert = stackV.pop();
            if (vert) {
                if (visitedV.has(vert)) continue;
                visitedV.add(vert);
                const outgoing = outgoingByVertex.get(vert);
                if (outgoing) {
                    for (const h of outgoing) {
                        stackH.push(h);
                        if (h.twin) stackH.push(h.twin);
                    }
                }
                continue;
            }
            const h = stackH.pop();
            if (h) {
                if (visitedH.has(h)) continue;
                visitedH.add(h);
                stackV.push(h.vertex);
                if (h.twin) {
                    stackH.push(h.twin);
                    stackV.push(h.twin.vertex);
                }
                if (h.next) stackH.push(h.next);
                if (h.prev) stackH.push(h.prev);
                if (h.face) stackF.push(h.face);
                continue;
            }
            const f = stackF.pop();
            if (f) {
                if (visitedF.has(f)) continue;
                visitedF.add(f);
                if (f.outerLoop) stackH.push(f.outerLoop);
                for (const inner of f.innerLoops) stackH.push(inner);
            }
        }
    }

    return components;
}
