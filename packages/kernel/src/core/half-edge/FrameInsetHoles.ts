/**
 * The holes of a face a frame inset divides: what `frameInsetIsInvalid`
 * reads of them (`faceHoleOutlines`), and their passing to the inner face
 * (`passHolesInward`). The frame quads are built from the outline alone,
 * so an inset is made only when every hole lies clear inside the inset
 * outline (`insetKeepsHoles`); the holes then trim the inner face.
 * Before, `offsetFace` deleted the face and left its inner loops naming
 * it: every frame inset of a face with a hole was undone by the
 * validator (`offset.invalid-result`).
 */
import { edgeDrawPolyline } from './CurvedEdgeGeometry';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { setHalfEdgeFace, setInnerLoops } from './LinkSplice';
import type { Vector3 } from '../math/linear';

/**
 * Each inner loop of `face` as a closed polyline: its corners and points
 * sampled on its curved edges (a circle hole is one edge).
 * @internal
 */
export function faceHoleOutlines(mesh: HalfEdgeMesh, face: Face): Vector3[][] {
    return face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i).flatMap((h) => edgeDrawPolyline(h, mesh).slice(1)));
}

/**
 * Pass the inner loops of `from` (the face a frame inset replaces) to
 * `to`, its inner face. A face with holes is a flat region, not a ruled
 * quad: `to` keeps a planar surface then.
 * @internal
 */
export function passHolesInward(mesh: HalfEdgeMesh, from: Face, to: Face): void {
    if (from.innerLoops.length === 0) return;
    from.innerLoops.forEach((_, i) => setHalfEdgeFace(mesh.getFaceHalfEdges(from, i), to));
    setInnerLoops(to, [...from.innerLoops]);
    setInnerLoops(from, []);
    to.surface = { kind: 'planar' };
}
