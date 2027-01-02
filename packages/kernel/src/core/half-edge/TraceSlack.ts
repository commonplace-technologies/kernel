/**
 * How far a traced crossing of two faces may stand off the true one for
 * the coordinates' rounding alone. Each surface is evaluated to within
 * the rounding of its coordinates (`coordinateFloor`), and a curved face
 * flat to within the rounding band is solved on its plane
 * (`BOOLEAN_BAND_COORDINATE_REL`, ADR-133 D6), so each stands off its
 * face by up to that much. Where two faces cross at an angle θ the
 * trace on both then lies in a band `(off_a + off_b) / sin θ` wide about
 * the true crossing; where they touch (θ → 0) the band is bounded by the
 * width over which a surface of the faces' size stays within that
 * distance of its tangent plane, `√(off · size)`.
 *
 * At the origin every term is a few ulps of the part's size and the
 * slack is nothing; at survey coordinates (4.4e9 mm) it is what keeps a
 * shared edge traced between two faces meeting at under half a degree
 * (sweeps), or between a twisted face and one read as its plane (lofts),
 * from reading as a crossing.
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import type { FaceFaceCurve } from '../math/FaceIntersection';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { coordinateFloor, magnitudeFor } from '../math/ScaleRelativeTolerance';
import { BOOLEAN_BAND_COORDINATE_REL } from '../math/tolerances/halfEdge';
import { Vector3 } from '../math/linear';
import { hypot3 } from '../math/hypot';

/**
 * Face `f`'s unit normal at its `(u, v)` (its plane's, when it is solved
 * on one) and how far its model may stand off it at coordinates of
 * magnitude `mag`; `null` when the face cannot be read.
 */
function sideOf(mesh: HalfEdgeMesh, f: Face, q: [number, number], mag: number): { n: Vector3; off: number } | null {
    const m = cachedFaceModel(f, { faces: mesh.faces }, faceModel, true);
    if (typeof m === 'string') return null;
    const floor = coordinateFloor(mag);
    if (m.plane) return { n: m.plane.n.clone().normalize(), off: floor + (f.surface.kind === 'planar' ? 0 : BOOLEAN_BAND_COORDINATE_REL * mag) };
    if (!m.surf) return null;
    const { su, sv } = m.surf.partials(q[0], q[1]);
    const n = new Vector3().crossVectors(su, sv);
    const len = n.length();
    return len > 0 ? { n: n.divideScalar(len), off: floor } : null;
}

/**
 * The faces' size: the diagonal of the box of their models' bounds, which
 * hold their curved edges' spans (a whole-turn cylinder's seam corners
 * alone span only its height).
 */
function sizeOf(mesh: HalfEdgeMesh, faces: readonly Face[]): number {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const f of faces) {
        const m = cachedFaceModel(f, { faces: mesh.faces }, faceModel, true);
        if (typeof m === 'string') return 0;
        for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], m.bounds.lo[k]); hi[k] = Math.max(hi[k], m.bounds.hi[k]); }
    }
    return Number.isFinite(lo[0]) ? hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
}

/**
 * The slack at `fc.point(s)` for faces `a` and `b` (see the file's
 * comment); 0 when a face cannot be read.
 * @internal
 */
export function traceSlack(mesh: HalfEdgeMesh, a: Face, b: Face, fc: FaceFaceCurve, s: number): number {
    const mag = magnitudeFor([fc.point(s)]);
    const A = sideOf(mesh, a, fc.uvA(s), mag), B = sideOf(mesh, b, fc.uvB(s), mag);
    if (!A || !B) return 0;
    const off = A.off + B.off;
    const touch = Math.sqrt(off * sizeOf(mesh, [a, b]));
    const sin = A.n.cross(B.n).length();
    return sin > 0 ? Math.min(off / sin, touch) : touch;
}
