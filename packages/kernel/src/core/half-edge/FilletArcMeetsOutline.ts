/**
 * Whether a corner fillet's arc meets the face's own outline away from its
 * two ends: a free side of the face (no face beyond it) other than the two
 * legs. The arc's draw splits every edge it crosses (ADR-108 K1), which is
 * right for an edge with a face on its other side (the arrangement divides
 * that face), but a free side of the operand face crossed by the arc leaves
 * the outline crossing itself, or, where the crossing is thinner than rule
 * 8g's band, a vertex on the arc that the face's loop already passes
 * through: the wing trim then threads the loop through it twice and leaves
 * half-edges labeled with the face on none of its loops (fuzz hunt bucket
 * 0886239d13, a quad with one corner 1e-7 across its opposite side, whose
 * arc crossed that side 2.3e-4 short of its tangent point). A crossing
 * within the weld tolerance of a tangent point is not split (the draw
 * reuses the vertex) but still leaves rule 8g reading the arc across that
 * side when it lies past the band.
 *
 * Read with the arc draw's own crossing test ({@link intersectCurves} at
 * the weld tolerance, as `splitEdgesByCutter`), so the refusal and the draw
 * agree on what is a crossing.
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { activeWeldTolerance } from './Cutter';
import { intersectCurves, type CurveRef } from '../math/CurveIntersection';
import { pointOnArc } from '../math/ArcMath';
import type { Vector3 } from '../math/linear';

/**
 * `true` when `arc` meets a free side of `face` (a loop half-edge with no
 * face beyond it) other than `legs`, farther than `endBand` from either of
 * its ends (the arc's ends are its vertices, on the legs or at an end of
 * theirs it reuses). `endBand` is rule 8g's band for the loop the fillet
 * leaves: a crossing past it is one rule 8g would read in that loop, one
 * within it is a touch at the tangent point.
 * @internal
 */
export function filletArcMeetsOutline(
    mesh: HalfEdgeMesh, face: Face, legs: readonly HalfEdge[], arc: ArcCurve, endBand: number,
): boolean {
    const tol = activeWeldTolerance();
    const start = pointOnArc(arc, 0), end = pointOnArc(arc, 1);
    const cutter: CurveRef = { curve: arc, start, end };
    const hostOf = (id: string) => mesh.faces.get(id) ?? null;
    const legSet = new Set<HalfEdge>();
    for (const h of legs) { legSet.add(h); if (h.twin) legSet.add(h.twin); }
    const away = (p: Vector3) => p.distanceTo(start) > endBand && p.distanceTo(end) > endBand;
    for (const h of mesh.getFaceHalfEdges(face, 'all')) {
        if (legSet.has(h) || !h.twin || h.twin.face) continue;
        const result = intersectCurves(cutter, { curve: h.curve, start: h.twin.vertex.position, end: h.vertex.position }, { tol, hostOf });
        if (result.kind !== 'ok') continue;
        if (result.crossings.some((c) => away(c.point))) return true;
        if (result.overlaps.some((o) => o.points.some(away))) return true;
    }
    return false;
}
