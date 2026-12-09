/**
 * A surface closed round on itself without saying so (a grid surface
 * whose first and last columns are one curve: a revolved B-spline) has
 * its seam on its domain's edge, and the coarse samples either side of it
 * are one point. `CurveSurfaceSolve.refineProjection` clamps at the edge,
 * so a search started on one side cannot reach a point a hair before the
 * other (ABC 00069433: read 4e-4 off a surface it lies on). The
 * projection starts from each of those samples as well.
 */
import type { Vector3 } from './linear';
import { RESOLUTION_REL } from './tolerances/basis';

type Sample = { u: number; v: number; p: Vector3 };
type Domain = { u0: number; u1: number; v0: number; v1: number; scale: number };

const onEdge = (s: Domain, x: { u: number; v: number }): boolean => x.u === s.u0 || x.u === s.u1 || x.v === s.v0 || x.v === s.v1;

/**
 * At most three more starts: the other domain-edge samples at `best`'s point (within the resolution of the surface's size).
 * @internal
 */
export function seamTwins(surf: Domain, grid: readonly Sample[], best: Sample): Sample[] {
    if (!onEdge(surf, best)) return [];
    const near = RESOLUTION_REL * surf.scale;
    const out: Sample[] = [];
    for (const g of grid) {
        if (out.length >= 3) break;
        if ((g.u !== best.u || g.v !== best.v) && onEdge(surf, g) && g.p.distanceTo(best.p) <= near) out.push(g);
    }
    return out;
}
