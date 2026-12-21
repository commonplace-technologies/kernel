/**
 * Where a frame outset may grow a face: only across the plane it lies on.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import { faceRegionWires, flatFaceNormal } from './FaceRegion';

/**
 * The refusal shown for `offset.frame-outset-off-face`.
 * @internal
 */
export const OUTSET_OFF_FACE = 'Frame outset grows a face only across a larger flat face around it: '
    + 'here the ring would stick out past the edge of the solid as a sheet of no thickness. Push or pull the face instead.';

/**
 * Would an outset of `face` (unit `normal`) leave the surface it lies on?
 * Yes when a face across an edge of its outline does not continue its
 * plane (a solid's side): the ring would be a flange of no thickness
 * outside the solid, folded onto that side (found by a fuzz run, 2026-11-24).
 * A face drawn inside a larger flat face, or one with free edges, can grow.
 * @internal
 */
export function outsetLeavesSurface(mesh: HalfEdgeMesh, face: Face, normal: Vector3): boolean {
    return mesh.getFaceHalfEdges(face, 'outer').some((he) => {
        const beside = he.twin?.face;
        if (!beside || beside === face) return false;
        return mesh.computePathNormal(mesh.getFaceVertices(beside)).dot(normal) < 1 - TOLERANCES.sheetParallel;
    });
}

/**
 * The refusal shown where {@link outsetFrameSide} finds no one place for
 * the ring.
 * @internal
 */
export const OUTSET_BLOCKED = 'Frame outset builds its ring inside one flat face around the face, or in open space: '
    + 'here the face is bordered by several faces, or the ring would cross an edge. Push or pull the face instead.';

/**
 * Where a frame outset's ring goes: the far side of the face's outline,
 * `far` (the twins of `origEdges`, `origEdges[i]` running `v[i-1] → v[i]`)
 * and the face they lie in, `around` (null: open space, a loose sheet).
 * Null where the far side is not one whole loop of one flat face in the
 * face's plane, or of open space (another edge meets the outline there),
 * where that face holds wires, or where the moved-out outline
 * (`offsetPositions`) or its spokes would cross or take in anything of it.
 * @internal
 */
export function outsetFrameSide(
    mesh: HalfEdgeMesh, origVertices: readonly Vertex[], origEdges: readonly HalfEdge[],
    offsetPositions: readonly Vector3[], normal: Vector3,
): { far: HalfEdge[]; around: Face | null } | null {
    const n = origVertices.length;
    const twins = origEdges.map((e) => e.twin);
    if (twins.some((t) => !t)) return null;
    const far = twins as HalfEdge[];
    const around = far[0].face;
    if (far.some((t) => t.face !== around)) return null;
    // Twin of v[i-1] → v[i] runs v[i] → v[i-1], then v[i-1] → v[i-2].
    for (let i = 0; i < n; i++) if (far[i].next !== far[(i - 1 + n) % n]) return null;
    if (around) {
        const aroundNormal = flatFaceNormal(mesh, around);
        if (!aroundNormal || aroundNormal.dot(normal) < 1 - TOLERANCES.sheetParallel) return null;
        if (faceRegionWires(mesh, around).size > 0) return null;
        if (!outsetStaysInside(mesh, around, far, origVertices, offsetPositions, normal)) return null;
    }
    return { far, around };
}

/**
 * Whether the moved-out outline and its spokes stay inside `around`:
 * they cross none of its edges but the face's own (its loop `far`), the
 * new corners lie inside its outer loop, and none of its other loops lies
 * inside the new outline. In the plane, seen along `normal`.
 */
function outsetStaysInside(
    mesh: HalfEdgeMesh, around: Face, far: readonly HalfEdge[], origVertices: readonly Vertex[],
    offsetPositions: readonly Vector3[], normal: Vector3,
): boolean {
    const ax = Math.abs(normal.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const ex = ax.clone().cross(normal).normalize();
    const ey = normal.clone().cross(ex);
    const xy = (p: Vector3): [number, number] => [p.dot(ex), p.dot(ey)];
    const loops: Vector3[][] = [];
    const farSet = new Set<HalfEdge>(far);
    const starts = [around.outerLoop, ...around.innerLoops].filter((l): l is HalfEdge => !!l && !farSet.has(l));
    for (const start of starts) {
        const pts: Vector3[] = [];
        let h: HalfEdge = start;
        let guard = 0;
        do { pts.push(h.vertex.position); h = h.next!; } while (h && h !== start && ++guard < mesh.loopWalkBound());
        loops.push(pts);
    }
    const ring = offsetPositions.map(xy);
    const n = ring.length;
    const segs: Array<[[number, number], [number, number]]> = [];
    for (let i = 0; i < n; i++) {
        segs.push([ring[(i - 1 + n) % n], ring[i]]);
        segs.push([xy(origVertices[i].position), ring[i]]);
    }
    const cross = (a: [number, number], b: [number, number], c: [number, number]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const meets = (p: [number, number], q: [number, number], r: [number, number], s: [number, number]) => {
        const d1 = cross(p, q, r), d2 = cross(p, q, s), d3 = cross(r, s, p), d4 = cross(r, s, q);
        return ((d1 > 0) !== (d2 > 0) || d1 === 0 || d2 === 0) && ((d3 > 0) !== (d4 > 0) || d3 === 0 || d4 === 0);
    };
    const inside = (p: [number, number], poly: [number, number][]) => {
        let c = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            if ((poly[i][1] > p[1]) !== (poly[j][1] > p[1])
                && p[0] < ((poly[j][0] - poly[i][0]) * (p[1] - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c;
        }
        return c;
    };
    for (const loop of loops) {
        const flat = loop.map(xy);
        for (let i = 0; i < flat.length; i++) {
            const r = flat[i], s = flat[(i + 1) % flat.length];
            for (const [p, q] of segs) if (meets(p, q, r, s)) return false;
        }
    }
    const outer = around.outerLoop && !farSet.has(around.outerLoop) ? loops[0].map(xy) : null;
    if (outer && !ring.every((p) => inside(p, outer))) return false;
    for (let k = outer ? 1 : 0; k < loops.length; k++) if (inside(xy(loops[k][0]), ring)) return false;
    return true;
}

