/**
 * The window of a face's parameter domain a plane's section is marched
 * over (`PlaneFaceIntersection.solveMarch`).
 *
 * A `trimmed-patch` face may be a small region of a large grid surface:
 * an imported thread face is a few millimeters of a helical net that
 * winds 500 mm in `u` (ABC 00068663). A march over the whole domain at
 * the levels' resolution puts a node every few millimeters along the
 * thread, so a section crossing the face's region between two nodes'
 * rows is never seen, and two coarse levels that both miss it agree (and
 * certify the empty answer). Marched over the region's own box instead,
 * the same levels resolve the region.
 *
 * @internal
 */
import type { SurfaceEval } from './CurveSurfaceSolve';
import type { FaceModel } from './CurveSurfaceIntersection';
import { pieceBox } from './FaceTrimRegion';

/** A side of the region's box past which the window is the whole domain: it would gain little. */
const WHOLE_SIDE = 0.5;
/** The window's margin round the region's box, as a share of the box's side. */
const MARGIN = 0.125;

/**
 * `m.surf`, its domain narrowed to the box of the face's outer loop (with
 * a margin) when that box is much smaller than the domain; else `m.surf`
 * itself. Only an open domain with an outer loop of pieces is narrowed.
 * @internal
 */
export function marchWindow(m: FaceModel): SurfaceEval {
    const surf = m.surf!;
    const outer = m.region.outer;
    if (surf.closedU || m.region.period !== null || !outer || outer.kind !== 'path' || outer.pieces.length === 0) return surf;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of outer.pieces) {
        const b = pieceBox(p);
        if (!b) return surf;
        x0 = Math.min(x0, b.x0); x1 = Math.max(x1, b.x1); y0 = Math.min(y0, b.y0); y1 = Math.max(y1, b.y1);
    }
    const du = surf.u1 - surf.u0, dv = surf.v1 - surf.v0;
    if (!(x1 >= x0 && y1 >= y0) || !(du > 0 && dv > 0)) return surf;
    if ((x1 - x0) / du > WHOLE_SIDE && (y1 - y0) / dv > WHOLE_SIDE) return surf;
    const mu = MARGIN * (x1 - x0), mv = MARGIN * (y1 - y0);
    const u0 = Math.max(surf.u0, x0 - mu), u1 = Math.min(surf.u1, x1 + mu);
    const v0 = Math.max(surf.v0, y0 - mv), v1 = Math.min(surf.v1, y1 + mv);
    if (!(u1 > u0 && v1 > v0)) return surf;
    return {
        u0, u1, v0, v1, closedU: false, scale: surf.scale,
        point: (u, v) => surf.point(u, v),
        partials: (u, v) => surf.partials(u, v),
        pointInto: surf.pointInto ? (u, v, out) => surf.pointInto!(u, v, out) : undefined,
        partialsInto: surf.partialsInto ? (u, v, su, sv) => surf.partialsInto!(u, v, su, sv) : undefined,
        nodes: () => surf.nodes(),
    };
}
