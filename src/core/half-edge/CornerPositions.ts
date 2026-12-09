import type { Vector3 } from '../math/linear';
import type { Vertex } from './HalfEdgeMesh';

/**
 * Where a trial move would put a vertex, or `undefined` where it stays:
 * a predicate asked about corners nobody has moved yet reads them here
 * instead of writing them into the mesh and back (a trial
 * write is a write, journaled and counted, and a replayed undo step then
 * no longer stands at its state).
 * @internal
 */
export type CornerPositions = (v: Vertex) => Vector3 | undefined;

/**
 * `verts`, each at `at(v)` when that gives a point: the vertex itself
 * behind its own `position`, so whatever else is read of it reads through.
 * @internal
 */
export function cornersAt(verts: Vertex[], at: CornerPositions | undefined): Vertex[] {
    if (!at) return verts;
    return verts.map((v) => {
        const p = at(v);
        return p ? Object.create(v, { position: { value: p, enumerable: true } }) as Vertex : v;
    });
}
