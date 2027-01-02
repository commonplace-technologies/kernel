/**
 * Measures of a face's outline shared by the commit imprint's nesting and
 * landing steps (`CommitImprint`, `SheetGroupNest`): its loop half-edges,
 * the points of a loop as drawn, the distance from a point to the outline,
 * and the face's size.
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateHalfEdge } from './EdgeTessellation';
import { hypot3 } from '../math/hypot';
import { pointInLoopDropAxis } from './PointInLoop2D';

/**
 * Every loop half-edge of a face: the threaded outer loop, then each inner loop.
 * @internal
 */
export function loopEdges(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    const out = mesh.getFaceHalfEdges(face, 'outer');
    for (let i = 0; i < face.innerLoops.length; i++) out.push(...mesh.getFaceHalfEdges(face, i));
    return out;
}

/**
 * The points of a loop, each curved edge as drawn.
 * @internal
 */
export function loopPoints(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): Vector3[] {
    const out: Vector3[] = [];
    for (const h of loop) {
        if (h.curve.type === 'line') out.push(h.twin!.vertex.position);
        else out.push(...tessellateHalfEdge(h, undefined, mesh).slice(0, -1));
    }
    return out;
}

/**
 * Distance from `p` to the segment `a → b`.
 * @internal
 */
export function segmentDistance(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = b.clone().sub(a);
    const l2 = ab.lengthSq();
    const t = l2 > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / l2)) : 0;
    return a.clone().addScaledVector(ab, t).distanceTo(p);
}

/**
 * Distance from `p` to the outline of `o` (every loop, each edge as drawn).
 * @internal
 */
export function outlineDistance(mesh: HalfEdgeMesh, o: Face, p: Vector3): number {
    let d = Infinity;
    for (const h of loopEdges(mesh, o)) {
        const pts = h.curve.type === 'line' ? [h.twin!.vertex.position, h.vertex.position] : tessellateHalfEdge(h, undefined, mesh);
        for (let i = 0; i + 1 < pts.length; i++) d = Math.min(d, segmentDistance(p, pts[i], pts[i + 1]));
    }
    return d;
}

/**
 * The size of a face: the diagonal of its corners' box.
 * @internal
 */
export function faceSize(mesh: HalfEdgeMesh, f: Face): number {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of mesh.getFaceVertices(f, 'all')) {
        const c = [v.position.x, v.position.y, v.position.z];
        for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], c[i]); hi[i] = Math.max(hi[i], c[i]); }
    }
    return hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/** The axis nearest `n`, the one to drop to read a loop square to `n` in 2D. */
function dropAxisOf(n: Vector3): 0 | 1 | 2 {
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    return ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
}

/**
 * Whether `q`, in the plane of `poly` (normal `n`), lies inside it.
 * @internal
 */
export function insideLoop(poly: readonly Vector3[], n: Vector3, q: Vector3): boolean {
    const d = dropAxisOf(n);
    const a = d === 0 ? q.y : d === 1 ? q.z : q.x;
    const b = d === 0 ? q.z : d === 1 ? q.x : q.y;
    return pointInLoopDropAxis(a, b, poly, d);
}
