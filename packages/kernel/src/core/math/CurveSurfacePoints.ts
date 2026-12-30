/**
 * The points a curve × surface solve found, told apart: one per place, the
 * same places at two resolutions, and how fine a surface has to be read
 * for two of them on it not to pass for one.
 *
 * @module
 */
import type { Vector3 } from './linear';
import type { CurveSurfacePoint, SurfaceEval } from './CurveSurfaceSolve';
import { TOLERANCES } from './KernelTolerances';

/**
 * One point per place: two converged points closer than a fraction of the
 * scale are one (the tangent ones within `√tol`, as their position is only
 * known to that).
 * @internal
 */
export function dedupePoints(points: CurveSurfacePoint[], scale: number): CurveSurfacePoint[] {
    const sorted = points.slice().sort((p, q) => p.t - q.t);
    const out: CurveSurfacePoint[] = [];
    for (const p of sorted) {
        const near = out.find((q) => {
            const r = (p.tangent && q.tangent ? TOLERANCES.curveSurfaceTangentMergeRel : TOLERANCES.curveSurfacePointMergeRel) * scale;
            return q.point.distanceTo(p.point) <= r;
        });
        if (!near) { out.push(p); continue; }
        if (p.residual < near.residual) Object.assign(near, p);
    }
    return out;
}

/**
 * Whether two resolutions found the same points.
 * @internal
 */
export function samePointSets(a: readonly CurveSurfacePoint[], b: readonly CurveSurfacePoint[], scale: number): boolean {
    // A tangent stretch (an overlap) yields one point per leaf, so its
    // count follows the resolution; compare transversal points only, and
    // whether tangent contact was seen at all.
    const ta = a.filter((p) => !p.tangent), tb = b.filter((p) => !p.tangent);
    if (ta.length !== tb.length) return false;
    if ((a.length > ta.length) !== (b.length > tb.length)) return false;
    return ta.every((p) => tb.some((q) => q.point.distanceTo(p.point) <= TOLERANCES.curveSurfaceAgreementRel * scale));
}

/**
 * How many of `points` cross the surface, not only touch it.
 * @internal
 */
export const crossingsIn = (points: readonly CurveSurfacePoint[]): number => points.filter((p) => !p.tangent).length;

/**
 * The surface's shorter way across, through its middle.
 * @internal
 */
export function widthOf(surf: SurfaceEval): number {
    const across = (at: (s: number) => Vector3): number => {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += at(k / 4).distanceTo(at((k + 1) / 4));
        return sum;
    };
    const um = (surf.u0 + surf.u1) / 2, vm = (surf.v0 + surf.v1) / 2;
    return Math.min(
        across((s) => surf.point(surf.u0 + (surf.u1 - surf.u0) * s, vm)),
        across((s) => surf.point(um, surf.v0 + (surf.v1 - surf.v0) * s)),
    );
}
