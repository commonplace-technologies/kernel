/**
 * What a trimmed patch's area and moments read of each edge's `(u, v)`
 * pre-image on the face's surface: whether it is straight, and how many
 * even chords its bend asks for. Both are the same for every tiling of
 * the face, so the coarse and fine tilings of one measure share them.
 * @module
 */
import type { UvPoint } from '../math/RuledStripTrim';
import { type GridSurfaceValue, gridSurfaceEval, projectToGrid } from '../math/GridSurface';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { atPole, gridPoles } from './TrimmedPatchProjection';
import { GRID_UV_SNAP } from './IsoEdgeStraighten';
import { UV_BEND_PROBES, uvChordsFor } from './TrimmedPatchUvChords';
import type { SurfaceEval } from '../math/CurveSurfaceSolve';
import { isSurfaceBorne } from './CurveCarrier';
import { hypot2 } from '../math/hypot';

const SNAP = GRID_UV_SNAP;

/**
 * Surface `(u, v)` → the unit domain, clamped.
 * @internal
 */
export function unitOf(g: GridSurfaceValue, q: readonly [number, number]): UvPoint {
    return unitIn(gridSurfaceEval(g), q);
}

/**
 * {@link unitOf} on the surface's evaluator, looked up once by a caller
 * that reads many points (a lookup compares every number of the surface).
 * @internal
 */
export function unitIn(s: SurfaceEval, q: readonly [number, number]): UvPoint {
    return [
        Math.min(1, Math.max(0, (q[0] - s.u0) / (s.u1 - s.u0))),
        Math.min(1, Math.max(0, (q[1] - s.v0) / (s.v1 - s.v0))),
    ];
}

/**
 * Whether `he` is a curve a cut or a trim made, whose `(u, v)` pre-image
 * is curved in general.
 */
const isCutCurve = (he: HalfEdge): boolean => isSurfaceBorne(he.curve);

/** Points along an edge at which {@link straightInUV} reads its pre-image. */
const PRE_IMAGE_PROBES = 5;

/**
 * Whether `he`'s `(u, v)` pre-image on `g` is straight: a patch's own
 * sides and parameter lines are, and their chords in `(u, v)` lie on the
 * edge however coarse, so the area's second pass leaves them (refined, a
 * meridian into a pole only adds the pole's projection noise). Any other
 * edge (a cut curve, an imported trim edge) is refined: its chords cut
 * `(u, v)` slivers off the region that shrink with the sag. A point at a
 * pole has no `u` of its own and is not read.
 */
function straightInUV(mesh: HalfEdgeMesh, g: GridSurfaceValue, he: HalfEdge): boolean {
    if (isCutCurve(he)) return false;
    const poles = gridPoles(g);
    const uv: UvPoint[] = [];
    let prev: { u: number; v: number } | undefined;
    for (const p of sampleHalfEdgeUniform(he, PRE_IMAGE_PROBES, mesh)) {
        if (atPole(poles, p)) continue;
        const q = projectToGrid(g, p, prev);
        prev = { u: q.u, v: q.v };
        uv.push(unitOf(g, [q.u, q.v]));
    }
    if (uv.length < 3) return true;
    const a = uv[0], b = uv[uv.length - 1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = hypot2(dx, dy);
    if (!(len > SNAP)) return false;
    return uv.every((p) => Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len <= SNAP);
}

/**
 * The chords `he` takes, evenly in its parameter, for its `(u, v)`
 * pre-image on `g` to sag by at most `gridAreaDeviationRel` of its length
 * in `(u, v)` ({@link uvChordsFor}). A point at a pole has no `u` of its
 * own and is not read.
 */
function uvChordCount(mesh: HalfEdgeMesh, g: GridSurfaceValue, he: HalfEdge): number {
    const poles = gridPoles(g);
    const uv: (UvPoint | null)[] = [];
    let prev: { u: number; v: number } | undefined;
    for (const p of sampleHalfEdgeUniform(he, UV_BEND_PROBES, mesh)) {
        if (atPole(poles, p)) { uv.push(null); continue; }
        const q = projectToGrid(g, p, prev);
        prev = { u: q.u, v: q.v };
        uv.push(unitOf(g, [q.u, q.v]));
    }
    return uvChordsFor(uv);
}

/**
 * What a trimmed patch's tiled measure (`TrimmedPatch.ts`) reads of each edge's pre-image on the face's
 * surface (whether it is straight, its chord count), the same at every
 * fraction: one face's two tilings share them.
 * @internal
 */
export interface EdgeReads {
    readonly refines: Map<string, boolean>;
    readonly uvChords: Map<string, number>;
}

/** @internal */
export const newEdgeReads = (): EdgeReads => ({ refines: new Map(), uvChords: new Map() });

/**
 * Whether `he` is refined at `fraction` (its pre-image not straight) and
 * its pre-image's chord count, each read once into `reads`.
 * @internal
 */
export function edgeReader(
    mesh: HalfEdgeMesh, g: GridSurfaceValue | null, fraction: number, reads: EdgeReads,
): { refined: (he: HalfEdge) => boolean; chordsOf: (he: HalfEdge) => number } {
    const { refines, uvChords } = reads;
    const refined = (he: HalfEdge): boolean => {
        if (fraction === 1 || !g) return false;
        let r = refines.get(he.id);
        if (r === undefined) { r = !straightInUV(mesh, g, he); refines.set(he.id, r); }
        return r;
    };
    const chordsOf = (he: HalfEdge): number => {
        if (!g || !refined(he)) return 0;
        let n = uvChords.get(he.id);
        if (n === undefined) { n = uvChordCount(mesh, g, he); uvChords.set(he.id, n); }
        return n;
    };
    return { refined, chordsOf };
}
