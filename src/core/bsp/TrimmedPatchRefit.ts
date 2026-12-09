/**
 * ADR-108 K4 — re-fit the facets of a grid-kind source (a rational bicubic
 * patch, a NURBS surface, a tangent developable over a rational or NURBS
 * directrix) onto the surface the gateway carried by value on its tag, as
 * one `trimmed-patch` face. The grid-kind half of `TrimmedRailRefit.ts`,
 * the same steps:
 *
 *  1. **Snap** each boundary vertex onto the surface, within the planes of
 *     the flat faces it also belongs to and onto every other carried curved
 *     surface at it (`solvePointOnProjectors`: one surface and a plane is a
 *     curve, the point lands near where it was; two planes, a point).
 *  2. **Dissolve** the region's facets into one face; its loops placed in
 *     the surface's unit domain, the front from the outer loop's winding
 *     (`reversed` when it runs clockwise).
 *  3. **Restore** the runs along a side of the domain as the surface's own
 *     boundary curve there: a piece of a rational cubic row of the patch
 *     (or of the NURBS Bézier piece it lies in).
 *  4. **Describe**: a region that is the whole domain, its loop the four
 *     sides, is the source kind again.
 *
 * Runs across the surface (where a cutter met it) stay the chain of chords
 * the Boolean made, every vertex on the surface and on the face across:
 * reported in `chords` (`patch-seam`). Lazy (the BSP chunk).
 * @internal
 */
import { Vector3 } from '../math/linear';
import { newEntityId } from '../half-edge/EntityId';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import type { EdgeCurve, PatchIntersectionSurface, RationalBezierCubic, RationalBezierGeneralEdgeCurve } from '../half-edge/EdgeCurve';
import type { NurbsSurfaceFaceSurface } from '../half-edge/FaceSurface';
import { fitPatchSeam } from './PatchSeamFit';
import { type PatchSide, sidePoint, sidesOn, solveOnSide } from './PatchSideSnap';
import { flatRailPair } from '../math/PlaneRailSection';
import { ringNext } from '../half-edge/VertexRing';
import {
    type GridSurfaceValue,
    cloneGridSurface,
    gridNormal,
    gridPoint,
    gridScale,
    gridSurfaceEval,
    projectToGrid,
} from '../math/GridSurface';
import { gridLoopUV } from '../half-edge/TrimmedPatch';
import { decomposeNurbsSurfaceToBezierPatches, decomposeNurbsSurfaceToRationalBezierPatches } from '../math/NurbsSurfaceMath';
import { solvePointOnProjectors, type SurfaceProjector } from '../math/RailPairSurface';
import { splitBezierKindAt } from '../half-edge/CurvedEdgeOps';
import type { UvPoint } from '../math/RuledStripTrim';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON, TINY } from '../math/tolerances/basis';
import { CUT_VERTEX_SNAP_REL } from '../math/tolerances/other';
import { newFace } from '../half-edge/KernelJournal';
import { setLoopRoot, threadLoops } from '../half-edge/LinkSplice';

/** As `TrimmedRailRefit`: a cut vertex may sit a chord's sagitta off. */
const MAX_SNAP_REL = CUT_VERTEX_SNAP_REL;
const SNAP_ROUNDING = 64 * FLOAT64_EPSILON;
/** Unit-domain slack for "on a side of the domain". */
const SIDE_EPS = 1000 * TOLERANCES.railSurfaceParam;

/**
 * Is a flat face a sliver: every vertex within `band` of the line through
 * its two farthest-apart vertices (no width to give it a plane)?
 * @internal
 */
export function isSliver(mesh: HalfEdgeMesh, face: Face, band: number): boolean {
    const pts = mesh.getFaceVertices(face, 'outer').map((x) => x.position);
    if (pts.length < 3) return true;
    let a = pts[0], b = pts[1], best = -1;
    for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
            const d = pts[i].distanceToSquared(pts[j]);
            if (d > best) { best = d; a = pts[i]; b = pts[j]; }
        }
    }
    const dir = new Vector3().subVectors(b, a);
    const len = dir.length();
    if (!(len > 0)) return true;
    dir.divideScalar(len);
    return pts.every((q) => {
        const r = new Vector3().subVectors(q, a);
        return r.addScaledVector(dir, -r.dot(dir)).length() <= band;
    });
}

/** A face this many plane bands wide, or less, is a sliver. */
const SLIVER_BANDS = 10;

/** How far off its plane a flat face's vertex may be, beside a grid surface of `scale`. */
function gridPlaneBand(scale: number): number {
    return Math.max(10 * TOLERANCES.refitNeighborPlaneRel * scale, 8 * TOLERANCES.booleanTessellationChord);
}

/** What a patch region re-fit made.
 * @internal */
export interface PatchNewFace {
    face: Face;
    patch: GridSurfaceValue;
    reversed: boolean;
    source: string;
    loops: Array<{ hes: HalfEdge[]; uv: UvPoint[] }>;
    /** The plane each flat face beside it was read as (its cut vertices are in it). */
    planes: Map<Face, { normal: Vector3; point: Vector3 } | null>;
}

/** Thrown to leave a region as its facets.
 * @internal */
export class PatchBail extends Error {}
const bail = (reason: string): never => { throw new PatchBail(reason); };

/** A grid surface as a {@link SurfaceProjector}.
 * @internal */
export function gridProjector(g: GridSurfaceValue): SurfaceProjector {
    return (p, seed) => {
        const q = projectToGrid(g, p, seed);
        return { u: q.u, v: q.v, point: gridPoint(g, q.u, q.v), normal: gridNormal(g, q.u, q.v) };
    };
}

function walk(head: HalfEdge, cap: number): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = head;
    for (let i = 0; h; i++) {
        if (i > cap) bail('loop-does-not-close');
        out.push(h);
        h = h.next;
        if (h === head) return out;
    }
    return bail('open-loop');
}

function facesAround(into: HalfEdge, cap: number): Face[] {
    const out: Face[] = [];
    let h: HalfEdge | null = into.next;
    const start = h;
    for (let i = 0; h; i++) {
        if (i > cap) bail('vertex-fan-does-not-close');
        if (h.face) out.push(h.face);
        h = ringNext(h);
        if (h === start) return out;
    }
    return bail('open-vertex-fan');
}

function newellPlane(pts: readonly Vector3[]): { normal: Vector3; point: Vector3 } | null {
    const n = new Vector3(), c = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
        c.add(a);
    }
    const len = n.length();
    if (!(len > 0) || pts.length === 0) return null;
    return { normal: n.divideScalar(len), point: c.divideScalar(pts.length) };
}

/**
 * A flat face's own plane, read robustly: the Newell normal of its outer
 * loop, then the offset most of its vertices agree on (within `tol`), and
 * the normal again over just those. A sliver the coplanar merge folded in
 * near a corner can put a vertex or two of another plane in the face; it
 * would pull a plain Newell plane off the face, and the cut vertices the
 * re-fit puts in it off each other. `null` when no majority agrees.
 * @internal
 */
export function facePlane(mesh: HalfEdgeMesh, face: Face, tol: number): { normal: Vector3; point: Vector3 } | null {
    const pts = mesh.getFaceVertices(face, 'outer').map((x) => x.position);
    const first = newellPlane(pts);
    if (!first) return null;
    let n = first.normal;
    for (let pass = 0; pass < 2; pass++) {
        const d = pts.map((q) => n.dot(q));
        const sorted = d.slice().sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        const inliers = pts.filter((_, i) => Math.abs(d[i] - median) <= tol);
        if (inliers.length < Math.max(3, Math.ceil(pts.length / 2))) return null;
        const refined = newellPlane(inliers);
        if (!refined) return null;
        n = refined.normal.dot(n) < 0 ? refined.normal.negate() : refined.normal;
        if (pass === 1) {
            let off = 0;
            for (const q of inliers) off += n.dot(q);
            return { normal: n, point: n.clone().multiplyScalar(off / inliers.length) };
        }
    }
    return null;
}

function ringArea(r: readonly UvPoint[]): number {
    let a = 0;
    for (let i = 0; i < r.length; i++) {
        const p = r[i], q = r[(i + 1) % r.length];
        a += p[0] * q[1] - q[0] * p[1];
    }
    return a / 2;
}

/**
 * Steps 1 and 2 for one connected region of a grid source's facets.
 * Throws {@link PatchBail} BEFORE mutating anything.
 * @internal
 */
export function refitPatchRegion(
    mesh: HalfEdgeMesh,
    region: ReadonlySet<Face>,
    patch: GridSurfaceValue,
    source: string,
    curvedFacet: ReadonlySet<string>,
    cap: number,
    report: { maxSnap: number },
    otherSurface: (f: Face) => { id: number; projector: SurfaceProjector; onSurface: (p: Vector3) => boolean } | null,
): PatchNewFace {
    const scale = gridScale(patch);
    const onTol = 0.1 * TOLERANCES.railSurfaceIncidenceRel * scale;
    // A flat face a Boolean returns is flat only to its weld band: the
    // vertices it welded, or zipped into a T-junction, move by up to a few
    // bands (ten times the rail re-fit's band, or eight absolute bands at a
    // small model). Every cut vertex is then put exactly in the face's plane.
    const planeTol = gridPlaneBand(scale);
    const reach = MAX_SNAP_REL * scale;
    const self = gridProjector(patch);
    const inRegion = (f: Face | null | undefined): boolean => !!f && region.has(f);
    const sharedSides = new Map<number, PatchSide[]>();
    const solveOnSharedSide = (
        p: Vector3,
        list: Array<[number, { onSurface: (q: Vector3) => boolean }]>,
        planes: ReadonlyArray<{ normal: Vector3; point: Vector3 }>,
        maxMove: number,
        band: number,
    ): Vector3 | null => {
        let sides: PatchSide[] | null = null;
        for (const [id, o] of list) {
            if (!sharedSides.has(id)) sharedSides.set(id, sidesOn(patch, o.onSurface));
            const mine = sharedSides.get(id)!;
            sides = sides === null ? mine : sides.concat(mine.filter((x) => !sides!.includes(x)));
            if (mine.length === 0) return null;
        }
        let best: Vector3 | null = null;
        for (const side of sides ?? []) {
            const q = solveOnSide(patch, side, p, planes, maxMove, band);
            if (!q || !list.every(([, o]) => o.onSurface(q))) continue;
            if (!best || q.distanceTo(p) < best.distanceTo(p)) best = q;
        }
        return best;
    };

    const all: HalfEdge[] = [];
    for (const f of region) {
        if (!f.outerLoop) bail('facet-without-loop');
        all.push(...walk(f.outerLoop!, cap));
        for (const inner of f.innerLoops) all.push(...walk(inner, cap));
    }
    const boundary = new Set<HalfEdge>();
    for (const h of all) {
        if (!h.twin) bail('open-edge');
        if (!inRegion(h.twin!.face)) boundary.add(h);
    }
    if (boundary.size === 0) bail('no-boundary');

    // ── 1. Snap (planned) ───────────────────────────────────────────
    const planes0 = new Map<Face, { normal: Vector3; point: Vector3 } | null>();
    const planeOf = (f: Face) => {
        if (!planes0.has(f)) planes0.set(f, facePlane(mesh, f, planeTol));
        return planes0.get(f)!;
    };
    const snapped = new Map<Vertex, Vector3>();
    /** Cut vertices put on the surface's section by ONE flat face's plane. */
    const onPlaneCut = new Map<Vertex, { normal: Vector3; point: Vector3 }>();
    const seen = new Set<Vertex>();
    for (const h of boundary) {
        const v = h.vertex;
        if (seen.has(v)) continue;
        seen.add(v);
        const around = facesAround(h, cap);
        const others = new Map<number, { projector: SurfaceProjector; onSurface: (p: Vector3) => boolean }>();
        let unknownCurved = false;
        for (const f of around) {
            if (region.has(f)) continue;
            const o = otherSurface(f);
            if (o) others.set(o.id, o);
            else if (curvedFacet.has(f.id)) unknownCurved = true;
        }
        const proj = projectToGrid(patch, v.position);
        // Settled: on this surface, on every other curved one at it, and in
        // the plane of every flat face at it (a vertex an earlier re-fit
        // put on a slightly different plane is put on this face's).
        const flatAround = around.filter((f) => !region.has(f) && !curvedFacet.has(f.id) && !otherSurface(f)
            && !isSliver(mesh, f, SLIVER_BANDS * planeTol));
        const inPlanes = flatAround.every((f) => {
            const pl = planeOf(f);
            return !!pl && Math.abs(pl.normal.dot(new Vector3().subVectors(v.position, pl.point))) <= onTol;
        });
        if (proj.dist <= onTol && inPlanes && [...others.values()].every((o) => o.onSurface(v.position))) continue;
        if (proj.dist > reach) bail('vertex-far-from-surface');
        if (unknownCurved) bail('curved-neighbor-at-cut');
        const planes: Array<{ normal: Vector3; point: Vector3 }> = [];
        for (const f of around) {
            if (region.has(f) || curvedFacet.has(f.id) || otherSurface(f)) continue;
            // A sliver the Boolean left along a cut (a face a few weld
            // bands wide) has no plane of its own to hold a vertex to.
            if (isSliver(mesh, f, SLIVER_BANDS * planeTol)) continue;
            const plane = planeOf(f);
            if (!plane) bail('neighbor-not-planar');
            if (Math.abs(plane!.normal.dot(new Vector3().subVectors(v.position, plane!.point))) > planeTol) bail('neighbor-not-planar');
            if (!planes.some((p) => Math.abs(p.normal.dot(plane!.normal)) > 1 - TOLERANCES.normalParallelism)) {
                planes.push(plane!);
            }
        }
        if (planes.length === 0 && others.size === 0) {
            const at = gridPoint(patch, proj.u, proj.v);
            if (at.distanceTo(v.position) > 0) snapped.set(v, at);
            continue;
        }
        // On the seam this patch shares with a neighboring patch of the
        // same smooth wall: the two meet tangentially there, so the vertex
        // is solved on the seam (a side of the domain), not as a crossing.
        if (others.size > 0) {
            const seam = solveOnSharedSide(v.position, [...others.entries()], planes, reach, planeTol);
            if (seam) {
                if (seam.distanceTo(v.position) > 0) snapped.set(v, seam);
                continue;
            }
        }
        const sol = solvePointOnProjectors(
            v.position, [self, ...[...others.values()].map((o) => o.projector)], planes,
            TOLERANCES.refitSnapResidualRel * scale + SNAP_ROUNDING * v.position.length(),
            reach, TOLERANCES.ruledIntersectionNearTangentSin,
        );
        if (sol.kind === 'tangent') bail('curved-neighbor-near-tangent');
        if (sol.kind === 'none') bail(others.size + planes.length > 2 ? 'over-constrained-cut-vertex' : 'cut-vertex-not-on-shared-curve');
        const at = (sol as { point: Vector3 }).point;
        if (at.distanceTo(v.position) > 0) snapped.set(v, at);
        if (planes.length === 1 && others.size === 0) onPlaneCut.set(v, planes[0]);
    }

    // ── 2. Loops, placed and oriented ──────────────────────────────
    const loops: HalfEdge[][] = [];
    const done = new Set<HalfEdge>();
    for (const start of boundary) {
        if (done.has(start)) continue;
        const loop: HalfEdge[] = [];
        let h = start;
        for (let i = 0; ; i++) {
            if (i > cap) bail('boundary-does-not-close');
            done.add(h);
            loop.push(h);
            let c = h.next!;
            for (let k = 0; !boundary.has(c); k++) {
                const nx = ringNext(c);
                if (k > cap || !nx) bail('boundary-fan-does-not-close');
                c = nx!;
            }
            h = c;
            if (h === start) break;
        }
        loops.push(loop);
    }
    const positionOf = (x: Vertex): Vector3 => snapped.get(x) ?? x.position;
    // A vertex that steps back along a plane's cut (two the Boolean left a
    // hair apart, or at one place, can come out of their solves in the
    // wrong order): onto the cut between its neighbors, next to the one it
    // stepped past (half-way when that is within reach).
    for (const loop of loops) {
        const n = loop.length;
        if (n < 3) continue;
        const at = (i: number): Vertex => loop[((i % n) + n) % n].vertex;
        for (let i = 0; i < n; i++) {
            const v = at(i);
            const plane = onPlaneCut.get(v);
            if (!plane) continue;
            const pa = positionOf(at(i - 1)), pv = positionOf(v), pb = positionOf(at(i + 1));
            if (!(new Vector3().subVectors(pv, pa).dot(new Vector3().subVectors(pb, pv)) < 0)) continue;
            const off = (q: Vector3) => Math.abs(plane.normal.dot(new Vector3().subVectors(q, plane.point)));
            if (off(pa) > planeTol || off(pb) > planeTol) continue;
            const near = pa.distanceTo(pv) <= pb.distanceTo(pv) ? pa : pb;
            const far = near === pa ? pb : pa;
            const mid = near.clone().lerp(far, Math.min(0.5, reach / (2 * Math.max(near.distanceTo(far), TINY))));
            const sol = solvePointOnProjectors(
                mid, [self], [{ normal: plane.normal, point: plane.point }],
                TOLERANCES.refitSnapResidualRel * scale + SNAP_ROUNDING * mid.length(), reach, TOLERANCES.ruledIntersectionNearTangentSin,
            );
            if (sol.kind !== 'point' || sol.point.distanceTo(v.position) > reach) continue;
            snapped.set(v, sol.point);
        }
    }
    const rings = loops.map((loop) => gridLoopUV(patch, loop.map((x) => positionOf(x.vertex))));
    let outer = 0;
    for (let i = 1; i < rings.length; i++) if (Math.abs(ringArea(rings[i])) > Math.abs(ringArea(rings[outer]))) outer = i;
    const outerArea = ringArea(rings[outer]);
    if (!(Math.abs(outerArea) > 0)) bail('degenerate-outer-loop');
    const reversed = outerArea < 0;
    for (let i = 0; i < rings.length; i++) {
        if (loops[i].length < 2) bail('degenerate-loop');
        if (i !== outer && !(Math.sign(ringArea(rings[i])) === -Math.sign(outerArea))) bail('inner-loop-wound-like-outer');
    }

    // ── Mutate ─────────────────────────────────────────────────────
    for (const [v, p] of snapped) {
        report.maxSnap = Math.max(report.maxSnap, p.distanceTo(v.position));
        v.position.copy(p);
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    }
    for (const h of all) {
        if (boundary.has(h)) continue;
        mesh.halfEdges.delete(h.id);
        mesh.spatialIndex.remove(h.id);
    }
    for (const f of region) {
        mesh.faces.delete(f.id);
        mesh.spatialIndex.remove(f.id);
    }
    const face: Face = newFace({
        id: newEntityId(),
        outerLoop: loops[outer][0],
        innerLoops: loops.filter((_, i) => i !== outer).map((l) => l[0]),
        surface: { kind: 'trimmed-patch', patch: cloneGridSurface(patch), reversed },
    });
    mesh.faces.set(face.id, face);
    threadLoops(loops, face);
    const ordered = [outer, ...loops.map((_, i) => i).filter((i) => i !== outer)];
    return {
        face, patch, reversed, source,
        loops: ordered.map((i) => ({ hes: loops[i], uv: rings[i] })),
        planes: planes0,
    };
}

// ─── 3. Sides of the domain ──────────────────────────────────────────

/** NURBS knot breaks, in the unit domain. */
function unitBreaks(knots: readonly number[], count: number, degree = 3): number[] {
    const out: number[] = [];
    for (let i = degree; i <= count; i++) if (out.length === 0 || knots[i] > out[out.length - 1]) out.push(knots[i]);
    const a = out[0], b = out[out.length - 1];
    return out.map((k) => (k - a) / (b - a));
}

/**
 * The surface's own boundary curve along a side of its unit domain,
 * between unit parameters `a` and `b` along that side: a piece of a
 * rational row (or column) of the patch, or of the NURBS Bézier piece the
 * stretch lies in, at the surface's degree along the side (a rational
 * cubic, or a `rational-bezier-general` of another degree; ADR-127).
 * `null` when it is not one curve of the kinds an edge carries (a NURBS
 * stretch across a knot, a tangent developable).
 */
function sideCurve(g: GridSurfaceValue, side: 'u0' | 'u1' | 'v0' | 'v1', a: number, b: number): EdgeCurve | null {
    let controls: Vector3[], weights: number[];
    let lo = 0, hi = 1;
    if (g.kind === 'rational-bezier-bicubic-patch') {
        const idx = (k: number) => side === 'v0' ? k * 4 : side === 'v1' ? k * 4 + 3 : side === 'u0' ? k : 12 + k;
        controls = [0, 1, 2, 3].map((k) => g.controls[idx(k)].clone());
        weights = [0, 1, 2, 3].map((k) => g.weights[idx(k)]);
    } else if (g.kind === 'nurbs-surface-bicubic' || g.kind === 'nurbs-surface') {
        const s = g.surface;
        const p = s.degreeU, q = s.degreeV;
        const along = side === 'v0' || side === 'v1' ? unitBreaks(s.knotsU, s.countU, p) : unitBreaks(s.knotsV, s.countV, q);
        const x = Math.min(a, b), y = Math.max(a, b);
        let span = -1;
        for (let i = 0; i + 1 < along.length; i++) {
            if (x >= along[i] - SIDE_EPS && y <= along[i + 1] + SIDE_EPS) { span = i; break; }
        }
        if (span < 0) return null;
        lo = along[span]; hi = along[span + 1];
        const pieces = g.kind === 'nurbs-surface'
            ? g.cachedPatches ?? decomposeNurbsSurfaceToBezierPatches(g.surface)
            : g.cachedPatches ?? decomposeNurbsSurfaceToRationalBezierPatches(g.surface);
        const nu = pieces.length, nv = pieces[0].length;
        const piece = side === 'v0' ? pieces[span][0] : side === 'v1' ? pieces[span][nv - 1]
            : side === 'u0' ? pieces[0][span] : pieces[nu - 1][span];
        // Row-major (p + 1) × (q + 1): a v-side runs along u, a u-side along v.
        const n = side === 'v0' || side === 'v1' ? p : q;
        const idx = (k: number) => side === 'v0' ? k * (q + 1) : side === 'v1' ? k * (q + 1) + q : side === 'u0' ? k : p * (q + 1) + k;
        controls = Array.from({ length: n + 1 }, (_, k) => piece.controls[idx(k)].clone());
        weights = Array.from({ length: n + 1 }, (_, k) => piece.weights[idx(k)]);
    } else {
        return null;
    }
    // Local parameters of the stretch within the curve.
    const ta = (a - lo) / (hi - lo), tb = (b - lo) / (hi - lo);
    const t0 = Math.max(0, Math.min(ta, tb)), t1 = Math.min(1, Math.max(ta, tb));
    let curve: RationalBezierCubic | RationalBezierGeneralEdgeCurve = controls.length === 4
        ? {
            type: 'rational-bezier-cubic',
            controls: controls as unknown as RationalBezierCubic['controls'],
            weights: weights as unknown as RationalBezierCubic['weights'],
        }
        : { type: 'rational-bezier-general', controls, weights };
    if (t1 < 1 - SIDE_EPS) curve = splitBezierKindAt(curve, t1)[0] as typeof curve;
    if (t0 > SIDE_EPS) curve = splitBezierKindAt(curve, t0 / (t1 < 1 - SIDE_EPS ? t1 : 1))[1] as typeof curve;
    return curve;
}

/**
 * Which side of the unit domain every point of a stretch lies on. An end
 * of the stretch at a corner where a side collapses to a point (a sphere
 * patch's pole) projects anywhere along the collapsed side, so it counts as
 * on a side when its point is that side's end (`endAt(side, i)`: which end,
 * 0 or 1, the stretch's point `i` is, or `null`).
 */
function sideOf(
    uvs: readonly UvPoint[],
    endAt?: (side: PatchSide, i: number) => 0 | 1 | null,
): { side: PatchSide; a: number; b: number } | null {
    const candidates: Array<[PatchSide, 0 | 1, number]> = [['v0', 1, 0], ['v1', 1, 1], ['u0', 0, 0], ['u1', 0, 1]];
    for (const [side, k, val] of candidates) {
        const along = k === 1 ? 0 : 1;
        const on = (p: UvPoint) => Math.abs(p[k] - val) <= SIDE_EPS;
        if (!uvs.slice(1, -1).every(on)) continue;
        const end = (i: number): number | null => on(uvs[i]) ? uvs[i][along] : endAt?.(side, i) ?? null;
        const a = end(0), b = end(uvs.length - 1);
        if (a === null || b === null || a === b) continue;
        return { side, a, b };
    }
    return null;
}

/**
 * A NURBS side is a different rational cubic on each knot span, so a
 * stretch along a side that runs over a knot needs a vertex there. The
 * Boolean keeps the vertex the face had at the knot only where something
 * else holds it (the coplanar pass drops a vertex whose two chords are
 * nearly in line). Put one back: the chord across the knot is split at
 * the side's point there (on the side curve, so in the plane of the flat
 * wall beside it).
 */
function insertKnotVertices(mesh: HalfEdgeMesh, nf: PatchNewFace, cap: number): void {
    if (nf.patch.kind !== 'nurbs-surface-bicubic' && nf.patch.kind !== 'nurbs-surface') return;
    const s = nf.patch.surface;
    const ku = unitBreaks(s.knotsU, s.countU, s.degreeU).filter((k) => k > 0 && k < 1);
    const kv = unitBreaks(s.knotsV, s.countV, s.degreeV).filter((k) => k > 0 && k < 1);
    if (ku.length === 0 && kv.length === 0) return;
    const ev = gridSurfaceEval(nf.patch);
    const at = (x: number, y: number) => ev.point(ev.u0 + x * (ev.u1 - ev.u0), ev.v0 + y * (ev.v1 - ev.v0));
    nf.loops.forEach((lp, li) => {
        const reread = () => {
            const head = li === 0 ? nf.face.outerLoop! : nf.face.innerLoops[li - 1];
            const hes: HalfEdge[] = [];
            let h: HalfEdge = head;
            for (let k = 0; k <= cap; k++) {
                hes.push(h);
                h = h.next!;
                if (h === head) break;
            }
            lp.hes = hes;
            lp.uv = gridLoopUV(nf.patch, hes.map((x) => x.vertex.position));
        };
        // One cut at a time (a split rewires the loop), at most one per knot per side.
        for (let guard = 0; guard <= 4 * (ku.length + kv.length); guard++) {
            const n = lp.hes.length;
            let cut: { he: HalfEdge; x: number; y: number } | null = null;
            for (let i = 0; i < n && !cut; i++) {
                const he = lp.hes[i];
                if (he.curve.type !== 'line') continue;
                const a = lp.uv[(i - 1 + n) % n], b = lp.uv[i];
                const on = (k: 0 | 1, val: number) => Math.abs(a[k] - val) <= SIDE_EPS && Math.abs(b[k] - val) <= SIDE_EPS;
                const inside = (k: number, p: number, q: number) => k > Math.min(p, q) + SIDE_EPS && k < Math.max(p, q) - SIDE_EPS;
                if (on(1, 0) || on(1, 1)) {
                    const k = ku.find((x) => inside(x, a[0], b[0]));
                    if (k !== undefined) cut = { he, x: k, y: Math.round(a[1]) };
                } else if (on(0, 0) || on(0, 1)) {
                    const k = kv.find((x) => inside(x, a[1], b[1]));
                    if (k !== undefined) cut = { he, x: Math.round(a[0]), y: k };
                }
            }
            if (!cut) break;
            mesh.splitEdge(cut.he, at(cut.x, cut.y));
            reread();
        }
    });
}

/**
 * A neighboring patch face restored first replaces the run the two share
 * on both sides: this face's half-edges there are gone, one new half-edge
 * in their place. Read the loops again from the face; a new half-edge
 * keeps the `(u, v)` of its destination (the vertices do not change).
 */
function rereadLoops(nf: PatchNewFace, cap: number): void {
    nf.loops.forEach((lp, li) => {
        const head = li === 0 ? nf.face.outerLoop : nf.face.innerLoops[li - 1];
        if (!head) return;
        const uvAt = new Map<Vertex, UvPoint>();
        lp.hes.forEach((x, i) => uvAt.set(x.vertex, lp.uv[i]));
        const hes: HalfEdge[] = [];
        let h: HalfEdge = head;
        for (let k = 0; k <= cap; k++) {
            hes.push(h);
            h = h.next!;
            if (h === head) break;
        }
        if (hes.length === lp.hes.length && hes.every((x, i) => x === lp.hes[i])) return;
        const uv = hes.map((x) => uvAt.get(x.vertex));
        if (uv.some((x) => x === undefined)) return;
        lp.hes = hes;
        lp.uv = uv as UvPoint[];
    });
}

/**
 * Step 3: every run of a re-fitted patch face's loop along a side of its
 * domain becomes the side's own curve (split at a NURBS knot where a
 * vertex lies on it). A run across the surface keeps its chords and is
 * reported.
 * @internal
 */
export function restorePatchCurves(
    mesh: HalfEdgeMesh,
    nf: PatchNewFace,
    cap: number,
    replaceRun: (hes: HalfEdge[], s: number, count: number, curve: EdgeCurve) => HalfEdge,
    report: { chords?: Array<{ source: string; reason: string }> },
    surfaceAcross: (face: Face) => PatchIntersectionSurface | 'flat' | null,
): void {
    if (nf.patch.kind === 'nurbs-surface-bicubic' || nf.patch.kind === 'nurbs-surface') insertKnotVertices(mesh, nf, cap);
    rereadLoops(nf, cap);
    for (const lp of nf.loops) {
        const n = lp.hes.length;
        // A vertex between two loop edges is plain when it has nothing
        // else attached: the twins are on one other face and the ring at
        // the vertex is just the two edges (ADR-109, read off the ring).
        const plain = (i: number): boolean => {
            const a = lp.hes[i], b = lp.hes[(i + 1) % n];
            return !!a.twin && !!b.twin && a.twin.face === b.twin.face && a.twin.face !== nf.face
                && ringNext(b) === a.twin && ringNext(a.twin) === b;
        };
        // Breakers: vertices something else is attached to, and (NURBS) a
        // vertex on a knot along the side it is on.
        const ns = nf.patch.kind === 'nurbs-surface-bicubic' || nf.patch.kind === 'nurbs-surface' ? nf.patch.surface : null;
        const knots = ns
            ? { u: unitBreaks(ns.knotsU, ns.countU, ns.degreeU), v: unitBreaks(ns.knotsV, ns.countV, ns.degreeV) }
            : null;
        const onKnot = (i: number): boolean => {
            if (!knots) return false;
            const p = lp.uv[i];
            const near = (x: number, ks: number[]) => ks.some((k) => k > 0 && k < 1 && Math.abs(x - k) <= SIDE_EPS);
            const onSide = (k: 0 | 1) => Math.abs(p[k]) <= SIDE_EPS || Math.abs(p[k] - 1) <= SIDE_EPS;
            return (onSide(1) && near(p[0], knots.u)) || (onSide(0) && near(p[1], knots.v));
        };
        const breaker = (i: number) => !plain(i) || onKnot(i);
        let first = -1;
        for (let i = 0; i < n; i++) if (breaker(i)) { first = i; break; }
        // A loop with nothing else attached (a hole one face cuts all the
        // way round) is two runs: an edge's curve runs between two vertices.
        const closedLoop = first < 0 && n >= 2;
        if (first < 0 && !closedLoop) continue;
        const starts: number[] = [];
        if (closedLoop) starts.push(0, Math.floor(n / 2));
        else for (let i = 0; i < n; i++) if (breaker(i)) starts.push((i + 1) % n);
        const replaced: Array<{ at: number; count: number; he: HalfEdge }> = [];
        let chords = false;
        for (const s of starts) {
            let count = 1;
            if (closedLoop) count = s === 0 ? Math.floor(n / 2) : n - Math.floor(n / 2);
            else while (!breaker((s + count - 1) % n)) count++;
            const idx = (k: number) => (s + k) % n;
            if (Array.from({ length: count }, (_, k) => lp.hes[idx(k)]).some((h) => h.curve.type !== 'line')) continue;
            const uvs: UvPoint[] = [lp.uv[(s - 1 + n) % n]];
            for (let k = 0; k < count; k++) uvs.push(lp.uv[idx(k)]);
            const ptsOf = [lp.hes[(s - 1 + n) % n].vertex.position, ...Array.from({ length: count }, (_, k) => lp.hes[idx(k)].vertex.position)];
            const cornerTol = TOLERANCES.railSurfaceIncidenceRel * gridScale(nf.patch);
            let byCorner = false;
            let side = sideOf(uvs, (sd, i) => {
                for (const e of [0, 1] as const) {
                    if (ptsOf[i].distanceTo(sidePoint(nf.patch, sd, e)) <= cornerTol) { byCorner = true; return e; }
                }
                return null;
            });
            // A run read onto a side by a collapsed corner must follow that
            // side: a chord across the patch between the side's two ends is not it.
            if (side && byCorner && ptsOf.length === 2) {
                const mid = sidePoint(nf.patch, side.side, (side.a + side.b) / 2);
                if (mid.distanceTo(new Vector3().addVectors(ptsOf[0], ptsOf[1]).multiplyScalar(0.5)) > MAX_SNAP_REL * gridScale(nf.patch)) side = null;
            }
            let curve: EdgeCurve | null | undefined = side ? sideCurve(nf.patch, side.side, side.a, side.b) : null;
            if (!curve && !side) {
                // ADR-108 K4 (D6) — a run across the surface is the curve it
                // shares with the face across: a plane's cut, or another
                // re-fitted curved face's surface.
                const across = lp.hes[idx(0)].twin?.face ?? null;
                const pts = [lp.hes[idx(0)].prev!.vertex.position, ...Array.from({ length: count }, (_, k) => lp.hes[idx(k)].vertex.position)];
                const theirs = across ? surfaceAcross(across) : null;
                if (theirs === 'flat' && across) {
                    const plane = nf.planes.get(across) ?? facePlane(mesh, across, gridPlaneBand(gridScale(nf.patch)));
                    if (plane) curve = fitPatchSeam({ grid: nf.patch }, { rails: flatRailPair(plane.normal, [plane.point, ...pts], null) }, pts);
                } else if (theirs && theirs !== 'flat') {
                    curve = fitPatchSeam({ grid: nf.patch }, theirs, pts);
                }
                if (!curve) {
                    chords = true;
                    continue;
                }
            }
            if (!curve) continue; // A single straight chord along a straight side is right as it is.
            const he = replaceRun(lp.hes.slice(0), s, count, curve);
            replaced.push({ at: s, count, he });
        }
        if (chords) (report.chords ??= []).push({ source: nf.source, reason: 'patch-seam' });
        if (replaced.length === 0) continue;
        const head = replaced[0].he;
        const hes: HalfEdge[] = [];
        let h: HalfEdge = head;
        for (let i = 0; i <= cap; i++) {
            hes.push(h);
            h = h.next!;
            if (h === head) break;
        }
        const uvOf = new Map<HalfEdge, UvPoint>();
        lp.hes.forEach((x, i) => uvOf.set(x, lp.uv[i]));
        for (const r of replaced) uvOf.set(r.he, lp.uv[(r.at + r.count - 1) % n]);
        lp.hes = hes;
        lp.uv = hes.map((x) => uvOf.get(x)!);
        const li = nf.loops.indexOf(lp);
        setLoopRoot(nf.face, li, head);
    }
}

/**
 * Step 4: a region that is the whole domain — no holes, its loop the four
 * sides, every edge the side's own curve — is the source kind again.
 * @internal
 */
export function describePatch(nf: PatchNewFace): void {
    if (nf.loops.length !== 1 || nf.reversed === undefined) return;
    const lp = nf.loops[0];
    if (!lp.hes.every((h) => h.curve.type === 'rational-bezier-cubic')) return;
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
    // A corner where a side collapses (a sphere patch's pole) is one
    // vertex whose `(u, v)` reads anywhere along that side: found by its point.
    const ev = gridSurfaceEval(nf.patch);
    const cornerTol = TOLERANCES.railSurfaceIncidenceRel * gridScale(nf.patch);
    const hit = corners.filter(([u, v]) => lp.uv.some((p) => Math.abs(p[0] - u) <= SIDE_EPS && Math.abs(p[1] - v) <= SIDE_EPS)
        || lp.hes.some((h) => h.vertex.position.distanceTo(ev.point(ev.u0 + u * (ev.u1 - ev.u0), ev.v0 + v * (ev.v1 - ev.v0))) <= cornerTol));
    if (hit.length !== 4) return;
    const atCollapsed = (h: HalfEdge) => corners.some(([u, v]) => h.vertex.position.distanceTo(
        ev.point(ev.u0 + u * (ev.u1 - ev.u0), ev.v0 + v * (ev.v1 - ev.v0))) <= cornerTol);
    if (!lp.uv.every((p, i) => Math.abs(p[0]) <= SIDE_EPS || Math.abs(p[0] - 1) <= SIDE_EPS
        || Math.abs(p[1]) <= SIDE_EPS || Math.abs(p[1] - 1) <= SIDE_EPS || atCollapsed(lp.hes[i]))) return;
    // A general-degree surface is no face kind (ADR-127): its whole domain stays a trimmed patch.
    if (nf.patch.kind === 'tangent-developable' || nf.patch.kind === 'nurbs-surface') return;
    nf.face.surface = cloneGridSurface(nf.patch) as Exclude<GridSurfaceValue, NurbsSurfaceFaceSurface>;
}
