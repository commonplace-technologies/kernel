/**
 * The rim crossings of `splitGridRim` (`TrimmedPatch.ts`, moved out at its
 * file-size entry): where an edge meets a cell line, read on the edge.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { gridSurfaceEval, projectToGrid, type GridSurfaceValue } from '../math/GridSurface';
import type { UvPoint } from '../math/RuledStripTrim';
import { RIM_CROSSING_ON_REL, RIM_CROSSING_UV, RIM_PARAM_RESOLUTION, RIM_SAMPLE_ON_REL } from '../math/tolerances/halfEdge';

/** Uniform parameters per edge {@link rimParamOf} brackets a point's parameter on. */
const RIM_PARAM_SAMPLES = 128;
/** The most steps the crossing solve takes. */
const RIM_CROSSING_ITERATIONS = 40;
/** Per `splitGridRim` call (an edit moves an edge's points, not its object). */
let rimParamCache = new Map<HalfEdge, { params: number[]; pts: Vector3[]; at: Map<Vector3, number> }>();

/** The parameter of `he` nearest `p`, from `from` on (a closed edge passes
 * its start twice): the nearest of a uniform sampling, refined by golden
 * section between its neighbors. */
function rimParamOf(he: HalfEdge, p: Vector3, from = 0): number {
    let c = rimParamCache.get(he);
    if (!c) {
        const params = Array.from({ length: RIM_PARAM_SAMPLES + 1 }, (_, i) => i / RIM_PARAM_SAMPLES);
        c = { params, pts: sampleHalfEdgeAtParameters(he, params), at: new Map() };
        rimParamCache.set(he, c);
    }
    const known = from === 0 ? c.at.get(p) : undefined;
    if (known !== undefined) return known;
    let k = -1;
    for (let i = 0; i < c.pts.length; i++) {
        if (c.params[i] < from - 1 / RIM_PARAM_SAMPLES) continue;
        if (k < 0 || c.pts[i].distanceToSquared(p) < c.pts[k].distanceToSquared(p)) k = i;
    }
    // Golden section between its neighbors.
    let lo = Math.max(from, c.params[Math.max(0, k - 1)]), hi = c.params[Math.min(c.params.length - 1, k + 1)];
    const d = (u: number) => sampleHalfEdgeAtParameters(he, [u])[0].distanceToSquared(p);
    const r = (Math.sqrt(5) - 1) / 2;
    let x = hi - r * (hi - lo), y = lo + r * (hi - lo);
    let dx = d(x), dy = d(y);
    while (hi - lo > RIM_PARAM_RESOLUTION) {
        if (dx < dy) { hi = y; y = x; dy = dx; x = hi - r * (hi - lo); dx = d(x); }
        else { lo = x; x = y; dx = dy; y = lo + r * (hi - lo); dy = d(y); }
    }
    const u = (lo + hi) / 2;
    if (from === 0) c.at.set(p, u);
    return u;
}

/**
 * Is `x` on the edge `he` near its samples `p` and `q`?
 * @internal
 */
export function onRim(he: HalfEdge, x: Vector3, p: Vector3, q: Vector3): boolean {
    const len = p.distanceTo(q);
    if (!(len > 0)) return true;
    const near = sampleHalfEdgeAtParameters(he, [rimParamOf(he, x, rimParamOf(he, p))])[0];
    return near.distanceTo(x) <= RIM_CROSSING_ON_REL * len;
}

/**
 * The point where the edge `he` crosses the cell line through `c`, between
 * its samples `p` and `q` (at `a`, `b` in the unit domain): coordinate `k`
 * of the edge's image reaches `c[k]`. Found on the edge by regula falsi
 * (Illinois) on its parameter, each point projected onto the surface;
 * `null` when the edge cannot be read through `p` and `q`, or the solve
 * does not meet the line.
 * @internal
 */
export function rimCrossing(
    g: GridSurfaceValue, he: HalfEdge, p: Vector3, q: Vector3, a: UvPoint, b: UvPoint, c: UvPoint, uGrid: readonly number[],
): Vector3 | null {
    const k: 0 | 1 = a[0] !== b[0] && uGrid.includes(c[0]) ? 0 : 1;
    const value = c[k];
    const len = p.distanceTo(q);
    if (!(len > 0)) return null;
    let lo = rimParamOf(he, p), hi = rimParamOf(he, q, lo);
    if (!(hi > lo)) return null;
    const [pp, qq] = sampleHalfEdgeAtParameters(he, [lo, hi]);
    const tol = RIM_SAMPLE_ON_REL * len;
    if (pp.distanceTo(p) > tol || qq.distanceTo(q) > tol) return null;
    let flo = a[k] - value, fhi = b[k] - value;
    if (flo * fhi > 0) return null;
    const s = gridSurfaceEval(g);
    const span = k === 0 ? s.u1 - s.u0 : s.v1 - s.v0, base = k === 0 ? s.u0 : s.v0;
    // The first foot is seeded on the chord `a → b` (the coarse grid's
    // search, unseeded, cost ABC 00068663 a minute over its long rims).
    const lo0 = lo, hi0 = hi;
    let seed: { u: number; v: number } | undefined;
    let side = 0;
    for (let it = 0; it < RIM_CROSSING_ITERATIONS; it++) {
        const u = flo === fhi ? (lo + hi) / 2 : lo + (hi - lo) * flo / (flo - fhi);
        if (!seed) {
            const t = (u - lo0) / (hi0 - lo0);
            seed = { u: s.u0 + (a[0] + (b[0] - a[0]) * t) * (s.u1 - s.u0), v: s.v0 + (a[1] + (b[1] - a[1]) * t) * (s.v1 - s.v0) };
        }
        const pt = sampleHalfEdgeAtParameters(he, [u])[0];
        const pr = projectToGrid(g, pt, seed);
        seed = { u: pr.u, v: pr.v };
        const f = ((k === 0 ? pr.u : pr.v) - base) / span - value;
        if (Math.abs(f) <= RIM_CROSSING_UV) return pt;
        if (f * flo < 0) { hi = u; fhi = f; if (side === -1) flo /= 2; side = -1; }
        else { lo = u; flo = f; if (side === 1) fhi /= 2; side = 1; }
    }
    // Not met: the edge and its trim disagree here by more than the cell
    // line's step (the surface's projection of the edge stays one side of
    // the line between `p` and `q`).
    return null;
}

/**
 * The point of the edge `he` the fraction `t` of the way from its sample
 * `p` to its sample `q`, by parameter; `null` when the edge cannot be read
 * through `p` and `q`.
 * @internal
 */
export function rimAtFraction(he: HalfEdge, p: Vector3, q: Vector3, t: number): Vector3 | null {
    const len = p.distanceTo(q);
    if (!(len > 0)) return null;
    const lo = rimParamOf(he, p), hi = rimParamOf(he, q, lo);
    if (!(hi > lo)) return null;
    const [pp, qq, x] = sampleHalfEdgeAtParameters(he, [lo, hi, lo + (hi - lo) * t]);
    const tol = RIM_SAMPLE_ON_REL * len;
    return pp.distanceTo(p) <= tol && qq.distanceTo(q) <= tol ? x : null;
}

/**
 * Forget the edges' parameter samples: once per `splitGridRim` call, and
 * on its way out (the cache holds the mesh's half-edges).
 * @internal
 */
export function resetRimParams(): void {
    rimParamCache = new Map();
}
