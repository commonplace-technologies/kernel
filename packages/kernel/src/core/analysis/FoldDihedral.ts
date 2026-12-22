/**
 * The signed fold angle of a hinge between two faces, read as ADR-123
 * reads a crease: shared by the flat pattern's drawing (`FlatSheetSVG`)
 * and the headless pattern's provenance (`Unfolding`).
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { kernelQuery } from '../half-edge/KernelQuery';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import * as libm from '../math/fdlibm';

/**
 * The dihedral angle at `h` of `mate` relative to `h`'s face, degrees, read
 * as ADR-123 reads a crease (`FoldSheet.foldAngleOf`): the rotation about
 * the edge, start to end, taking this face's normal to the mate's.
 * Positive is a mountain seen from the faces' front, negative a valley, 0
 * flat; the same whichever of the two faces `h` belongs to. Normals are
 * the faces' surface normals at the edge's midpoint; a curved edge is
 * sampled to `deviation`. Null when the edge or a normal cannot be read.
 * @internal
 */
export function foldDegreesAt(mesh: HalfEdgeMesh, h: HalfEdge, mate: Face, deviation: number): number | null {
    const own = h.face;
    const start = h.twin?.vertex.position ?? h.prev?.vertex.position;
    if (!own || !start) return null;
    const samples = !h.curve || h.curve.type === 'line' ? [start, h.vertex.position] : tessellateHalfEdge(h, deviation, mesh);
    const mid = samples[Math.floor(samples.length / 2)];
    const before = samples[Math.max(0, Math.floor(samples.length / 2) - 1)];
    const after = samples[Math.min(samples.length - 1, Math.floor(samples.length / 2) + 1)];
    const axis = new Vector3().subVectors(after, before);
    if (axis.lengthSq() === 0) return null;
    axis.normalize();
    const nOut = normalNear(mesh, own, mid);
    const nIn = normalNear(mesh, mate, mid);
    if (!nOut || !nIn) return null;
    const c = new Vector3().crossVectors(nOut, nIn);
    return (libm.atan2(axis.dot(c), nOut.dot(nIn)) * 180) / Math.PI;
}

function normalNear(mesh: HalfEdgeMesh, face: Face, p: Vector3): Vector3 | null {
    const q = kernelQuery(mesh);
    const at = q?.projectToFace(face.id, [p.x, p.y, p.z]);
    const n = at ? q!.faceNormalAt(face.id, at.u, at.v) : null;
    return n ? new Vector3(n[0], n[1], n[2]) : null;
}
