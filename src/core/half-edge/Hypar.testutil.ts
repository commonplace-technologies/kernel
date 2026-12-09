/**
 * A twisted quad fixture, shared by kernel tests and the Circle tool's
 * curved-host tests (a host test re-exports it).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';

/**
 * A twisted quad (hyperbolic paraboloid) — non-developable. Local frame;
 * `z` runs 0 → 2 across it.
 * @internal
 */
export function addHypar(mesh: HalfEdgeMesh): Face {
    const cs = [new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(4, 4, 2), new Vector3(0, 4, 0)];
    const first = mesh.addVertex(cs[0]);
    let prev = first;
    for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, cs[i]).vertex;
    mesh.makeFaceEdge(prev, first);
    const hypar = [...mesh.faces.values()].find((f) => hasRails(f.surface));
    if (!hypar) throw new Error('addHypar: no rail face');
    return hypar;
}

