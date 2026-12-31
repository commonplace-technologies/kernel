/**
 * The ends of a draw at a point where two sheets were parted (ADR-110:
 * sheets that meet at a point keep a vertex each). A draw finds the vertex
 * at a clicked point by position, so at such a point it can get a corner of
 * the sheet the line does not belong to:
 *
 * - {@link arcAtPartedCorner}: an arc drawn again over an arc of one sheet,
 *   from the other sheet's vertex at its end, is that arc (fuzz hunt bucket
 *   1481054274: a second arc over the first made the two sheets overlap).
 * - {@link cornerOnSideEnds}: a corner of one sheet that lies inside a
 *   straight side of another (the side was made whole when the two were
 *   parted, `healPassThrough`). A line from it into or along the other
 *   sheet's face is drawn from a point split on that side, the face's own
 *   (fuzz hunt bucket fb386ba876: drawn from the corner, the line lay along
 *   the side with no vertex there, and the next line across the face was
 *   refused).
 * - {@link arcEndsOnOneFace}: an arc between corners that share no face,
 *   where another vertex at one end's point shares a flat face, in the
 *   arc's plane, with the other end: the arc divides that face, so it is
 *   drawn to that face's corner (fuzz hunt bucket 4eed79017c: drawn to a
 *   tilted sheet's corner, the arc split the flat face round the wrong
 *   side). Where that point lies inside a straight side of such a face, the
 *   side is split there, as for a line (bucket 01e334dbba: drawn from an
 *   upright sheet's corner on a floor's side, the arc left the floor's
 *   inner loop outside its outline).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { activeWeldTolerance } from './Cutter';
import { verticesAt } from './CoincidentVertices';
import { coincidentArcEdge } from './MeshCurvedEdges';
import { flatFaceNormal } from './FaceRegion';
import { collectVertexFans } from './RadialRingCore';
import { TANGENT_PARALLELISM } from '../math/tolerances/shared';

/**
 * The arc already joining a vertex at `v1`'s position to one at `v2`'s that
 * is `arc`, when the pair is not `v1`, `v2` themselves (that one the draw
 * finds by itself).
 * @internal
 */
export function arcAtPartedCorner(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, arc: ArcCurve): HalfEdge | null {
    const at1 = verticesAt(mesh, v1.position, v1);
    const at2 = verticesAt(mesh, v2.position, v2);
    if (at1.length === 1 && at2.length === 1) return null;
    for (const a of at1) {
        for (const b of at2) {
            if (a === b || (a === v1 && b === v2)) continue;
            const h = coincidentArcEdge(mesh, a, b, arc);
            if (h) return h;
        }
    }
    return null;
}

/**
 * The ends to draw a straight line between. When the ends share no face and
 * one, a corner of a sheet, lies inside a straight side of a flat face at the
 * other end, that side is split there and the split point is the end;
 * `[v1, v2]` otherwise.
 * @internal
 */
export function cornerOnSideEnds(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): [Vertex, Vertex] {
    if (v1 === v2) return [v1, v2];
    const f1 = facesAt(mesh, v1);
    const f2 = facesAt(mesh, v2);
    if ([...f1].some((f) => f2.has(f))) return [v1, v2];
    // (Only a sheet's corner: a vertex with no face is a line's end, which
    // the draw takes as it is; a lifted wall's foot ends so, `LiftedFeet`.)
    const a = f1.size > 0 ? splitSideUnder(mesh, v1, f2) ?? v1 : v1;
    const b = f2.size > 0 ? splitSideUnder(mesh, v2, a === v1 ? f1 : facesAt(mesh, a)) ?? v2 : v2;
    return [a, b];
}

/**
 * The ends to draw an arc between: `[v1, v2]`, unless they share no flat
 * face in the arc's plane and a vertex at one end's point shares one with
 * the other end; then that vertex takes the end's place. Failing that, a
 * point split on a straight side of such a face under one end does.
 * @internal
 */
export function arcEndsOnOneFace(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex, arc: ArcCurve): [Vertex, Vertex] {
    if (v1 === v2) return [v1, v2];
    const f1 = facesAt(mesh, v1);
    const f2 = facesAt(mesh, v2);
    const inArcPlane = (f: Face): boolean => {
        const n = flatFaceNormal(mesh, f);
        if (!n || n.clone().cross(arc.normal).length() > TANGENT_PARALLELISM) return false;
        return Math.abs(n.dot(arc.center.clone().sub(v1.position))) <= activeWeldTolerance();
    };
    // (A face out of the arc's plane that both ends share, an upright
    // sheet between them, is not one the arc divides.)
    if ([...f1].some((f) => f2.has(f) && inArcPlane(f))) return [v1, v2];
    const other = (v: Vertex, faces: Set<Face>): Vertex | null => {
        for (const w of verticesAt(mesh, v.position, v)) {
            if (w === v) continue;
            if ([...facesAt(mesh, w)].some((f) => faces.has(f) && inArcPlane(f))) return w;
        }
        return null;
    };
    const b = other(v2, f1);
    if (b) return [v1, b];
    const a = other(v1, f2);
    if (a) return [a, v2];
    // A sheet's corner inside a straight side of a face in the arc's plane
    // at the other end: the arc is drawn from a point split on that side,
    // as a line is (`cornerOnSideEnds`).
    const inPlane = (faces: Set<Face>): Set<Face> => new Set([...faces].filter(inArcPlane));
    const s1 = f1.size > 0 ? splitSideUnder(mesh, v1, inPlane(f2)) : null;
    if (s1) return [s1, v2];
    const s2 = f2.size > 0 ? splitSideUnder(mesh, v2, inPlane(f1)) : null;
    return s2 ? [v1, s2] : [v1, v2];
}

/** Every face around `v`, on any fan. */
function facesAt(mesh: HalfEdgeMesh, v: Vertex): Set<Face> {
    const out = new Set<Face>();
    if (!v.halfEdge) return out;
    for (const h of collectVertexFans(v, mesh.loopWalkBound(), 'PartedCornerEnds').flat()) {
        if (h.face) out.add(h.face);
        if (h.twin?.face) out.add(h.twin.face);
    }
    return out;
}

/** The point split on a straight side of a flat face of `wanted` that `v` lies inside of, or `null`. */
function splitSideUnder(mesh: HalfEdgeMesh, v: Vertex, wanted: Set<Face>): Vertex | null {
    if (wanted.size === 0) return null;
    const tol = activeWeldTolerance();
    const p = v.position;
    for (const item of mesh.spatialIndex.query(p, tol)) {
        if (item.type !== 'edge') continue;
        const e = mesh.halfEdges.get(item.id);
        if (!e || !e.twin || e.curve.type !== 'line') continue;
        const a = e.twin.vertex.position;
        const b = e.vertex.position;
        if (a.distanceTo(p) <= tol || b.distanceTo(p) <= tol) continue;
        if (![e.face, e.twin.face].some((f) => !!f && wanted.has(f) && flatFaceNormal(mesh, f) !== null)) continue;
        const d = b.clone().sub(a);
        const len = d.length();
        d.divideScalar(len);
        const t = p.clone().sub(a).dot(d);
        if (t <= tol || t >= len - tol) continue;
        if (p.clone().sub(a).addScaledVector(d, -t).length() > tol) continue;
        return mesh.splitEdge(e, p.clone());
    }
    return null;
}
