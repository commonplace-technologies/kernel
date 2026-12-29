/**
 * Whether a run of edges lies along a face's outline in a straight line.
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { Vector3 } from '../math/linear';

/**
 * Whether `run`, edges in order end to end, is one edge of `face`'s outer
 * outline, or straight edges of it on one line (within `band` of it, in
 * the plane of normal `normal`). A loop that closes on such a run with an
 * arc lies beside the face: no notch or hole of the face is between them.
 * @internal
 */
export function straightRunOfOutline(mesh: HalfEdgeMesh, face: Face, run: readonly HalfEdge[], normal: Vector3, band: number): boolean {
    if (run.length === 0) return false;
    const outline = new Set<HalfEdge | null>(mesh.getFaceHalfEdges(face, 'outer').flatMap((h) => [h, h.twin]));
    if (!run.every((h) => outline.has(h))) return false;
    if (run.length === 1) return true;
    const from = run[0].twin!.vertex.position;
    const across = normal.clone().cross(run[0].vertex.position.clone().sub(from)).normalize();
    return run.every((h) => h.curve.type === 'line' && Math.abs(across.dot(h.vertex.position.clone().sub(from))) <= band);
}
