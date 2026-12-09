/**
 * A curve two faces meet in that cuts neither: inside both faces, it runs
 * only along boundary both hold.
 *
 * @module
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { preparedContainment } from './FaceContainment';
import { onImprintEdgeInterior } from './Imprint';
import { paddedCurveBox } from './FaceBounds';

/** A face and the mesh it is in. */
type OnFace = { mesh: HalfEdgeMesh; face: Face };

/** Is a point on the face's loops (an imported edge's own band added)? Edges off the point's box skipped. */
function preparedOnLoops(mesh: HalfEdgeMesh, face: Face, tol: number): (p: Vector3) => boolean {
    const loops = [mesh.getFaceHalfEdges(face), ...face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i))];
    const edges = loops.flat().map((h: HalfEdge) => {
        const band = tol + Math.max(h.tol ?? 0, h.paramTrim?.tolerance ?? 0, h.twin?.paramTrim?.tolerance ?? 0);
        return { h, band, box: paddedCurveBox(h, band) };
    });
    return (p) => edges.some(({ h, band, box }) => {
        if (box && (p.x < box[0] || p.y < box[1] || p.z < box[2] || p.x > box[3] || p.y > box[4] || p.z > box[5])) return false;
        return h.vertex.position.distanceTo(p) <= band || h.twin!.vertex.position.distanceTo(p) <= band
            || onImprintEdgeInterior(mesh, h, p, band);
    });
}

/**
 * Does curve `at` (sampled at `samples` + 1 even parameters) meet the
 * inside of both faces of `on` only where it lies on the loops of both?
 * Then within the two faces it runs along boundary they share, and cuts
 * neither: a tangent contact a face × face solve traced along an edge the
 * two faces both hold, spilling past it where the surfaces go on beyond
 * the faces (ABC 00064046, a fillet tangent to the wall the push grew
 * beside it). A point the containment cannot read counts as inside.
 * @internal
 */
export function meetsBothOnlyOnLoops(at: (t: number) => Vector3, on: readonly [OnFace, OnFace], tol: number, samples: number): boolean {
    const tests = on.map((o) => ({ inFace: preparedContainment(o.mesh, o.face), onLoop: preparedOnLoops(o.mesh, o.face, tol) }));
    for (let i = 0; i <= samples; i++) {
        const p = at(i / samples);
        const onLoop = tests.map((t) => t.onLoop(p));
        if (onLoop.every((x) => x)) continue;
        if (tests.every((t, k) => onLoop[k] || t.inFace(p) !== 'outside')) return false;
    }
    return true;
}
