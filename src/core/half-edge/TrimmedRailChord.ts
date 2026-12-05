import { projectToRailPair } from '../math/RailPairEval';
import { railPairScale } from '../math/RailPairScale';
import { TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';
import type { Face, Vertex } from './HalfEdgeMesh';

/**
 * Does the straight chord between `v1` and `v2` leave the surface of the
 * `trimmed-rail` face `face` (a curved wall: two arcs ruled together)?
 * Two points of such a face's boundary are joined on the surface only
 * along a ruling or a curve; a straight chord between two points of an
 * arc runs under the wall, and splitting the face along it left a piece
 * whose boundary is off its surface (validator rule 21). `makeFaceEdge`
 * draws it as a line, not a split.
 * @internal
 */
export function chordLeavesTrimmedRailSurface(face: Face, v1: Vertex, v2: Vertex): boolean {
    const surface = face.surface;
    if (surface.kind !== 'trimmed-rail') return false;
    const tol = TRIM_EDGE_SAG_REL * railPairScale(surface.rails);
    if (!(tol > 0)) return false;
    const a = v1.position, b = v2.position;
    for (const t of [0.25, 0.5, 0.75]) {
        const p = a.clone().lerp(b, t);
        if (projectToRailPair(surface.rails, p).dist > tol) return true;
    }
    return false;
}
