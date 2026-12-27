/**
 * What a push's cutter (or the solid it adds) keeps of the part it was
 * swept from. The cutter is built on the pushed face's own outline, but as
 * an exact solid: an imported edge that stands off the faces beside it
 * within its tolerance is copied without that tolerance. The part and the
 * cutter then share the edge and read it at two bands, and a cut that ends
 * along it is put on the edge's corner in one and beside it in the other
 * (ABC 00068761).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { toleranceContext } from '../ToleranceContext';
import { TOLERANCES } from '../math/KernelTolerances';
import { outlinePlane } from './FaceFlatness';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { mayBorderTolerantEdge } from './ToleranceOps';

const place = (p: Vector3): string => `${p.x},${p.y},${p.z}`;

/** An edge's two ends, whichever way it runs. */
const endsKey = (h: HalfEdge): string => [place(h.vertex.position), place(h.twin!.vertex.position)].sort().join(' ');

/**
 * Put on each edge of `cutter` that copies an edge of `host` (the same
 * ends, bit for bit) that edge's tolerance, and on its ends; and on the
 * corners of a flat face that stands off flat (the cap the copied face is
 * pushed to) how far off its plane its outline stands. That is one number
 * for the face, not each corner's own distance: the plane is the mean of
 * the outline, and moves as the imprint puts corners in it. Nothing
 * changes where `host` holds no tolerance. An edge beside a curved wall
 * that may not border a tolerant edge (rule 35) stays exact: with the
 * tolerance the cutter would not be a valid solid (ABC 00062894).
 * @internal
 */
export function carryHostTolerances(host: HalfEdgeMesh, cutter: HalfEdgeMesh): void {
    const tols = new Map<string, number>();
    for (const h of host.halfEdges.values()) {
        if (!h.twin || h.tol === undefined) continue;
        const k = endsKey(h);
        tols.set(k, Math.max(h.tol, tols.get(k) ?? 0));
    }
    if (tols.size === 0) return;
    const widen = (x: { tol?: number }, tol: number): void => { x.tol = Math.max(x.tol ?? 0, tol); };
    for (const h of cutter.halfEdges.values()) {
        const tol = h.twin ? tols.get(endsKey(h)) : undefined;
        if (tol === undefined || !mayBorderTolerantEdge(cutter, h) || !mayBorderTolerantEdge(cutter, h.twin!)) continue;
        widen(h, tol);
        widen(h.vertex, tol);
    }
    for (const f of cutter.faces.values()) {
        if (f.surface.kind !== 'planar' || cutter.isFaceOuterLoopPlanar(f, TOLERANCES.facePlanarity)) continue;
        const plane = outlinePlane(cutter, f, toleranceContext.linear);
        if (plane && plane.off > 0) for (const v of cutter.getFaceVertices(f)) widen(v, plane.off);
    }
    // A corner with a tolerance of its own is not below any of its edges' (rule 35), the cutter's own among them.
    for (const h of cutter.halfEdges.values()) if (h.tol !== undefined && h.vertex.tol !== undefined) widen(h.vertex, h.tol);
}
