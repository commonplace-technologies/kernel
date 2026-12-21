/**
 * Points and planes of a face's loops, as the curve-face intersection
 * reads them (`CurveSurfaceIntersection.ts`).
 */
import { Vector3 } from './linear';
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';

/**
 * A face loop's half-edges from `start`, or `null` when the loop is open or runs past the walk cap.
 * @internal
 */
export function walkLoop(start: HalfEdge): HalfEdge[] | null {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = start;
    for (let i = 0; i < MAX_BOUNDARY_WALK_STEPS; i++) {
        if (!h) return null;
        out.push(h);
        h = h.next;
        if (h === start) return out;
    }
    return null;
}

/**
 * The point a half-edge starts at.
 * @internal
 */
export function originOf(he: HalfEdge): Vector3 {
    return (he.twin?.vertex ?? he.prev?.vertex ?? he.vertex).position;
}

/**
 * A few exact points of an edge (its ends, and interior samples of a curved edge).
 * @internal
 */
export function edgePoints(he: HalfEdge, interior: number): Vector3[] {
    const pts = [originOf(he).clone()];
    if (he.curve.type !== 'line' && interior > 0) {
        try {
            pts.push(...sampleHalfEdgeAtParameters(he, Array.from({ length: interior }, (_, i) => (i + 1) / (interior + 1))));
        } catch { /* an unresolvable trim: its ends only */ }
    }
    return pts;
}

/**
 * The plane of a set of loop points (Newell), or `null` when they span none.
 * @internal
 */
export function planeOfPoints(pts: readonly Vector3[]): { n: Vector3; d: number } | null {
    const c = pts.reduce((acc, p) => acc.add(p), new Vector3()).divideScalar(pts.length);
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i].clone().sub(c), b = pts[(i + 1) % pts.length].clone().sub(c);
        n.add(a.cross(b));
    }
    if (!(n.length() > 0)) return null;
    n.normalize();
    return { n, d: n.dot(c) };
}
