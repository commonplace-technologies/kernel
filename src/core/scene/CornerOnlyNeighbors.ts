/**
 * The flat faces a push's in-place move must not tilt: faces that meet
 * the pushed face at a corner only, sharing no edge with it.
 *
 * A face moved in place (`offsetSurface`) carries its corners along its
 * normal, and every face around those corners stretches with them. A
 * wall beside the face shares one of its edges, and keeps its plane or
 * leans as the push asks. A face that only touches the pushed face at a
 * corner is no wall: dragging that corner tilts it out of its plane,
 * changing a face the push never selected. Fuzz hunt bucket 1e95332b73
 * (https://github.com/commonplace-technologies/kernel/issues/385): a box
 * united with a cylinder wedge leaves a small triangle of the box's
 * bottom whose two corners also bound the wedge's top, facing the other
 * way. Pushing the triangle up lifted those corners and the wedge's top
 * with them: the solid gained volume where it should have lost it.
 */
import type { Vector3 } from '../math/linear';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { facesAroundEdge } from '../half-edge/RadialRingCore';
import { TOLERANCES } from '../math/KernelTolerances';
import { facesAround } from './RuledStanding';

/**
 * A flat face that meets the pushed face at a corner only, with the plane it lies in.
 * @internal
 */
export interface CornerOnlyPlane {
    face: Face;
    normal: Vector3;
    offset: number;
}

/**
 * The flat faces around `face`'s outer corners that share no edge with
 * `face`, each with its plane, read before the move.
 * @internal
 */
export function cornerOnlyPlanes(mesh: HalfEdgeMesh, face: Face): CornerOnlyPlane[] {
    const besideByEdge = new Set<Face>([face]);
    for (const h of mesh.getFaceHalfEdges(face, 'all')) for (const f of facesAroundEdge(h)) besideByEdge.add(f);
    const out: CornerOnlyPlane[] = [];
    for (const f of facesAround(mesh.getFaceVertices(face, 'outer'))) {
        if (besideByEdge.has(f)) continue;
        const normal = flatFaceNormal(mesh, f);
        const at = mesh.getFaceHalfEdges(f, 'outer')[0]?.vertex.position;
        if (normal && at) out.push({ face: f, normal, offset: normal.dot(at) });
    }
    return out;
}

/**
 * Whether the move left any of `planes`' faces off the plane it lay in.
 * @internal
 */
export function cornerOnlyFaceTilted(mesh: HalfEdgeMesh, planes: readonly CornerOnlyPlane[]): boolean {
    for (const { face, normal, offset } of planes) {
        if (!mesh.faces.has(face.id)) continue;
        for (let i = -1; i < face.innerLoops.length; i++) {
            const loop = i < 0 ? mesh.getFaceVertices(face, 'outer') : mesh.getFaceVertices(face, i);
            if (loop.some((v) => Math.abs(normal.dot(v.position) - offset) > TOLERANCES.facePlanarity)) return true;
        }
    }
    return false;
}
