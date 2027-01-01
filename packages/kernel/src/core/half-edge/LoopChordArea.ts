// A closed loop's vector area off the polygon through points on its edges.
import { Vector3 } from '../math/linear';
import { isIntersection } from './CurveCarrier';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import type { HalfEdge } from './HalfEdgeMesh';
import * as libm from '../math/fdlibm';

/** Two chords in a row that turn more than this do not follow their edge. */
const CHORD_TURN_COS = libm.cos(Math.PI / 4);
/** Most times an edge's points are doubled: a true corner inside an edge never turns less. */
const DOUBLINGS = 5;

/**
 * A closed loop's vector area read off the polygon through points on its
 * edges: each curved edge at `panels` points, or at its chart's
 * nodes where it has more spans, doubled until no two chords in a row turn
 * more than an eighth of a turn. A crossing that winds seven times round a
 * screw has three chords a turn on its chart's nodes: read on those, the
 * area came out the other way round within a tenth, and a thread's flank
 * was measured facing into its solid (ABC 0007 00071608). Enough for `FaceArea`'s `loopSign` test of
 * agreement to a tenth, and without the derivative samples of
 * its `loopVectorArea`: on an intersection curve each of those is a
 * Newton–Raphson solve, and NIST CTC 04's check of its faces' sides took
 * 4 minutes in them.
 * @internal
 */
export function loopChordVectorArea(edges: readonly HalfEdge[], panels: number): Vector3 {
    const out = new Vector3();
    const o = edges[0]?.vertex.position ?? new Vector3();
    const a = new Vector3(), b = new Vector3();
    const add = (p: Vector3, q: Vector3) => {
        a.copy(p).sub(o); b.copy(q).sub(o);
        out.x += (a.y * b.z - a.z * b.y) / 2;
        out.y += (a.z * b.x - a.x * b.z) / 2;
        out.z += (a.x * b.y - a.y * b.x) / 2;
    };
    for (const he of edges) {
        const start = he.twin?.vertex.position;
        if (!start) continue;
        if (he.curve.type === 'line') { add(start, he.vertex.position); continue; }
        let n = Math.max(panels, isIntersection(he.curve) ? he.curve.nodes.length - 1 : 0);
        const read = () => [start, ...sampleHalfEdgeAtParameters(he, Array.from({ length: n - 1 }, (_, k) => (k + 1) / n)), he.vertex.position];
        let pts = read();
        for (let k = 0; k < DOUBLINGS && turnsSharply(pts); k++) { n *= 2; pts = read(); }
        for (let k = 1; k < pts.length; k++) add(pts[k - 1], pts[k]);
    }
    return out;
}

/** Whether two chords in a row of the polygon `pts` turn more than {@link CHORD_TURN_COS} allows. */
function turnsSharply(pts: readonly Vector3[]): boolean {
    const a = new Vector3(), b = new Vector3();
    for (let k = 2; k < pts.length; k++) {
        a.subVectors(pts[k - 1], pts[k - 2]); b.subVectors(pts[k], pts[k - 1]);
        if (a.dot(b) < CHORD_TURN_COS * a.length() * b.length()) return true;
    }
    return false;
}
