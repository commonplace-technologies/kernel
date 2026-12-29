/**
 * The push of a freeform face that folds back over itself along the push
 * (a wall a little past a half turn): the face is split where it turns away
 * (`splitAtTurn`) and the part that faces along the push is pushed, out by
 * its shift and in by its sweep's carve. The part that leans back stays with
 * the solid: what it would sweep lies in the solid on a push out, and
 * outside it on a push in.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { faceFrame } from './PlaneResolveFrames';
import { densifiedLoop } from './FaceRegionLoop';
import { foldsAlong, shiftDirection } from './FreeformShift';
import { newellNormal } from './ShortCurvedLoop';
import { splitAtTurn } from './SplitAtTurn';
import { patchOnCylinder } from './CylinderWallSweep';
import { sweepsOverItself } from './SweptOverItself';

/**
 * The most edges the split part's outline may have where its sweep is cut from
 * the solid or joined to it. The sweep has a wall for each, and the Boolean
 * crosses every wall with the solid: on ABC 0007-00076800 (65 edges) a cut 1 mm
 * deep took minutes and was refused. A push out that meets nothing needs no
 * Boolean, and has no such limit.
 * @internal
 */
export const MOST_EDGES = 64;

/**
 * Split `face`, which folds back over itself along the unit vector `dir`
 * (a push out or in), and hand the part on its front to `push`. The mesh is
 * as it was where `push` returns `false` or throws. `'unused'`, the mesh
 * untouched, for a face that does not fold, a patch on a cylinder (pushed
 * along its normals, `cylinderWallSweep`), a cone, and one that has holes,
 * is not split in one part on its front, or whose part has more than
 * `most` edges ({@link MOST_EDGES}).
 * @internal
 */
export function pushForwardPart<T>(mesh: HalfEdgeMesh, face: Face, dir: Vector3, push: (ahead: Face) => T | false, most = MOST_EDGES): T | false | 'unused' {
    if (face.surface.kind !== 'trimmed-patch' || face.innerLoops.length > 0) return 'unused';
    if (!foldsAlong(mesh, face, dir)) return 'unused';
    // Pushed in on an open surface the shift runs against the face's front: the part that moves is still the one on the front.
    if (newellNormal(densifiedLoop(mesh, mesh.getFaceHalfEdges(face, 'outer'))).dot(dir) < 0) dir = dir.clone().negate();
    if (patchOnCylinder(mesh, face) || faceFrame(mesh, face)?.kind === 'cone') return 'unused';
    const before = mesh.toJSON();
    let done: T | false = false;
    try {
        const ahead = splitAtTurn(mesh, face, dir);
        if (!ahead || mesh.getFaceHalfEdges(ahead, 'outer').length > most) {
            mesh.fromJSON(before);
            return 'unused';
        }
        done = push(ahead);
        return done;
    } finally {
        if (done === false) mesh.fromJSON(before);
    }
}

/**
 * {@link pushForwardPart} for a push of `distance` (negative) into the solid
 * along `nn`, the face's front: `carve` cuts the sweep of the part it is
 * given. `'unused'` too for a face that runs into itself on the way.
 * @internal
 */
export function carveForwardPart(
    host: HalfEdgeMesh, face: Face, nn: Vector3, distance: number, carve: (ahead: Face, along: Vector3) => boolean,
): boolean | 'unused' {
    if (!(distance < 0) || !(nn.lengthSq() > 0)) return 'unused';
    const along = shiftDirection(host, face, nn);
    if (sweepsOverItself(host, face, along.clone().multiplyScalar(distance))) return 'unused';
    return pushForwardPart(host, face, along, (ahead) => carve(ahead, along));
}
