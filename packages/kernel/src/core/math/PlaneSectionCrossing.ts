/**
 * Where a plane section of a patch crosses itself: the march joins the
 * two branches cells away from the crossing, and the chain is cut there
 * (ABC 0007-00077468). Split out of `PlaneFaceIntersection.ts`.
 *
 * @internal
 */

import type { SurfaceEval } from './CurveSurfaceSolve';
import type { Chain } from './PlaneFaceIntersection';
import { FLOAT64_EPSILON } from './tolerances/basis';
import * as libm from './fdlibm';

/** Finite-difference step, relative to the domain. */
const FD_STEP = libm.cbrt(FLOAT64_EPSILON);

/** How sharply (radians) a marched chain may turn at a node before it is read as two branches meeting there. */
const CROSSING_TURN = 0.5;
/** How many march cells from the sharp turn the crossing may lie. */
const CROSSING_CELLS = 12;

/**
 * @internal
 * A chain cut where the section crosses itself: the patch holds a line
 * of the plane and another branch crosses it (ABC 0007-00077468, a
 * u-line of the patch in the plane crossed at a slope of 0.15 in (u, v)).
 * Marching squares cannot resolve a crossing that lies on a grid line or
 * runs shallow through a row of cells: it joins one branch to the other
 * cells away from the crossing, and the chain turns sharply there. At
 * such a turn the crossing is found as the zero of `∇f` (Newton from
 * the turn), kept where `f` is within `tol` and it lies within
 * {@link CROSSING_CELLS} cells; the chain is cut at the turn, and each
 * side ends at the crossing, exactly. Without it the points between the
 * turn and the crossing go back to the plane by a Newton step that, so
 * near two branches, lands on either.
 */
export function splitAtCrossing(
    chain: Chain, surf: SurfaceEval, f: (u: number, v: number) => number, grad: (u: number, v: number) => [number, number],
    tol: number, W: (u: number) => number, Nu: number, Nv: number = Nu,
): Chain[] {
    if (chain.closed || chain.nodes.length < 3) return [chain];
    const ps = chain.nodes.map(([u, v]) => surf.point(W(u), v));
    let at = -1, worst = CROSSING_TURN;
    for (let i = 1; i + 1 < ps.length; i++) {
        const d0 = ps[i].clone().sub(ps[i - 1]), d1 = ps[i + 1].clone().sub(ps[i]);
        if (d0.lengthSq() === 0 || d1.lengthSq() === 0) continue;
        const t = d0.angleTo(d1);
        if (t > worst) { worst = t; at = i; }
    }
    if (at < 0) return [chain];
    const [u, v] = chain.nodes[at];
    const c = criticalPoint(grad, u, v, surf, W);
    if (!c || !(Math.abs(f(c[0], c[1])) <= tol)) return [chain];
    const per = surf.u1 - surf.u0;
    const cu = surf.closedU ? c[0] + per * Math.round((u - c[0]) / per) : c[0];
    if (Math.abs(cu - u) > (CROSSING_CELLS * per) / Nu || Math.abs(c[1] - v) > (CROSSING_CELLS * (surf.v1 - surf.v0)) / Nv) return [chain];
    const x: [number, number] = [cu, c[1]];
    const head: Chain = { nodes: [...chain.nodes.slice(0, at), x], closed: false };
    const tail: Chain = { nodes: [x, ...chain.nodes.slice(at + 1)], closed: false };
    return [...splitAtCrossing(head, surf, f, grad, tol, W, Nu, Nv), ...splitAtCrossing(tail, surf, f, grad, tol, W, Nu, Nv)];
}

/**
 * @internal
 * Newton on `∇f = 0` (FD Hessian of the analytic gradient), inside the domain.
 */
export function criticalPoint(
    grad: (u: number, v: number) => [number, number],
    u: number, v: number, surf: SurfaceEval, W: (u: number) => number,
): [number, number] | null {
    const hu = FD_STEP * (surf.u1 - surf.u0), hv = FD_STEP * (surf.v1 - surf.v0);
    for (let it = 0; it < 40; it++) {
        const g = grad(u, v);
        const gu1 = grad(u + hu, v), gu0 = grad(u - hu, v), gv1 = grad(u, v + hv), gv0 = grad(u, v - hv);
        const H11 = (gu1[0] - gu0[0]) / (2 * hu), H12 = (gv1[0] - gv0[0]) / (2 * hv);
        const H21 = (gu1[1] - gu0[1]) / (2 * hu), H22 = (gv1[1] - gv0[1]) / (2 * hv);
        const det = H11 * H22 - H12 * H21;
        if (!(Math.abs(det) > 0)) return null;
        const du = -(g[0] * H22 - H12 * g[1]) / det, dv = -(H11 * g[1] - H21 * g[0]) / det;
        u += du; v += dv;
        if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
        if (!surf.closedU && (u < surf.u0 || u > surf.u1)) return null;
        if (v < surf.v0 || v > surf.v1) return null;
        if (Math.abs(du) <= 4 * FLOAT64_EPSILON * (surf.u1 - surf.u0) && Math.abs(dv) <= 4 * FLOAT64_EPSILON * (surf.v1 - surf.v0)) break;
    }
    return [W(u), v];
}
