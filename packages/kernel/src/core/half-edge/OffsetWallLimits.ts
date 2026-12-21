/**
 * ADR-101 Phase 2 — where a wall's far sides meet through the solid: the
 * limit `planOffsetWall` adds to the edge, arc and ring limits of a plane
 * move. Moved out of `OffsetWall.ts` (file-size cap).
 */
import { Ray, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { facesAroundVertex, type PlaneMoveLimit } from './PlaneResolve';
import { raycastFace } from './RuledSurface';
import { isArc } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * The thickness at which the far sides of two selected faces that face
 * each other would meet, on each side of the faces.
 *
 * From sample points on each selected face (its centroid, and each corner
 * drawn a hair toward it) a ray is cast behind the face and in front of
 * it; the nearest selected face it meets that faces back along the ray is
 * an opposing wall. With the two planes `gap` apart along the ray and
 * `q = −n_f · n_g` the cosine between them, both copies advancing, they
 * meet at `gap · q / (1 + q)` — half the gap when the faces are parallel.
 * Unselected faces are no obstacle: they are removed when the wall is
 * built. Faces that share a corner are not opposing walls: their copies
 * meet at a miter.
 *
 * Conservative by construction: the nearest opposing wall over every
 * sample. `O(F² · k)` raycasts for `F` selected faces.
 * @internal
 */
export function facingWallLimits(
    mesh: HalfEdgeMesh,
    selected: ReadonlySet<Face>,
    normalOf: (face: Face) => Vector3 | null,
): { behind: PlaneMoveLimit | null; front: PlaneMoveLimit | null } {
    let behind: PlaneMoveLimit | null = null;
    let front: PlaneMoveLimit | null = null;
    const hit = new Vector3();
    for (const face of selected) {
        const n = normalOf(face);
        if (!n) continue;
        const corners = mesh.getFaceVertices(face, 'outer');
        // The face's corners, and the middle of each arc edge (a disc
        // bounded by one circle has a single corner).
        const points = corners.map((v) => v.position);
        for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
            if (isArc(he.curve)) points.push(pointOnArc(he.curve, 0.5));
        }
        const centroid = new Vector3();
        let extent = 0;
        for (const p of points) centroid.add(p);
        centroid.divideScalar(points.length);
        for (const p of points) extent = Math.max(extent, p.distanceTo(centroid));
        const samples = [centroid, ...points.map((p) => p.clone().lerp(centroid, TOLERANCES.shellWallSampleInset))];
        // A face that shares a corner with this one is not an opposing
        // wall, however sharply they meet (a gable, a pyramid's sides):
        // where their copies meet is the miter, which the edge limits
        // already govern. Counting it would stop every wall on an
        // acute-angled solid at once.
        const touching = new Set<Face>();
        for (const v of corners) for (const f of facesAroundVertex(v, mesh.halfEdges.size + 1)) touching.add(f);
        // Start a hair off the face, relative to its own size, so the ray
        // clears the face it leaves.
        const nudge = TOLERANCES.shellWallSampleInset * extent;
        for (const side of [-1, 1] as const) {
            const direction = n.clone().multiplyScalar(side);
            for (const sample of samples) {
                const origin = sample.clone().addScaledVector(direction, nudge);
                const ray = new Ray(origin, direction);
                for (const other of selected) {
                    if (other === face || touching.has(other)) continue;
                    const no = normalOf(other);
                    if (!no) continue;
                    const q = -no.dot(n);
                    if (!(q > 0)) continue; // not facing back along the ray
                    if (!raycastFace(other, mesh.getFaceVertices(other), ray, hit)) continue;
                    const gap = hit.distanceTo(origin) + nudge;
                    const t = side * gap * q / (1 + q);
                    const limit: PlaneMoveLimit = { t, reason: 'walls-meet', faceIds: [face.id, other.id], vertexIds: [] };
                    if (side < 0) { if (!behind || t > behind.t) behind = limit; }
                    else if (!front || t < front.t) front = limit;
                }
            }
        }
    }
    return { behind, front };
}
