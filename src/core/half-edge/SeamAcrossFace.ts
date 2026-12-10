/**
 * A seam edge of one operand of the exact Boolean that lies across a face
 * of the other, which has no edge under it: the two faces lie on one
 * surface over part of each (a pushed wall on a plate's side wall over the
 * plate's thickness, ABC 00064638), an overlap the face × face solve does
 * not find where neither face lies wholly on the other. The edge is
 * imprinted on that face as it stands, so the seam has its partner. Read
 * only for seams left unpartnered, so nothing that pairs today changes.
 * A face carried by rails is left alone: a cut across its rulings leaves
 * pieces no rail pair carries, which are not paper (verb fuzzer, Bake
 * Union seed 2: the Boolean's other routes unite those operands). A
 * straight seam along one of its rulings is imprinted: each piece keeps
 * its own stretch of the rails.
 *
 * @module
 */
import { tubeOf } from './ImprintTubes';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { imprint, loopCurves } from './Imprint';
import { edgeOnSurfaceOf, loopEdges } from './TangentContact';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { type RailPairValue, projectToRailPair } from '../math/RailPairEval';
import type { Vector3 } from '../math/linear';

const RAIL_KINDS: ReadonlySet<string> = new Set(['ruled', 'developable-bezier', 'host-patch', 'trimmed-rail']);

/**
 * Is the face carried by rails, and not flat, with `h` not along one of
 * its rulings? A cut along a ruling leaves each piece its own stretch of
 * the rails (a box face's edge on a cylinder's wall, where the box was cut
 * from that cylinder: fuzz hunt fb9ff3ce53).
 */
function curvedRails(f: Face, faces: ReadonlyMap<string, Face>, h: HalfEdge): boolean {
    if (!RAIL_KINDS.has(f.surface.kind)) return false;
    const m = cachedFaceModel(f, { faces }, faceModel);
    if (typeof m === 'string') return true;
    if (m.plane) return false;
    return !(h.curve.type === 'line' && m.railValue && alongRuling(m.railValue, h.twin?.vertex.position ?? h.vertex.position, h.vertex.position));
}

/** Both ends of a straight edge project to one ruling of the rail pair (to the parameter resolution). */
function alongRuling(s: RailPairValue, p: Vector3, q: Vector3): boolean {
    const a = projectToRailPair(s, p);
    const b = projectToRailPair(s, q, a);
    const du = Math.abs(b.u - a.u);
    return Math.min(du, Math.abs(1 - du)) <= RULING_PARAM && Math.abs(b.v - a.v) > RULING_PARAM;
}

/** How near in `u` two points are on one ruling. */
const RULING_PARAM = 1e-7;

/**
 * Imprint each of `lonely` (edges of `other`) on the face of `mesh` whose
 * surface holds it, where the imprint cuts that face. Returns how many
 * were imprinted.
 * @internal
 */
export function imprintSeamsAcrossFaces(
    mesh: HalfEdgeMesh, other: HalfEdgeMesh, lonely: readonly HalfEdge[], faces: ReadonlyMap<string, Face>, tol: number,
): number {
    let n = 0;
    for (const h of lonely) {
        const from = h.face ?? h.twin?.face;
        if (!from) continue;
        const k = loopEdges({ mesh: other, face: from }).findIndex((e) => e === h || e === h.twin);
        const ic = k < 0 ? undefined : loopCurves(other, from)?.[k];
        if (!ic) continue;
        const hosts = [...mesh.faces.values()].filter((f) => !curvedRails(f, faces, h) && edgeOnSurfaceOf(other, h, { mesh, face: f }, faces, Math.max(tol, tubeOf(h))));
        if (hosts.length === 0) continue;
        if (imprint(mesh, [ic], hosts).faces.some((r) => r.edges.length > 0)) n++;
    }
    return n;
}
