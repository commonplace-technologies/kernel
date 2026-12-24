/**
 * Whether the lines a split would take into a flat face's new outline
 * cross that outline. `makeFaceEdge` splits a face along a chord to the
 * tip of a run of loose lines drawn into the face; the run becomes part of
 * the new loops. A run that leaves the face across its edge, with no
 * vertex where it crosses, then makes a loop that crosses itself
 * (validator rule 8g; fuzz hunt bucket 2f372b6604: a line from an
 * octagon's corner bent out past the octagon's far side and back to its
 * middle, then a chord from another corner to that middle).
 */
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { segmentCrossesFlatFaceLoop } from './HoleBridge';
import { collectVertexRing } from './VertexRing';

/** The far ends of the loose lines (no face on either side) at `v`. */
function looseNeighbors(mesh: HalfEdgeMesh, v: Vertex): Vertex[] {
    if (!v.halfEdge) return [];
    return collectVertexRing(v, mesh.loopWalkBound(), 'wireRunCrossesFlatFaceLoop')
        .filter((h) => !h.face && !h.twin?.face)
        .map((h) => h.vertex);
}

/**
 * Does the run of loose lines from an end of the chord `v1 → v2` that is
 * not on `face`'s loops back to those loops cross a loop of the flat face
 * `face` ({@link segmentCrossesFlatFaceLoop}, segment by segment)? The run
 * is followed through vertices with exactly two loose lines; it stops at a
 * vertex of the face's loops, a tip, or a fork. `false` for a face that is
 * not flat.
 * @internal
 */
export function wireRunCrossesFlatFaceLoop(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const onLoops = new Set(mesh.getFaceVertices(face, 'all'));
    for (const end of [v1, v2]) {
        let prev: Vertex | null = null;
        let v = end;
        const seen = new Set<Vertex>();
        while (!onLoops.has(v) && !seen.has(v)) {
            seen.add(v);
            const next = looseNeighbors(mesh, v).filter((w) => w !== prev && w !== (v === v1 ? v2 : v === v2 ? v1 : null));
            if (next.length !== 1) break;
            if (segmentCrossesFlatFaceLoop(mesh, face, v, next[0])) return true;
            prev = v;
            v = next[0];
        }
    }
    return false;
}
