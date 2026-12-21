/**
 * The side strips of a sub-region bump on a curved wall
 * (`extrudeFaceSubRegionBump`): see {@link ruleTrimStrips}.
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isSurfaceTrim } from './EdgeCurve';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { newellNormal } from './ShortCurvedLoop';
import { getPlanarityRel } from './useExactTopology';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { MAX_BOUNDARY_WALK_STEPS } from './FaceBounds';

/**
 * The side strip over a curved trim of the window (its sill or head) runs
 * from that trim up the per-vertex normals to the straight top edge.
 * `makeQuadRuledSurface` labels a quad carrying a trim `planar`, which it
 * is only where the normals stay in the trim's plane (a horizontal sill on
 * a cylinder); on a frustum or any wall whose normals tilt along the trim
 * it is not. Each such strip is the ruled surface between the trim and
 * the top edge, its rulings the two pillars, as a developed disc's bump
 * wall is (`DevelopedDiscBump`): label it so.
 * @internal
 */
export function ruleTrimStrips(host: HalfEdgeMesh, innerLoopHalfEdge: HalfEdge): void {
    let h: HalfEdge | null = innerLoopHalfEdge;
    let steps = 0;
    do {
        const strip = h.twin?.face;
        if (strip && strip.surface.kind === 'planar' && strip.innerLoops.length === 0) {
            const loop = host.getFaceHalfEdges(strip, 'outer');
            const i = loop.findIndex((e) => isSurfaceTrim(e.curve));
            if (loop.length === 4 && i >= 0
                && loop[(i + 1) % 4].curve.type === 'line' && loop[(i + 2) % 4].curve.type === 'line' && loop[(i + 3) % 4].curve.type === 'line'
                && !loopIsFlat(host, loop)) {
                strip.surface = { kind: 'ruled', railA: loop[i], railB: loop[(i + 2) % 4] };
            }
        }
        h = h.next;
    } while (h && h !== innerLoopHalfEdge && ++steps < MAX_BOUNDARY_WALK_STEPS);
}

/** Does the loop, curved edges sampled on the mesh, lie in one plane (the kernel's band, as rule 24 reads it)? */
function loopIsFlat(host: HalfEdgeMesh, loop: readonly HalfEdge[]): boolean {
    const pts: Vector3[] = [];
    for (const e of loop) {
        if (e.curve.type === 'line') { pts.push(e.vertex.position); continue; }
        pts.push(...sampleHalfEdgeUniform(e, 5, host).slice(1));
    }
    const n = newellNormal(pts);
    const len = n.length();
    if (!(len > 0) || !Number.isFinite(len)) return false;
    n.divideScalar(len);
    const band = planarityBand(scaleFor(pts), getPlanarityRel());
    const p0 = pts[0];
    return pts.every((q) => Math.abs(n.x * (q.x - p0.x) + n.y * (q.y - p0.y) + n.z * (q.z - p0.z)) <= band);
}
