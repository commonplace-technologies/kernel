/**
 * A marched intersection curve cut where it leaves an edge both surfaces
 * share.
 *
 * Two walls standing on one rim (two lofts from the same circle, leaning
 * apart) meet along the rim, and again along a curve that ends on the
 * rim. Two curves of the surfaces' meeting pass through that end, so the
 * surfaces are tangent there. A march along the curve steps over the
 * tangency and lands on the rim past it, or goes on along the rim, where
 * the surfaces cross too: how far depended on the frame, and one combine
 * answered in place and was refused moved (fuzz guard
 * `hunt-hang-verbs-frame`).
 * @internal
 */
import { Vector3 } from './linear';
import type { SurfaceEval } from './CurveSurfaceSolve';
import { projectToSurface } from './SurfaceProjection';
import { PARAM_RESOLUTION } from './tolerances/basis';

/** A traced point: its parameters on both surfaces, and where it is. */
interface RunNode { u: number; v: number; s: number; t: number; P: Vector3 }

/** One surface of the pair, and its `u` brought into its domain. */
interface RunSurface { S: SurfaceEval; wrapU(u: number): number }

/** Steps each way along the edge in search of the tangency, over the span to the first node off it. */
const SEARCH_STEPS = 32;
/** Bisections: enough to take any bracket down to the double's resolution. */
const BISECTIONS = 128;

/** The end of the `v` domain whose edge passes within `tol` of `P` at `u`, or `null`. */
function edgeAt({ S, wrapU }: RunSurface, u: number, P: Vector3, tol: number): number | null {
    for (const v of [S.v0, S.v1]) if (S.point(wrapU(u), v).distanceTo(P) <= tol) return v;
    return null;
}

/** `nodes` with its start, on an edge the surfaces share, moved to the tangency the curve leaves the edge at; `null` where it does not start so. */
function cutStart(A: RunSurface, B: RunSurface, nodes: readonly RunNode[], tol: number): RunNode[] | null {
    const va = edgeAt(A, nodes[0].u, nodes[0].P, tol), vb = edgeAt(B, nodes[0].s, nodes[0].P, tol);
    if (va === null || vb === null) return null;
    let run = 1;
    while (run < nodes.length && edgeAt(A, nodes[run].u, nodes[run].P, tol) === va && edgeAt(B, nodes[run].s, nodes[run].P, tol) === vb) run++;
    if (run === nodes.length) return null; // the edge itself, which the caller reads as such
    const off = nodes[run];
    /** The shared edge's point at A's `u`, or `null` where B's edge is not there. */
    const onEdge = (u: number): RunNode | null => {
        const P = A.S.point(A.wrapU(u), va), q = projectToSurface(B.S, P, { u: off.s, v: vb });
        return B.S.point(B.wrapU(q.u), vb).distanceTo(P) <= tol ? { u, v: va, s: q.u, t: vb, P } : null;
    };
    /** Which way the surfaces cross along the edge: 0 at a tangency, of opposite signs around it. */
    const side = (n: RunNode): number => {
        const a = A.S.partials(A.wrapU(n.u), n.v), b = B.S.partials(B.wrapU(n.s), n.t);
        const na = new Vector3().crossVectors(a.su, a.sv), nb = new Vector3().crossVectors(b.su, b.sv);
        return na.cross(nb).dot(a.su);
    };
    const speed = A.S.partials(A.wrapU(off.u), va).su.length();
    const step = speed > 0 ? nodes[run - 1].P.distanceTo(off.P) / speed / SEARCH_STEPS : 0;
    const mid = onEdge(off.u);
    if (!mid || !(step > 0)) return null;
    // Outward from the edge's point beside the first node off it: the nearest tangency either way.
    const from = side(mid);
    let bracket: [number, number] | null = null;
    const walks = [1, -1].map((way) => ({ way, u: off.u, alive: true }));
    for (let k = 1; k <= SEARCH_STEPS && !bracket; k++) for (const w of walks) {
        const u = off.u + w.way * k * step, n = w.alive && !bracket ? onEdge(u) : null;
        if (!n) { w.alive = false; continue; }
        if (side(n) * from <= 0) bracket = [w.u, u]; else w.u = u;
    }
    if (!bracket) return null;
    let [lo, hi] = bracket;
    for (let k = 0; k < BISECTIONS && Math.abs(hi - lo) > PARAM_RESOLUTION * (A.S.u1 - A.S.u0); k++) {
        const u = (lo + hi) / 2, n = onEdge(u);
        if (!n) return null;
        if (side(n) * from <= 0) hi = u; else lo = u;
    }
    const end = onEdge((lo + hi) / 2);
    return end && [end, ...nodes.slice(run)];
}

/**
 * The marched `branch`, each end that lies on an edge (`v` at an end of
 * its domain) both surfaces have put at the point where the curve leaves
 * that edge: the nearest one where the surfaces are tangent. The branch
 * itself where neither end lies so, where it is a loop, or where the
 * whole of it lies on the edge.
 * @internal
 */
export function offSharedEdge<E extends string, T extends { nodes: RunNode[]; ends: [E | 'tangent', E | 'tangent'] | null }>(
    A: RunSurface, B: RunSurface, branch: T, tol: number,
): T {
    if (!branch.ends || branch.nodes.length < 3) return branch;
    const first = cutStart(A, B, branch.nodes, tol);
    const back = cutStart(A, B, [...(first ?? branch.nodes)].reverse(), tol);
    if (!first && !back) return branch;
    return { ...branch, nodes: back ? back.reverse() : first, ends: [first ? 'tangent' : branch.ends[0], back ? 'tangent' : branch.ends[1]] };
}
