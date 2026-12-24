/**
 * The two edits the imprint makes for one stretch of a curve on a face:
 * the face split along it, or a detached wire laid in it.
 * @internal
 */
import type { EdgeCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { linkEdgePairAtVertex } from './VertexFanSort';
import { splitFlatFace } from './FlatFaceSplit';
import { tallyEngine } from '../arrangement/EngineTally';

/**
 * `face` split along `curve` from `vA` to `vB` (`HalfEdgeMesh.splitFaceAlongCurve`),
 * counted for plan 080 P0 by the face's kind (`EngineTally.ts`).
 * @internal
 */
export function splitStretch(mesh: HalfEdgeMesh, face: Face, vA: Vertex, vB: Vertex, curve: EdgeCurve): HalfEdge {
    const h = splitFlatFace(mesh, face, vA, vB, curve);
    if (h) return h;
    tallyEngine(face.surface.kind === 'planar' ? 'imprint-stretch:flat' : 'imprint-stretch:curved');
    return mesh.splitFaceAlongCurve(face, vA, vB, curve);
}

/**
 * A wire `a → b` carrying `curve`, detached (ADR-109: in both vertex rings,
 * in no face loop). Face detection does not run: a ring the wire closes is
 * made an island by the imprint's `closeWireRing`.
 * @internal
 */
export function addDetachedWire(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, curve: EdgeCurve): HalfEdge {
    const { h1, h2 } = mesh.createHalfEdgePair(a, b, curve);
    linkEdgePairAtVertex(mesh, a, h1, h2, true);
    linkEdgePairAtVertex(mesh, b, h2, h1, true);
    return h1;
}
