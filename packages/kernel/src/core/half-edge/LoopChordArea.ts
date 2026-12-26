// A closed loop's vector area off the polygon through points on its edges.
import { Vector3 } from '../math/linear';
import { isIntersection } from './CurveCarrier';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import type { HalfEdge } from './HalfEdgeMesh';

/**
 * A closed loop's vector area read off the polygon through points on its
 * edges: each curved edge at `panels` points, or at its chart's
 * nodes where it has more spans. Enough for `FaceArea`'s `loopSign` test of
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
        const n = Math.max(panels, isIntersection(he.curve) ? he.curve.nodes.length - 1 : 0);
        const pts = sampleHalfEdgeAtParameters(he, Array.from({ length: n - 1 }, (_, k) => (k + 1) / n));
        let prev = start;
        for (const p of pts) { add(prev, p); prev = p; }
        add(prev, he.vertex.position);
    }
    return out;
}
