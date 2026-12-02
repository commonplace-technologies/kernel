/**
 * MeshConnectivity — connected-component counting and collection.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { collectVertexFans, facesAroundEdge, halfEdgesOfEdge } from './RadialRingCore';
import type { HalfEdgeMesh, Face } from './HalfEdgeMesh';

/**
 * Number of connected manifold components (disjoint shells) in the mesh.
 * Two faces belong to the same component when they share at least one
 * edge — i.e. one face's half-edge has a twin whose face is the other.
 * Inner loops participate in adjacency the same way as outer loops, so a
 * plug face inside an annulus' hole is counted in the same component as
 * the annulus.
 *
 * Faces with `outerLoop === null` (transient construction state) are
 * treated as singleton components.
 *
 * Used for diagnostics/bug reports — answers "how many distinct shells
 * are in this mesh" without depending on scene-graph state.
 *
 * @internal
 */
export function countConnectedComponents(mesh: HalfEdgeMesh): number {
    // Build face-to-face adjacency by walking `halfEdges` directly
    // and consulting `he.face` + `he.twin?.face`. Avoids
    // `getFaceEdges` / `outerLoop`-`next` traversal so the
    // diagnostic stays robust on the very meshes the
    // host's watchdog files reports about — broken loop pointers
    // (e.g. `next === null` mid-loop, stale `outerLoop`) would
    // otherwise stop traversal and either throw or undercount.
    // Mirrors the host watchdog's component count on a mesh's JSON.
    if (mesh.faces.size === 0) return 0;

    const adj = new Map<Face, Set<Face>>();
    for (const face of mesh.faces.values()) adj.set(face, new Set());

    for (const he of mesh.halfEdges.values()) {
        const f = he.face;
        const tf = he.twin?.face;
        if (!f || !tf || f === tf) continue;
        adj.get(f)?.add(tf);
        adj.get(tf)?.add(f);
    }

    const visited = new Set<Face>();
    let count = 0;
    for (const face of mesh.faces.values()) {
        if (visited.has(face)) continue;
        count++;
        visited.add(face);
        const stack: Face[] = [face];
        while (stack.length > 0) {
            const curr = stack.pop()!;
            for (const n of adj.get(curr) ?? []) {
                if (visited.has(n)) continue;
                visited.add(n);
                stack.push(n);
            }
        }
    }
    return count;
}

/** @internal */
export function getConnectedComponent(mesh: HalfEdgeMesh, startId: string): Set<string> {
    const visited = new Set<string>();
    const stack: string[] = [startId];

    // Bound the walker. The outer BFS/DFS uses
    // `visited` to dedupe at dequeue, so a well-formed graph
    // closes after O(V + E + F) iterations. BUT the *inner*
    // vertex-circulation `do…while` walks via the standard DCEL
    // step `h = h.twin.next` and only closes when it reaches
    // `v.halfEdge`. A transient mid-mutation state from
    // `sortEdgesAtVertex` (called by `linkEdgePairAtVertex`
    // during `makeArcEdgeWithCrossings`)
    // can leave that rotation chasing a chain that never
    // returns — every step here pushes THREE ids onto `stack`,
    // so the unbounded inner walk grows `stack` past 2^32
    // elements and `Array.push` throws `RangeError: Invalid
    // array length`, crashing the renderer at paint time
    // (arc-arc authoring → the scene graph
    // → splitDisjointShells → findDisjointFaceShells → here).
    //
    // Same family as `getFaceHalfEdges`, `getFaceVertices`,
    // `findHalfEdge` and `findCommonFace`; identical defense —
    // bound both the outer walk and every nested rotation. Since
    // ADR-109 phase 3 a nested rotation that does not close throws
    // `VertexRingCorruption` instead of returning a partial
    // component; the paint-time caller (`findDisjointFaceShells`)
    // catches it, so a corrupt ring still cannot take the tab down.
    // The outer bound keeps its warning: it guards the BFS, not a
    // ring.
    const totalIds =
        mesh.vertices.size + mesh.halfEdges.size + mesh.faces.size;
    // Inner bound: vertex-rotation step count. A well-formed
    // rotation closes in at most `halfEdges.size` steps.
    const maxInnerSteps = mesh.halfEdges.size + 1;
    // Outer bound: each iteration either dequeues a fresh id
    // (≤ `totalIds` of these) or a duplicate (deduped & skipped).
    // The total number of pushes is bounded by the total work
    // done at each "fresh" visit: vertex visits push up to
    // 3 × maxInnerSteps items, edge visits push 6 items, face
    // visits push up to 4 × maxInnerSteps items (one per face
    // boundary half-edge). Bound generously by
    // `totalIds × (4 × maxInnerSteps + 8) + 1` — never trips on
    // a well-formed mesh; trips fast on a runaway. Add `+ 1` so
    // the single-id start case on an empty mesh still runs once.
    const maxOuterSteps = totalIds * (4 * maxInnerSteps + 8) + 1;
    let outerSteps = 0;

    while (stack.length > 0) {
        if (++outerSteps > maxOuterSteps) {
            const msg = `getConnectedComponent: outer walk exceeded ${maxOuterSteps} steps without termination — corrupted topology (likely from a recent topology op).`;
            if (mesh.onWarning) mesh.onWarning(msg);
            else console.warn(msg);
            break;
        }
        const id = stack.pop()!;
        if (visited.has(id)) continue;
        visited.add(id);

        if (mesh.vertices.has(id)) {
            // Vertex: add connected edges
            const v = mesh.vertices.get(id)!;
            if (v.halfEdge) {
                // ADR-109 phase 3 — a ring that does not close is
                // corruption, reported by `VertexRingCorruption`
                // rather than cut short into a partial component.
                // ADR-110 phase 2 — every fan at `v` (D4), and every
                // half of each edge (all its uses).
                for (const fan of collectVertexFans(v, maxInnerSteps, 'getConnectedComponent')) {
                    for (const h of fan) {
                        stack.push(h.id); // Add edges
                        // stack.push(h.face.id); // Faces are connected via edges
                        for (const x of halfEdgesOfEdge(h)) if (x !== h) stack.push(x.id);
                        stack.push(v.id); // h's origin (`h.twin.vertex`)
                    }
                }
            }
        } else if (mesh.halfEdges.has(id)) {
            // Edge: add vertices and faces. ADR-110 phase 2: every
            // half of the edge (all its uses), and every face on it.
            const e = mesh.halfEdges.get(id)!;
            stack.push(e.vertex.id);
            for (const x of halfEdgesOfEdge(e)) {
                if (x === e) continue;
                stack.push(x.id);
                stack.push(x.vertex.id);
            }
            for (const f of facesAroundEdge(e)) stack.push(f.id);
        } else if (mesh.faces.has(id)) {
            // Face: add edges. Route through the bounded
            // `getFaceHalfEdges` rather than the legacy
            // unbounded `getFaceEdges` so a corrupted face
            // boundary doesn't smuggle an unbounded inner walk
            // into the outer loop.
            //
            // EVERY loop, inner loops included. A face is joined to
            // whatever lies across a hole's rim exactly as it is to
            // whatever lies across its outer boundary, and the edge
            // branch above already steps from a rim half-edge to the
            // holed face. Walking the outer loop only made the
            // relation one-way: from a tunnel's wall the walk
            // reached the holed cap, from the cap it never reached
            // the wall, so the answer depended on the start face
            // and `findDisjointFaceShells` reported one closed shell
            // as two.
            const f = mesh.faces.get(id)!;
            const edges = mesh.getFaceHalfEdges(f, 'all');
            for (const e of edges) {
                const halves = halfEdgesOfEdge(e);
                for (const x of halves) stack.push(x.id);
                stack.push(e.vertex.id);
                for (const x of halves) if (x !== e) stack.push(x.vertex.id);
            }
        }
    }
    return visited;
}
