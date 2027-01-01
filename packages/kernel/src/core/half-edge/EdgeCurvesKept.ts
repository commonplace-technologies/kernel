/**
 * The curves of an edge about to be split, for when the split is undone.
 * `killVertex` rejoins two pieces as topology and leaves each half with the
 * curve of its own piece: on a straight edge that is the edge, on an arc it
 * is a part of it, which no longer ends at the edge's vertices. The records
 * themselves are kept, not copies: none is written in place
 * (`EdgeCurveCopy.ts`), and every use of an edge holds the same one.
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { collectRadialRing } from './RadialRingCore';

/**
 * Remember the curves of `edges`, every use of them, and return what puts
 * them back once each edge is whole again.
 * @internal
 */
export function keepEdgeCurves(mesh: HalfEdgeMesh, edges: readonly HalfEdge[]): () => void {
    const kept = edges.flatMap((e) => collectRadialRing(e, mesh.loopWalkBound(), 'keepEdgeCurves')
        // The half of each use that runs as `e` does: a split leaves it its start.
        .map((u) => (u === e || e.vertex === e.twin!.vertex || u.vertex === e.vertex ? u : u.twin!))
        .map((u) => ({ u, curve: u.curve, back: u.twin!.curve })));
    return () => {
        for (const { u, curve, back } of kept) {
            u.curve = curve;
            if (u.twin) u.twin.curve = back;
        }
    };
}
