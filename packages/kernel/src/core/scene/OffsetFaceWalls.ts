/**
 * How the faces beside a face of a solid stand: whether each lies in one
 * plane, and whether all of them stand square to the face, so that sliding
 * the face (every face beside it holding its plane) translates its outline.
 */
import { cylinderOf } from '../half-edge/CylinderHold';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { offsetFaceNormal } from '../half-edge/OffsetPlan';
import { TOLERANCES } from '../math/KernelTolerances';
import { facesAround } from './RuledStanding';

/**
 * Whether `face`'s outer loop lies in one plane and its holes in that
 * plane too. The outer loop alone does not say: a disc (one corner) reads
 * flat whatever its hole does, and a move that carried a hole's corners
 * off the disc's plane left the disc flat by that reading (fuzz hunt
 * bucket d288001ffe: a box corner poking through a cylinder's end, its
 * side pushed out, slid the corners of the end's hole along it; the soup
 * read the bent hole and enclosed 0.56 more than the kernel).
 * @internal
 */
export function loopsInOnePlane(mesh: HalfEdgeMesh, face: Face): boolean {
    if (!mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)) return false;
    if (face.innerLoops.length === 0) return true;
    const n = flatFaceNormal(mesh, face);
    const at = mesh.getFaceHalfEdges(face, 'outer')[0]?.vertex.position;
    if (!n || !at) return true;
    const d = n.dot(at);
    return face.innerLoops.every((_, i) => mesh.getFaceVertices(face, i).every((v) => Math.abs(n.dot(v.position) - d) <= TOLERANCES.facePlanarity));
}

/**
 * Whether the wall across each edge of one loop of flat `face` is square to
 * it: flat, or a cylinder whose rulings run along the face's normal.
 * @internal
 */
export function edgesStandSquare(mesh: HalfEdgeMesh, face: Face, loop: 'outer' | number): boolean {
    const n = offsetFaceNormal(mesh, face);
    return mesh.getFaceHalfEdges(face, loop).every((h) => {
        const wall = h.twin?.face;
        const m = wall && loopsInOnePlane(mesh, wall) ? flatFaceNormal(mesh, wall) : null;
        if (m) return Math.abs(m.clone().normalize().dot(n)) <= TOLERANCES.planeResolveAgreement;
        const c = wall && !flatFaceNormal(mesh, wall) ? cylinderOf(mesh, wall) : null;
        return !!c && c.axis.clone().normalize().cross(n).length() <= TOLERANCES.planeResolveAgreement;
    });
}

/**
 * Whether every face around `face`'s corners (its holes' too) is flat and
 * square to its normal: then sliding the face is translating its outline,
 * so the slide and the prism it sweeps are one solid.
 * @internal
 */
export function wallsStandSquare(mesh: HalfEdgeMesh, face: Face): boolean {
    const n = offsetFaceNormal(mesh, face);
    const corners = [...mesh.getFaceVertices(face, 'outer'), ...face.innerLoops.flatMap((_, i) => mesh.getFaceVertices(face, i))];
    for (const f of facesAround(corners)) {
        if (f === face) continue;
        const m = loopsInOnePlane(mesh, f) ? flatFaceNormal(mesh, f) : null;
        if (!m || Math.abs(m.clone().normalize().dot(n)) > TOLERANCES.planeResolveAgreement) return false;
    }
    return true;
}
