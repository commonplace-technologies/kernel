/**
 * Loops of a face region (`FaceRegion.ts`) read as polylines: their
 * points as drawn, their vector area, whether they lie in one plane, and
 * whether a cycle runs round a closed band.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { pointOnArc } from '../math/ArcMath';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateHalfEdge, sampleHalfEdgeUniform } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { segmentDistance } from './FaceOutlineMeasure';

/**
 * The points of a run of half-edges as drawn (curved edges densified), each
 * half-edge contributing its points after its origin. A curved edge always
 * contributes a point inside it: one whose sagitta is under the render
 * deviation is drawn as its chord, and a part bounded by it and a chord
 * between its ends (a shallow chord across a disc) would otherwise have no
 * area here.
 * @internal
 */
export function densifiedLoop(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): Vector3[] {
    const out: Vector3[] = [];
    for (const h of loop) {
        if (h.curve && h.curve.type !== 'line') {
            let s: Vector3[] | null = null;
            try {
                s = tessellateHalfEdge(h, deviationOf(h), mesh);
                if (s.length === 2) s = sampleHalfEdgeUniform(h, 3, mesh);
            } catch {
                s = null;
            }
            if (s && s.length > 1) {
                for (let i = 1; i < s.length; i++) out.push(s[i]);
                continue;
            }
        }
        out.push(h.vertex.position);
    }
    return out;
}

/**
 * Twice the vector area of a closed polyline, taken relative to its first point.
 * @internal
 */
export function vectorArea2(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    const m = points.length;
    if (m < 3) return n;
    const p0 = points[0];
    for (let i = 0; i < m; i++) {
        const a = points[i];
        const b = points[(i + 1) % m];
        const ax = a.x - p0.x, ay = a.y - p0.y, az = a.z - p0.z;
        const bx = b.x - p0.x, by = b.y - p0.y, bz = b.z - p0.z;
        n.x += ay * bz - az * by;
        n.y += az * bx - ax * bz;
        n.z += ax * by - ay * bx;
    }
    return n;
}

/**
 * Whether a closed polyline runs back along itself, within `tol`, and so
 * bounds nothing: the middle of every step lies on another step. Told
 * from a loop of whole turns round an axis (half the side of a screw
 * thread of two turns), whose vector area cancels to nothing as well.
 * @internal
 */
export function liesOnItself(points: readonly Vector3[], tol: number): boolean {
    const next = (i: number) => points[(i + 1) % points.length];
    return points.every((a, i) => {
        const mid = a.clone().add(next(i)).multiplyScalar(0.5);
        return mid.distanceTo(a) <= tol || points.some((p, j) => j !== i && segmentDistance(mid, p, next(j)) <= tol);
    });
}

/**
 * Does the region cycle hold both halves of an edge with `face` on both
 * sides (a closed band's seam), so that it runs round the band? (DeepCAD
 * 0051: the part of a hole's wall between its rim and a plane's ellipse,
 * a lens cut off it by a second ellipse.)
 * @internal
 */
export function wrapsBand(cycle: readonly HalfEdge[], face: Face): boolean {
    const on = new Set(cycle);
    return cycle.some((h) => h.face === face && h.twin?.face === face && on.has(h.twin));
}

/**
 * Twice the signed area of a loop of a flat `face` about `normal`, read
 * as {@link densifiedLoop} draws it, except for a whole conic that is a
 * loop of the face on its own now (a ring's outer circle): it has no ends
 * to read its sense by, so it is read off the face's other loops
 * (`selfLoopArcForward`), and a rebuild that rethreads those loops before
 * they are roots again would read it backwards. Its area is taken when
 * this is called. ABC 00074548: a ring cut by a square across its hole
 * took its outer circle for a hole once the square's lines joined the
 * hole's (`rebuildFaceRegion`).
 * @internal
 */
export function signedLoopArea(mesh: HalfEdgeMesh, face: Face, normal: Vector3): (loop: readonly HalfEdge[]) => number {
    const area = (loop: readonly HalfEdge[]): number => vectorArea2(densifiedLoop(mesh, loop)).dot(normal);
    const whole = new Map<HalfEdge, number>();
    for (const root of [face.outerLoop, ...face.innerLoops]) if (root && root.next === root) whole.set(root, area([root]));
    return (loop) => (loop.length === 1 ? whole.get(loop[0]) : undefined) ?? area(loop);
}

/**
 * Whether `w` is an arc whose middle is off the plane of the flat face
 * `face` (its normal from `normalOf`): no part of the face, wherever its
 * ends are.
 * @internal
 */
export function arcLeavesPlane(w: HalfEdge, face: Face, normalOf: () => Vector3 | null): boolean {
    if (w.curve.type !== 'arc' || !face.outerLoop) return false;
    const n = normalOf();
    if (!n) return false;
    const origin = face.outerLoop.vertex.position;
    // (Scaled by the arc's own length, not its circle: a short piece of a
    // wide arc can leave the plane by much less than the circle's band.)
    const length = Math.min(2 * w.curve.radius, Math.abs(w.curve.sweepAngle) * w.curve.radius);
    const band = planarityBand(Math.max(length, scaleFor([origin, w.vertex.position])), getPlanarityRel());
    return Math.abs(pointOnArc(w.curve, 0.5).sub(origin).dot(n)) > band;
}

/**
 * Whether a loop, as drawn, lies in one plane (the scale-relative planarity band).
 * @internal
 */
export function outlineIsFlat(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): boolean {
    const pts = densifiedLoop(mesh, loop);
    if (pts.length < 3) return true;
    const n = vectorArea2(pts);
    if (!(n.lengthSq() > 0)) return true;
    n.normalize();
    const o = pts[0];
    const band = planarityBand(scaleFor(pts), getPlanarityRel());
    for (const p of pts) if (Math.abs(p.clone().sub(o).dot(n)) > band) return false;
    return true;
}
