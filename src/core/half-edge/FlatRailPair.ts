/**
 * A `trimmed-rail` face whose rail pair spans a plane, for the BSP
 * tessellation (`TessellationGateway`), which triangulates it as a plane.
 *
 * Such a surface can fold over itself: a D-shaped profile ruled from its
 * line to its arc of more than a quarter turn, whose rulings past the
 * quarter run back along the line. A Boolean that re-fits the profile's
 * cap carries it as a region of that pair, and its own `(u, v)` grid then
 * reads one point of the line at two places: the cap came out of the BSP
 * pass with a gap along its straight edge (DeepCAD 0041-00410721).
 *
 * A `ruled` face can be the same flat fold by reference: an exact Union
 * keeps a D-shaped cap as a ruled face from the D's line to its 130° arc
 * (DeepCAD 0041-00410721, its third profile). Its strip grid ran rulings
 * from the line's samples to the arc's, and past the quarter turn they
 * cross: the BSP soup carried a fan of triangles lying over one another on
 * the cap, so the Union's result did too, and the next Subtract's merge
 * made a loop that crosses itself. {@link isFlatRuledFace} sends such a
 * face to the planar path as well.
 *
 * @module
 */
import { Vector3 } from '../math/linear';

import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { hasRails } from './FaceSurface';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { TRIMMED_RAIL_ON_SURFACE_REL } from './TrimmedRail';
import { railPairScale, railPoint, type RailPairValue } from '../math/RailPairEval';
import { computeNewellNormal } from './PlanarProjection';

/** Samples per rail {@link railPairIsFlat} reads. */
const FLAT_RAIL_SAMPLES = 17;

/**
 * Whether a rail pair spans a plane: every sample of both rails within
 * the on-surface tolerance of the plane through them (Newell's normal of
 * railA out and railB back, about their mean).
 * @internal
 */
export function railPairIsFlat(rails: RailPairValue): boolean {
    const pts: Vector3[] = [];
    for (let i = 0; i < FLAT_RAIL_SAMPLES; i++) pts.push(railPoint(rails.railA, i / (FLAT_RAIL_SAMPLES - 1)));
    for (let i = FLAT_RAIL_SAMPLES - 1; i >= 0; i--) pts.push(railPoint(rails.railB, i / (FLAT_RAIL_SAMPLES - 1)));
    return pointsAreFlat(pts, railPairScale(rails));
}

/**
 * Whether `pts` (a closed walk: railA out, railB back) lie in one plane:
 * each within the on-surface tolerance of `scale` of the plane through
 * their mean with Newell's normal.
 */
function pointsAreFlat(pts: readonly Vector3[], scale: number): boolean {
    const n = computeNewellNormal(pts);
    if (!(n.lengthSq() > 0)) return false;
    n.normalize();
    const c = pts.reduce((acc, p) => acc.add(p), new Vector3()).multiplyScalar(1 / pts.length);
    const tol = TRIMMED_RAIL_ON_SURFACE_REL * scale;
    return pts.every((p) => Math.abs(p.clone().sub(c).dot(n)) <= tol);
}

/** The largest distance of a point of `pts` from the first. */
function spanOf(pts: readonly Vector3[]): number {
    let d = 0;
    for (const p of pts) d = Math.max(d, p.distanceTo(pts[0]));
    return d;
}

/**
 * A `ruled` or `developable-bezier` face with a curved rail whose two
 * rails lie in one plane: the surface between them is that plane. (Both
 * rails straight is {@link isEffectivelyPlanar}'s case, read off the
 * corners.) Read off the rail edges themselves, not the BSP pass's shared
 * samples, whose density is decided by this test.
 * @internal
 */
export function isFlatRuledFace(mesh: HalfEdgeMesh, face: Face): boolean {
    if (!hasRails(face.surface)) return false;
    const { railA, railB } = face.surface;
    if (railA.curve.type === 'line' && railB.curve.type === 'line') return false;
    const along = (he: HalfEdge) => (he.twin ? sampleHalfEdgeUniform(he, FLAT_RAIL_SAMPLES, mesh) : null);
    const a = along(railA);
    const b = along(railB);
    if (!a || !b) return false;
    const pts = [...a, ...b];
    return pointsAreFlat(pts, spanOf(pts));
}

/**
 * A `trimmed-rail` face whose rail pair is flat ({@link railPairIsFlat}).
 * @internal
 */
export function isFlatTrimmedRail(face: Face): boolean {
    return face.surface.kind === 'trimmed-rail' && railPairIsFlat(face.surface.rails);
}
