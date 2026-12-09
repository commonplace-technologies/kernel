/**
 * How finely a trimmed patch's area and standalone fill chord a trim edge
 * in `(u, v)`.
 *
 * An edge nearly straight in space can bow in its surface's `(u, v)`
 * (ABC 00068511: a trim edge on a fillet band whose single chord left 15%
 * of a sliver face's region out of its area, and 8 % of its fill). Chording
 * it by its 3D sag alone keeps that bow out at every deviation, so the
 * chords follow the `(u, v)` bend too: the area's by the bend itself
 * ({@link uvChordsFor}), the fill's and the soup's by where the bend puts
 * the fill in space ({@link uvBentPolyline}).
 * @module
 */
import type { UvPoint } from '../math/RuledStripTrim';
import { TOLERANCES } from '../math/KernelTolerances';
import { type GridSurfaceValue, gridSurfaceEval, projectToGrid } from '../math/GridSurface';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { sampleHalfEdgeUniform, tessellateHalfEdge } from './EdgeTessellation';
import { atPole, gridPoles } from './TrimmedPatchProjection';
import { projectFromSeed } from '../math/SurfaceProjectionRefine';
import { hypot2 } from '../math/hypot';

/**
 * Points along an edge at which {@link uvChordsFor} reads its pre-image's bend.
 * @internal
 */
export const UV_BEND_PROBES = 17;
/** The most chords {@link uvChordsFor} or {@link uvBentPolyline} asks of one edge. */
const MAX_UV_CHORDS = 256;
/** A step at least this long in unit `(u, v)` crosses a closed surface's seam. */
const SEAM_STEP = 0.5;

/**
 * The chords, evenly in parameter, for a curve sampled evenly at `uv` (unit
 * `(u, v)`, `null` where a point has no `(u, v)` of its own) to sag by at
 * most `gridAreaDeviationRel` of its `(u, v)` length: a chord over `1/n` of
 * a curve whose second derivative is at most `b` sags by `b / (8n²)`, `b`
 * read off second differences. A step across a seam is not read.
 * @internal
 */
export function uvChordsFor(uv: readonly (UvPoint | null)[]): number {
    const h = 1 / (uv.length - 1);
    const near = (a: UvPoint, b: UvPoint): boolean => Math.abs(a[0] - b[0]) < SEAM_STEP && Math.abs(a[1] - b[1]) < SEAM_STEP;
    let bend = 0, length = 0;
    for (let i = 1; i < uv.length; i++) {
        const a = uv[i - 1], b = uv[i];
        if (a && b && near(a, b)) length += hypot2(b[0] - a[0], b[1] - a[1]);
        const c = uv[i + 1];
        if (!a || !b || !c || !near(a, b) || !near(b, c)) continue;
        bend = Math.max(bend, hypot2(a[0] - 2 * b[0] + c[0], a[1] - 2 * b[1] + c[1]) / (h * h));
    }
    if (!(length > 0) || !(bend > 0)) return 1;
    const n = Math.ceil(Math.sqrt(bend / (8 * TOLERANCES.gridAreaDeviationRel * length)));
    return Math.min(MAX_UV_CHORDS, Math.max(1, n));
}

/**
 * Whether the chords between the even points of `pts` (`2n + 1` points
 * evenly in an edge's parameter) hold on `g` within `deviation`: the fill
 * joins an edge's samples by straight chords in `(u, v)`, and every point
 * it reads off such a chord (a cell line's crossing, a cell corner the
 * chord keeps or cuts away) lies on the surface's image of that chord, not
 * on the edge. A chord holds when its `(u, v)` midpoint, read on the
 * surface, lies within `deviation` of the edge ACROSS the chord: of the
 * gap to the odd point between its ends, the foot of that point on the
 * surface is used, so an edge that lies off the surface by its tolerance
 * (an imported tolerant edge) is not read as bent, and the part along the
 * chord is left out, so an edge whose parameter runs unevenly against the
 * surface's (a `patch-intersection` rim along an iso-line) is not either.
 * A point at a pole has no `u` of its own and is not read; a chord across
 * a closed surface's seam runs the short way round. Each point is
 * projected from the last one's foot.
 */
function chordsHold(g: GridSurfaceValue, pts: readonly Vector3[], deviation: number): boolean {
    const s = gridSurfaceEval(g);
    const poles = gridPoles(g);
    const period = s.u1 - s.u0;
    let prev: { u: number; v: number } | undefined;
    const foot = (p: Vector3): { u: number; v: number } => {
        const q = prev ? projectFromSeed(s, p, prev) : projectToGrid(g, p);
        prev = { u: q.u, v: q.v };
        return prev;
    };
    let a = atPole(poles, pts[0]) ? null : foot(pts[0]);
    const along = new Vector3(), gap = new Vector3();
    for (let i = 0; i + 2 < pts.length; i += 2) {
        const mid = atPole(poles, pts[i + 1]) ? null : foot(pts[i + 1]);
        const b = atPole(poles, pts[i + 2]) ? null : foot(pts[i + 2]);
        if (a && b && mid) {
            let bu = b.u;
            if (s.closedU && Math.abs(bu - a.u) > SEAM_STEP * period) bu += bu > a.u ? -period : period;
            let mu = (a.u + bu) / 2;
            if (mu < s.u0) mu += period; else if (mu > s.u1) mu -= period;
            gap.subVectors(s.point(mid.u, mid.v), s.point(mu, (a.v + b.v) / 2));
            along.subVectors(pts[i + 2], pts[i]);
            const l = along.length();
            if (l > 0) gap.addScaledVector(along, -gap.dot(along) / (l * l));
            if (gap.length() > deviation) return false;
        }
        a = b;
    }
    return true;
}

/**
 * `he` cut for a fill within `deviation` on each of `grids` (the surfaces
 * of the faces it bounds that are filled on a grid; `null` for the
 * others): its own tessellation when its chords hold on every one of them
 * ({@link chordsHold}), else evenly in its parameter at the least doubling
 * of its chord count that holds on all, at most {@link MAX_UV_CHORDS}. An
 * edge nearly straight in space may bow in `(u, v)` (ABC 00068511: a trim
 * edge across a fillet band), and one chord at its 3D sag then cuts the
 * sliver it bounds short (8 % of the face's area), and at a fine deviation
 * folds the cells along it. The edge is sampled once per count for all of
 * `grids`; the samples a soup publishes on an edge serve both its faces.
 * @internal
 */
export function uvBentPolyline(mesh: HalfEdgeMesh | undefined, grids: readonly (GridSurfaceValue | null)[], he: HalfEdge, deviation: number): Vector3[] {
    const pts = tessellateHalfEdge(he, deviation, mesh);
    const pending = new Set(grids.filter((g): g is GridSurfaceValue => !!g));
    let n = Math.max(1, pts.length - 1);
    let fine: Vector3[] | null = null;
    while (pending.size > 0 && n < MAX_UV_CHORDS) {
        fine = sampleHalfEdgeUniform(he, 2 * n + 1, mesh);
        for (const g of pending) if (chordsHold(g, fine, deviation)) pending.delete(g);
        if (pending.size > 0) n = Math.min(MAX_UV_CHORDS, 2 * n);
    }
    if (n <= pts.length - 1) return pts;
    // The even points of the last count tried are the samples at `n` chords.
    return fine && fine.length === 2 * n + 1 ? fine.filter((_, i) => i % 2 === 0) : sampleHalfEdgeUniform(he, n + 1, mesh);
}
