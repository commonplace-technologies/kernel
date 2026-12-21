/**
 * The kernel's own line draw, for tests of the kernel underneath the line
 * route: split the edges the segment crosses, then one `makeFaceEdge` per
 * piece (ADR-006 H3). This was `HalfEdgeMesh.makeFaceEdgeWithCrossings`
 * until ADR-080 W23 deleted it; the app draws every line through
 * `sketchDrawSegment`. A test of what the user gets uses that instead.
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { coincidesWithEnd, crossingsOnSharedFace, resolveCoincidentEndpoints } from './CoincidentVertices';
import { withShellClosure } from './ShellClosure';

/** @internal */
export function kernelLine(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HalfEdge[] {
    if (v1 === v2) return [];
    return withShellClosure(mesh, () => {
        [v1, v2] = resolveCoincidentEndpoints(mesh, v1, v2);
        const crossings = crossingsOnSharedFace(
            mesh, v1, v2,
            mesh.splitEdgesBySegment(v1.position, v2.position).filter((v) => !coincidesWithEnd(v, v1, v2)),
        );
        const segments: HalfEdge[] = [];
        let last = v1;
        for (const next of [...crossings, v2]) {
            if (last.id === next.id) continue;
            // (`allowDigon`: beside a curved edge between the same ends.)
            segments.push(mesh.makeFaceEdge(last, next, false, true));
            last = next;
        }
        return segments;
    });
}
