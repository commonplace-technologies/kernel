/**
 * A point of a plane's section of a surface, put back on the plane: the
 * march's nodes are on it, a point read between two of them is not
 * (`PlaneFaceIntersection` marched records).
 * @module
 */
import type { SurfaceEval } from './CurveSurfaceSolve';

/** Newton steps at most. */
const SECTION_NEWTON_STEPS = 30;

/**
 * `(u, v)` moved from `(u0, v0)` (where the march's nodes put it) onto
 * `f = 0`, the plane's equation on the surface (`grad` its gradient in
 * `(u, v)`), by the step least in `(u, v)`: the march's own correction.
 * `miss` is how far from the plane it ends.
 * @internal
 */
export function sectionNewtonLeast(
    surf: SurfaceEval, f: (u: number, v: number) => number, grad: (u: number, v: number) => [number, number],
    u0: number, v0: number, stop: number,
): { u: number; v: number; miss: number } {
    const clampU = (x: number) => (surf.closedU ? x : Math.min(surf.u1, Math.max(surf.u0, x)));
    const clampV = (x: number) => Math.min(surf.v1, Math.max(surf.v0, x));
    let u = u0, v = v0, fv = f(u, v);
    for (let it = 0; it < SECTION_NEWTON_STEPS && Math.abs(fv) > stop; it++) {
        const g = grad(u, v);
        const gg = g[0] * g[0] + g[1] * g[1];
        if (!(gg > 0)) break;
        const nu = clampU(u - (fv * g[0]) / gg), nv = clampV(v - (fv * g[1]) / gg);
        const nf = f(nu, nv);
        if (!(Math.abs(nf) < Math.abs(fv))) break;
        u = nu; v = nv; fv = nf;
    }
    return { u, v, miss: Math.abs(fv) };
}

/**
 * `(u, v)` moved from where the nodes put it onto `f = 0`, step by step,
 * each the one that moves least on the surface (the least-norm step in the
 * surface's own metric, square to the curve: the step least in `(u, v)`
 * slides along the curve where one parameter runs far faster than the
 * other, as on an imported patch whose `v` spans 1e-3 of its `u`), else
 * the step least in `(u, v)`; where the domain's edge stops a step (the
 * curve runs along the edge), the step in the other parameter alone.
 * Whichever lands nearest `f = 0` and stays within `reach` (the march's
 * own step) of where the nodes put the point: a step farther has jumped
 * (a near-singular metric, a pole) or crossed to another branch. Stops
 * within `stop` of the plane, or when no step lands nearer.
 * @internal
 */
export function sectionNewtonSquare(
    surf: SurfaceEval, f: (u: number, v: number) => number, grad: (u: number, v: number) => [number, number],
    W: (u: number) => number, u0: number, v0: number, reach: number, stop: number,
): [number, number] {
    const clampU = (x: number) => (surf.closedU ? x : Math.min(surf.u1, Math.max(surf.u0, x)));
    const clampV = (x: number) => Math.min(surf.v1, Math.max(surf.v0, x));
    const P0 = surf.point(W(u0), v0);
    let u = u0, v = v0, fv = f(u, v);
    for (let it = 0; it < SECTION_NEWTON_STEPS && Math.abs(fv) > stop; it++) {
        const g = grad(u, v);
        const gg = g[0] * g[0] + g[1] * g[1];
        if (!(gg > 0)) break;
        const { su, sv } = surf.partials(W(u), v);
        const E = su.dot(su), F = su.dot(sv), G = sv.dot(sv);
        const det = E * G - F * F;
        const steps: Array<[number, number]> = [];
        const push = (tu: number, tv: number) => {
            steps.push([clampU(tu), clampV(tv)]);
            if (clampV(tv) !== tv && g[0] !== 0) steps.push([clampU(u - fv / g[0]), v]);
            if (clampU(tu) !== tu && g[1] !== 0) steps.push([u, clampV(v - fv / g[1])]);
        };
        if (det > 0) {
            const h0 = (G * g[0] - F * g[1]) / det, h1 = (E * g[1] - F * g[0]) / det;
            const gh = g[0] * h0 + g[1] * h1;
            if (gh > 0) push(u - (fv * h0) / gh, v - (fv * h1) / gh);
        }
        push(u - (fv * g[0]) / gg, v - (fv * g[1]) / gg);
        let best: [number, number, number] | null = null;
        for (const [nu, nv] of steps) {
            const nf = f(nu, nv);
            if (!(Math.abs(nf) < Math.abs(best ? best[2] : fv))) continue;
            if (!(surf.point(W(nu), nv).distanceTo(P0) <= reach)) continue;
            best = [nu, nv, nf];
        }
        if (!best) break;
        [u, v, fv] = best;
    }
    return [u, v];
}

/** Probes between two nodes of a chain where {@link leastStepMisses} tries the step least in `(u, v)`. */
const PROBES = 8;
/** The same where that step moves a point by more than the spacing of those. */
const SLIDE_PROBES = 128;

/**
 * Whether {@link sectionNewtonLeast} misses the plane by more than `tol`
 * from anywhere between two nodes of a chain, `length` apart (`between(t)`
 * for `t` from 0 to 1): on an imported patch whose parameters run at very
 * different rates (ABC 00068334). Probed at eighths: at quarters, ABC 0007
 * 00078866's steps missed by 6.8e-7 (a band of 8e-11) between the probes,
 * and its section left the plane. Finer where the steps are long: ABC
 * 00062121's missed over a crease of the surface, for a fortieth of the way.
 * @internal
 */
export function leastStepMisses(
    surf: SurfaceEval, f: (u: number, v: number) => number, grad: (u: number, v: number) => [number, number],
    W: (u: number) => number, between: (t: number) => [number, number], length: number, stop: number, tol: number,
): boolean {
    const least = (t: number) => sectionNewtonLeast(surf, f, grad, ...between(t), stop);
    let slides = false;
    for (let k = 1; k < PROBES; k++) {
        const [u, v] = between(k / PROBES), r = least(k / PROBES);
        if (r.miss > tol) return true;
        slides ||= surf.point(W(u), v).distanceTo(surf.point(W(r.u), r.v)) * PROBES > length;
    }
    for (let k = 1; k < SLIDE_PROBES && slides; k++) if (least(k / SLIDE_PROBES).miss > tol) return true;
    return false;
}
