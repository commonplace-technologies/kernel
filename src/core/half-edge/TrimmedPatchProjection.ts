/**
 * Points projected onto a trimmed patch's surface with no seed, or seeded
 * from a loop's trims, and the surface's poles (ADR-028 R4 slice 3): the
 * searches rule 27 reads a loop's vertices and boundary through
 * (`TrimmedPatch`).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { type GridSurfaceValue, gridScale, gridSurfaceEval } from '../math/GridSurface';
import { projectFromSeed } from '../math/SurfaceProjectionRefine';
import { TOLERANCES } from '../math/KernelTolerances';
import { projectToSurface, type SurfaceEval } from '../math/CurveSurfaceSolve';

/**
 * Within this of the surface's scale a point is on a pole: the distance at
 * which two points a curve × surface solve found are one point. A vertex a
 * Boolean placed on a pole sits within the solid's resolution of it (`1e-9`
 * of the solid's diagonal), which can be more than `1e-9` of the patch's
 * own scale: OpenCASCADE `bopcut_simple/ZI4` leaves a sphere octant's pole
 * vertex `3.5e-9` beside it, and read off the pole the vertex took the `u`
 * of the edge before it, so the collapsed side was not opened and the
 * region lost a corner of its square (`TrimmedPatch.nearPoleVertex.test.ts`).
 */
const POLE_ON_REL = TOLERANCES.curveSurfacePointMergeRel;

/**
 * A point of a patch with a pole, projected with no seed. The coarse
 * search can start at the pole, where `S_u` vanishes and Gauss–Newton
 * moves in `v` only, leaving the point at the wrong `u`; so the search
 * also starts from the cell row next to the pole, at each of a few `u`.
 */
function projectBesidePole(s: SurfaceEval, p: Vector3, poleV: 0 | 1): { u: number; v: number; dist: number } {
    let best = projectToSurface(s, p);
    const n = POLE_SEEDS;
    const v = poleV === 0 ? s.v0 + (s.v1 - s.v0) / n : s.v1 - (s.v1 - s.v0) / n;
    for (let i = 0; i <= n; i++) {
        const r = projectToSurface(s, p, { u: s.u0 + ((s.u1 - s.u0) * i) / n, v });
        if (r.dist < best.dist) best = r;
    }
    return best;
}

/** `u` seeds beside a pole ({@link projectBesidePole}). */
const POLE_SEEDS = 8;

/**
 * `p` projected onto the surface with no seed. Next to a cap's pole
 * (ADR-028 R4 slice 3) the search can stop at the pole, where `S_u`
 * vanishes, short of the point; when it lands farther than `tol`, the
 * search also starts from the cell row beside the pole
 * ({@link projectBesidePole}). `s` is `g`'s evaluator, when the caller has it.
 * @internal
 */
export function projectNearPole(
    g: GridSurfaceValue, p: Vector3, tol: number, s: SurfaceEval = gridSurfaceEval(g),
): { u: number; v: number; dist: number } {
    // `s` is `g`'s evaluator, looked up once (a lookup compares every number of the surface).
    const q = projectToSurface(s, p);
    if (q.dist <= tol) return q;
    let best = q;
    for (const pole of gridPoles(g)) {
        const r = projectBesidePole(s, p, pole.v);
        if (r.dist < best.dist) best = r;
    }
    return best;
}

/**
 * How far `p` lies off the surface ({@link projectNearPole}).
 * @internal
 */
export const distanceToGrid = (g: GridSurfaceValue, p: Vector3, tol: number): number => projectNearPole(g, p, tol).dist;

/**
 * How far a loop's vertex (the end of `he`) lies off the surface: searched
 * from the ends of the trims that meet there too, where they have them
 * (the vertex's own `(u, v)`). With no seed the search can settle
 * elsewhere on a long narrow patch and read a vertex that is on the
 * surface (to 1e-17 at its trims' ends) as 1e-4 off it (ABC 00067529,
 * 00069433).
 * @internal
 */
export function vertexDistanceToGrid(g: GridSurfaceValue, he: HalfEdge, tol: number): number {
    const p = he.vertex.position;
    // The seeded searches first: next to their seed they are a few steps,
    // where the search with no seed scans the whole coarse grid. Either
    // landing within `tol` is a point of the surface that near.
    let d = Infinity;
    const end = he.paramTrim?.pieces[he.paramTrim.pieces.length - 1]?.controls[3], start = he.next?.paramTrim?.pieces[0]?.controls[0];
    if (!end && !start) return distanceToGrid(g, p, tol);
    const s = gridSurfaceEval(g);
    for (const q of [end, start]) {
        if (d <= tol || !q) continue;
        d = Math.min(d, projectFromSeed(s, p, { u: q[0], v: q[1] }).dist);
    }
    return d <= tol ? d : Math.min(d, projectNearPole(g, p, tol, s).dist);
}

/**
 * ADR-028 R4 slice 3 — the collapsed `v`-sides of a patch or of a NURBS
 * surface's net (a revolved cap's pole, a sphere's two: every control of
 * the row `j = 0`, or of the last row, equal), each with a test for a
 * point on it; none for any other surface. Exact equality: the builder
 * writes one value, and a carry moves each copy the same way.
 * @internal
 */
export function gridPoles(g: GridSurfaceValue): { v: 0 | 1; point: Vector3; at: (p: Vector3) => boolean }[] {
    const net = g.kind === 'rational-bezier-bicubic-patch'
        ? { controls: g.controls, nu: 4, nv: 4 }
        : g.kind === 'nurbs-surface-bicubic' || g.kind === 'nurbs-surface' ? { controls: g.surface.controls, nu: g.surface.countU, nv: g.surface.countV } : null;
    if (!net || net.controls.length !== net.nu * net.nv) return [];
    const tol = POLE_ON_REL * gridScale(g);
    const out: { v: 0 | 1; point: Vector3; at: (p: Vector3) => boolean }[] = [];
    for (const [j, v] of [[0, 0], [net.nv - 1, 1]] as const) {
        const c = net.controls[j];
        let collapsed = true;
        for (let i = 1; i < net.nu && collapsed; i++) collapsed = net.controls[i * net.nv + j].equals(c);
        if (collapsed) out.push({ v, point: c, at: (p) => p.distanceTo(c) <= tol });
    }
    return out;
}

/**
 * Is `p` at one of the poles?
 * @internal
 */
export const atPole = (poles: ReturnType<typeof gridPoles>, p: Vector3) => poles.some((pole) => pole.at(p));
