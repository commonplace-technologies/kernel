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
/** Bisections: enough to take any bracket down to the double's resolution. */
const BISECTIONS = 64;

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
 *
 * Where the line of the plane is an edge of the patch and `∇f` is zero all
 * along it, the other branch leaves it at {@link edgeCrossing} instead.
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
    const e = edgeCrossing(surf, f, grad, u, v, tol, Nu, Nv);
    if (e) {
        const sides = [chain.nodes.slice(0, at), chain.nodes.slice(at + 1).reverse()].map((side) => endedAt(side, e));
        return [{ nodes: sides[0], closed: false }, { nodes: sides[1].reverse(), closed: false }]
            .flatMap((c) => splitAtCrossing(c, surf, f, grad, tol, W, Nu, Nv));
    }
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

/** Where a branch leaves an edge of the domain, (u, v)'s component `k` at `at`: the point `x`. */
interface EdgeCrossing { k: 0 | 1; at: number; x: [number, number] }

/**
 * Where a branch of the section leaves an edge of the patch that lies in
 * the plane, by a march's turn at `(u, v)`; `null` where no such edge is
 * near, or no branch leaves it there.
 *
 * On the edge `f` is zero, and where the patch stands square to the plane's
 * own wall all along it (a twisted side meeting a flat top squarely, and
 * the push's wall on the rim: ABC 00063470) so is `∇f`, so the crossing is
 * no isolated critical point. Elsewhere it is one, and `null` here: Newton's
 * method on `∇f` gives it to the last digits (the top of a pipe bent round a
 * tight turn, `SweepTightTurn.test.ts`). A row in from the edge the branch is a plain
 * change of sign. It is found by bisection one cell in, a half and a
 * quarter, and taken to the edge by Richardson extrapolation.
 */
function edgeCrossing(
    surf: SurfaceEval, f: (u: number, v: number) => number, grad: (u: number, v: number) => [number, number], u: number, v: number, tol: number, Nu: number, Nv: number,
): EdgeCrossing | null {
    const cell = [(surf.u1 - surf.u0) / Nu, (surf.v1 - surf.v0) / Nv], lo = [surf.u0, surf.v0], hi = [surf.u1, surf.v1];
    for (const k of [1, 0] as const) {
        if (k === 0 && surf.closedU) continue;
        const j = k === 1 ? 0 : 1, turn = [u, v][j], wraps = j === 0 && surf.closedU;
        for (const [at, into] of [[lo[k], 1], [hi[k], -1]] as const) {
            if (Math.abs([u, v][k] - at) > CROSSING_CELLS * cell[k]) continue;
            const g = (w: number, depth: number): number => { const n = at + into * depth * cell[k]; return k === 1 ? f(w, n) : f(n, w); };
            const inDomain = (w: number): boolean => wraps || (w >= lo[j] && w <= hi[j]);
            const reach = Array.from({ length: 2 * CROSSING_CELLS + 1 }, (_, i) => turn + (i - CROSSING_CELLS) * cell[j]).filter(inDomain);
            const slope = (w: number): number => Math.abs((k === 1 ? grad(w, at) : grad(at, w))[k]) * cell[k];
            if (!reach.every((w) => Math.abs(g(w, 0)) <= tol && slope(w) <= tol)) continue;
            // The change of sign nearest `near` along the row `depth` cells in.
            const root = (depth: number, near: number): number | null => {
                let best: [number, number] | null = null;
                for (let i = 1; i < reach.length; i++) {
                    if (g(reach[i - 1], depth) * g(reach[i], depth) > 0) continue;
                    const off = Math.abs((reach[i - 1] + reach[i]) / 2 - near);
                    if (!best || off < Math.abs((best[0] + best[1]) / 2 - near)) best = [reach[i - 1], reach[i]];
                }
                if (!best) return null;
                let [a, b] = best;
                const from = g(a, depth);
                for (let i = 0; i < BISECTIONS; i++) { const m = (a + b) / 2; if (g(m, depth) * from > 0) a = m; else b = m; }
                return (a + b) / 2;
            };
            const r1 = root(1, turn), r2 = r1 === null ? null : root(1 / 2, r1), r4 = r2 === null ? null : root(1 / 4, r2);
            if (r1 === null || r2 === null || r4 === null) continue;
            const w = (r1 - 6 * r2 + 8 * r4) / 3; // no first or second power of the depth left
            if (!inDomain(w) || Math.abs(w - turn) > CROSSING_CELLS * cell[j]) continue;
            return { k, at, x: k === 1 ? [w, at] : [at, w] };
        }
    }
    return null;
}

/** One side of a cut chain, its nodes up to the crossing, ended there: a side along the edge without the nodes past it. */
function endedAt(side: ReadonlyArray<[number, number]>, { k, at, x }: EdgeCrossing): Array<[number, number]> {
    const nodes = [...side], j = k === 1 ? 0 : 1;
    while (nodes.length > 1) {
        const last = nodes[nodes.length - 1], before = nodes[nodes.length - 2];
        if (last[k] !== at || before[k] !== at || (x[j] - last[j]) * (last[j] - before[j]) > 0) break;
        nodes.pop();
    }
    return [...nodes, x];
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
