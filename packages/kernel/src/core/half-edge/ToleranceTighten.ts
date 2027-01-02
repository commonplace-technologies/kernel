/**
 * ADR-126 D5, "tighten before growing": make a tolerant edge exact where
 * it already is. Off the first-paint path (imported by the importers and,
 * later, the operations D7 has tighten first; all lazy).
 *
 * The first case D5 meets: the edge's 3D curve already
 * lies on every face at it, within the linear resolution
 * ({@link RESOLUTION_REL} of the body's diagonal), and what was loose was
 * only a face's trim curve. On NIST's STEP parts that is about half the
 * tolerant edges an import measures (H0): the file's pcurve stands a
 * little off the edge, but the edge is on both surfaces. Such an edge is
 * exact to the kernel: its tolerance is removed, and each half keeps its
 * trim with the trim's own `tolerance`, which rule 27(e) reads as it did
 * before ADR-126.
 *
 * The second: the edge's ends lie on both faces but its run between them
 * does not (on NIST, a file's Bézier edge that bows off the patch it
 * bounds by up to its tolerance). Its curve is replaced by the faces'
 * exact intersection between the same two vertices, a `patch-intersection`
 * chart (ADR-108 K4) on the patch and the plane or the other patch, and
 * each half's trim is kept with its deviation from the new curve measured
 * again. An edge whose ends are off a face is left as it is (its vertices
 * would have to be solved again, a later case).
 * @internal
 */
import { Matrix3, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { newellNormal } from './ShortCurvedLoop';
import { trimDeviation, trimUVsOf } from './ParametricTrimEval';
import { CENTRAL_DIFFERENCE_STEP, RESOLUTION_REL, UNIT_ZERO } from '../math/tolerances/basis';
import { gridScale, gridSurfaceEval, cloneGridSurface, type GridSurfaceValue } from '../math/GridSurface';
import { projectToSurface, railPairSurface, type SurfaceEval } from '../math/CurveSurfaceSolve';
import { NORMALS_CROSS_TANGENT_MIN } from '../math/tolerances/halfEdge';
import { flatRailPair } from '../math/PlaneRailSection';
import { parametricCurveOf } from './CurvedEdgeOps';
import { patchIntersectionAlong } from './Imprint';
import { collectVertexRing } from './VertexRing';
import { vertexTolerance } from './ToleranceOps';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { isoEdge } from './IsoEdgeTighten';
import type { PatchIntersectionCurve, PatchIntersectionSurface } from './EdgeCurve';
import type { ParametricTrimCurve, TrimUV } from './ParametricTrim';

/** Points along an edge at which its distance from a face is measured, ends included. */
const TIGHTEN_SAMPLES = 32;

/**
 * A flat face's plane: Newell's normal of its outer outline (its curves
 * sampled) through the outline's centroid, as rule 35 reads it. `null`
 * when the outline has no area.
 * @internal
 */
export function flatFacePlane(mesh: HalfEdgeMesh, face: Face): { n: Vector3; c: Vector3; outline: Vector3[] } | null {
    const outline: Vector3[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        outline.push(...(h.curve.type === 'line' ? [h.vertex.position] : sampleHalfEdgeUniform(h, 8, mesh).slice(1)));
    }
    if (outline.length < 3) return null;
    const n = newellNormal(outline);
    const len = n.length();
    if (!(len > 0) || !Number.isFinite(len)) return null;
    n.divideScalar(len);
    const c = new Vector3();
    for (const p of outline) c.add(p);
    c.divideScalar(outline.length);
    return { n, c, outline };
}

type FacePlane = ReturnType<typeof flatFacePlane>;

/**
 * The flat faces' planes while {@link tightenEdges} runs: each face's is
 * read once, not once per tolerant edge on it (ABC: 15% of a corpus run
 * re-sampled the same outlines), and dropped when an edge of it is given
 * a new curve ({@link applyChart}).
 */
let keptPlanes: Map<Face, FacePlane> | null = null;

/** {@link flatFacePlane}, kept while {@link tightenEdges} runs. */
function keptFacePlane(mesh: HalfEdgeMesh, face: Face): FacePlane {
    if (!keptPlanes) return flatFacePlane(mesh, face);
    if (!keptPlanes.has(face)) keptPlanes.set(face, flatFacePlane(mesh, face));
    return keptPlanes.get(face)!;
}

/**
 * The largest distance of points `pts` (along `side`, from its origin)
 * from `side`'s face, or `Infinity` where this slice cannot measure it (a
 * face that is neither flat nor a `trimmed-patch`).
 */
function distanceFromFace(mesh: HalfEdgeMesh, side: HalfEdge, pts: readonly Vector3[]): number {
    const face = side.face;
    if (!face) return 0;
    const s = face.surface;
    if (s.kind === 'planar') {
        const plane = keptFacePlane(mesh, face);
        if (!plane) return Infinity;
        let worst = 0;
        for (const p of pts) worst = Math.max(worst, Math.abs(new Vector3().subVectors(p, plane.c).dot(plane.n)));
        return worst;
    }
    if (s.kind !== 'trimmed-patch') return Infinity;
    // From the trim's (u, v) where there is one: the nearest point of a
    // patch may be far round it from where the edge runs.
    const seeds = side.paramTrim ? trimUVsOf(s.patch, side.paramTrim, pts) : null;
    let worst = 0;
    const surf = gridSurfaceEval(s.patch); // once: a lookup compares every number of the surface
    pts.forEach((p, i) => {
        const q = projectToSurface(surf, p, seeds ? { u: seeds[i][0], v: seeds[i][1] } : undefined);
        worst = Math.max(worst, Number.isFinite(q.dist) ? q.dist : Infinity);
    });
    return worst;
}

/**
 * Tighten one tolerant edge (D5), first case: when its 3D curve lies on
 * every face at it within `RESOLUTION_REL · diagonal` (`diagonal`, the
 * body's), its tolerance is removed from both halves. Returns whether the
 * edge is exact afterwards (an edge with no tolerance is).
 * @internal
 */
function tightenEdge(mesh: HalfEdgeMesh, h: HalfEdge, diagonal: number, key?: object, iso?: NearOf): boolean {
    if (h.tol === undefined && h.twin?.tol === undefined) return true;
    const band = RESOLUTION_REL * diagonal;
    const pts = sampleHalfEdgeUniform(h, TIGHTEN_SAMPLES, mesh);
    const onFaces = distanceFromFace(mesh, h, pts) <= band
        && (!h.twin || distanceFromFace(mesh, h.twin, [...pts].reverse()) <= band);
    const along = !onFaces && iso ? isoFix(h, band, iso) : null;
    if (along) along();
    else if (!onFaces && !resolveCurveOnce(mesh, h, band, key)) return false;
    h.tol = undefined;
    if (h.twin) h.twin.tol = undefined;
    return true;
}

/**
 * The charts already solved, by the caller's key for the edge (an import
 * builds each shell twice, a trial and the kept one, from one spec), or
 * `null` where the edge could not be re-solved.
 */
const RESOLVED = new WeakMap<object, PatchIntersectionCurve | null>();

/** {@link resolveCurve}, once per `key`. */
function resolveCurveOnce(mesh: HalfEdgeMesh, h: HalfEdge, band: number, key?: object): boolean {
    if (!key) return resolveCurve(mesh, h, band) !== null;
    const known = RESOLVED.get(key);
    if (known === null) return false;
    const chart = known === undefined ? resolveCurve(mesh, h, band) : applyChart(mesh, h, known, band);
    RESOLVED.set(key, chart);
    return chart !== null;
}

/** Newton steps that place a point on both faces' surfaces. */
const RESOLVE_ITERATIONS = 30;

/** A face's surface as {@link nearestOn} reads it: the nearest point, and the normal at the point it last found. */
type Near = { grid: GridSurfaceValue | null; plane: { n: Vector3; c: Vector3 } | null; nearest: (p: Vector3) => Vector3; normal: (p: Vector3) => Vector3 };

/** The nearest point of a flat face's plane or a `trimmed-patch` face's patch; `null` for any other face. */
function nearestOn(mesh: HalfEdgeMesh, face: Face): Near | null {
    const s = face.surface;
    if (s.kind === 'planar') {
        const plane = keptFacePlane(mesh, face);
        if (!plane) return null;
        const nearest = (p: Vector3) => p.clone().addScaledVector(plane.n, -new Vector3().subVectors(p, plane.c).dot(plane.n));
        return { grid: null, plane, nearest, normal: () => plane.n.clone() };
    }
    if (s.kind !== 'trimmed-patch') return null;
    const g = s.patch;
    // The evaluator looked up once, not at every Newton step: a lookup
    // compares every number of the surface, and the surface does not
    // change while the edge is solved (ABC 00069286: 15% of the run).
    const surf = gridSurfaceEval(g);
    let seed: { u: number; v: number } | undefined;
    const nearest = (p: Vector3) => {
        const q = projectToSurface(surf, p, seed);
        seed = { u: q.u, v: q.v };
        return surf.point(q.u, q.v);
    };
    // At the point `nearest` last found (`gridNormal` on the same evaluator).
    const normal = () => {
        if (!seed) return new Vector3();
        const { su, sv } = surf.partials(seed.u, seed.v);
        const n = su.cross(sv);
        const len = n.length();
        return len > 0 ? n.divideScalar(len) : n;
    };
    return { grid: g, plane: null, nearest, normal };
}

/** {@link nearestOn}, read once per face for one tightening. */
type NearOf = (face: Face) => Near | null;

function nearCache(mesh: HalfEdgeMesh): NearOf {
    const known = new Map<Face, Near | null>();
    return (face) => {
        let n = known.get(face);
        if (n === undefined) { n = nearestOn(mesh, face); known.set(face, n); }
        return n;
    };
}

/**
 * The iso-line case ({@link isoEdge}): what gives the edge of `h` its
 * patch's own line as its curve, or `null`.
 */
function isoFix(h: HalfEdge, band: number, near: NearOf): (() => void) | null {
    const distance = (half: HalfEdge, p: Vector3) => {
        const n = half.face ? near(half.face) : null;
        return n ? n.nearest(p).distanceTo(p) : Infinity;
    };
    const it = isoEdge(h, band, distance);
    if (!it) return null;
    return () => {
        h.curve = it.curve;
        h.twin!.curve = it.curve;
        for (const [half, trim] of it.trims) half.paramTrim = trim;
    };
}

/** One face of the edge as a surface of a `patch-intersection` chart, and the nearest point of that surface (with its normal there). */
type Side = Near & { surface: PatchIntersectionSurface };

function sideOf(mesh: HalfEdgeMesh, half: HalfEdge, pts: readonly Vector3[]): Side | null {
    const near = half.face ? nearestOn(mesh, half.face) : null;
    if (!near) return null;
    if (near.plane) return { ...near, surface: { rails: flatRailPair(near.plane.n, pts.map(near.nearest), null) } };
    return { ...near, surface: { grid: cloneGridSurface(near.grid!) as Extract<PatchIntersectionSurface, { grid: unknown }>['grid'] } };
}

/** Half the linear resolution of the smallest patch among `sides`: a point this near each is on it. */
function incidenceOf(sides: readonly Near[]): number {
    return 0.5 * RESOLUTION_REL * Math.min(...sides.flatMap((s) => (s.grid ? [gridScale(s.grid)] : [])));
}

/**
 * Newton on three planes from `x`: each side's tangent plane at its point
 * nearest `x`, and for two sides the plane `square` (a unit normal)
 * through `p`. The point on every side within `incidence`, or `null`
 * where the planes are degenerate or the iteration does not settle.
 */
function onAllSides(sides: readonly Near[], x0: Vector3, square: { n: Vector3; p: Vector3 } | null, incidence: number): Vector3 | null {
    let x = x0.clone();
    for (let k = 0; k < RESOLVE_ITERATIONS; k++) {
        const ps = sides.map((s) => s.nearest(x));
        if (ps.every((q) => q.distanceTo(x) <= incidence)) return x;
        const ns = sides.map((s, i) => s.normal(ps[i]));
        const rows = ns.map((n, i) => ({ n, d: n.dot(ps[i]) }));
        if (square) rows.push({ n: square.n, d: square.n.dot(square.p) });
        if (rows.length !== 3) return null;
        const m = new Matrix3().set(rows[0].n.x, rows[0].n.y, rows[0].n.z, rows[1].n.x, rows[1].n.y, rows[1].n.z, rows[2].n.x, rows[2].n.y, rows[2].n.z);
        if (!(Math.abs(m.determinant()) > UNIT_ZERO)) return null;
        x = new Vector3(rows[0].d, rows[1].d, rows[2].d).applyMatrix3(m.invert());
    }
    return null;
}

/**
 * D5's second case: replace the curve of a tolerant edge whose ends lie on
 * both faces with the faces' exact intersection. Each point of the old
 * curve is carried onto both surfaces in the plane square to the curve
 * there (alternating projections); the chart is built through those
 * points (`patchIntersectionAlong`). Refused (the edge unchanged) unless
 * a face is a patch and the other a patch or flat, both ends are on both
 * faces within `band`, every point lands on both within `band` and within
 * the edge's tolerance of where it was, and the chart agrees.
 */
function resolveCurve(mesh: HalfEdgeMesh, h: HalfEdge, band: number): PatchIntersectionCurve | null {
    const chart = solveChart(mesh, h, band);
    return chart && applyChart(mesh, h, chart, band);
}

/**
 * {@link resolveCurve}'s chart, the edge left as it is. At a vertex of
 * `solved` (one {@link tightenVertices} put on both faces) the chart ends
 * at the vertex itself.
 */
function solveChart(mesh: HalfEdgeMesh, h: HalfEdge, band: number, solved?: Pick<ReadonlySet<Vertex>, 'has'>): PatchIntersectionCurve | null {
    const twin = h.twin;
    if (!twin || twin.vertex === h.vertex || h.tol === undefined) return null;
    const at = parametricCurveOf(h.curve, mesh);
    if (!at) return null;
    const pts = sampleHalfEdgeUniform(h, TIGHTEN_SAMPLES, mesh);
    const a = sideOf(mesh, h, pts), b = sideOf(mesh, twin, pts);
    if (!a || !b || (!a.grid && !b.grid)) return null;
    const reach = h.tol + band;
    const incidence = incidenceOf([a, b]);
    const memo = new Map<number, Vector3 | null>();
    let lastOffset = new Vector3();
    const solve = (t: number): Vector3 | null => {
        const hit = memo.get(t);
        if (hit !== undefined) return hit;
        const p = at(t);
        const d = CENTRAL_DIFFERENCE_STEP;
        const T = at(Math.min(1, t + d)).sub(at(Math.max(0, t - d)));
        const ok = T.length() > 0;
        if (ok) T.normalize();
        // Newton on the three planes: each surface's tangent plane at its
        // point nearest `x`, and the plane square to the curve through `p`;
        // from the offset the last point solved took (the calls run along
        // the curve), done once `x` is on both surfaces.
        let x = p.clone().add(lastOffset);
        let good = false;
        for (let k = 0; k < RESOLVE_ITERATIONS && ok; k++) {
            const pa = a.nearest(x), pb = b.nearest(x);
            if (pa.distanceTo(x) <= incidence && pb.distanceTo(x) <= incidence) { good = x.distanceTo(p) <= reach; break; }
            const na = a.normal(pa), nb = b.normal(pb);
            const m = new Matrix3().set(na.x, na.y, na.z, nb.x, nb.y, nb.z, T.x, T.y, T.z);
            if (!(Math.abs(m.determinant()) > UNIT_ZERO)) break;
            x = new Vector3(na.dot(pa), nb.dot(pb), T.dot(p)).applyMatrix3(m.invert());
        }
        if (good) lastOffset = x.clone().sub(p);
        const out = good ? x : null;
        memo.set(t, out);
        return out;
    };
    const p0 = solve(0), p1 = solve(1);
    if (!p0 || !p1) return null;
    // The curve's own `t = 0` end is one of the edge's vertices.
    const [v0, v1] = at(0).distanceTo(twin.vertex.position) <= at(0).distanceTo(h.vertex.position) ? [twin.vertex, h.vertex] : [h.vertex, twin.vertex];
    // An end: a solved vertex (within the edge's tube of the solved
    // point), or else the solved point within the band of its vertex.
    const endAt = (q: Vector3, v: Vertex): Vector3 | null => {
        if (solved?.has(v)) return q.distanceTo(v.position) <= reach ? v.position.clone() : null;
        return q.distanceTo(v.position) <= band ? q : null;
    };
    const e0 = endAt(p0, v0), e1 = endAt(p1, v1);
    if (!e0 || !e1) return null;
    let failed = false;
    const point = (t: number): Vector3 => {
        // The ends too are the solved points, on both surfaces to rounding
        // (rule 28 holds every node there), within the band of the vertices.
        if (t <= 0) return e0.clone();
        if (t >= 1) return e1.clone();
        const q = solve(t);
        if (!q) { failed = true; return at(t); }
        return q.clone();
    };
    const chart = patchIntersectionAlong(point, a.surface, b.surface);
    if (!chart || failed) return null;
    return chart;
}

/**
 * Give the edge of `h` the chart as its curve, both halves, and each half
 * on a patch the chart's own `(u, v)` on that patch as its trim (a cubic
 * piece through each pair of nodes; the old trim, measured again, where
 * that does not lie closer), its tolerance measured against the new curve.
 * @internal
 */
export function applyChart(mesh: HalfEdgeMesh, h: HalfEdge, chart: PatchIntersectionCurve, band: number): PatchIntersectionCurve {
    const twin = h.twin!;
    h.curve = chart;
    twin.curve = chart;
    for (const f of [h.face, twin.face]) if (f) keptPlanes?.delete(f);
    const forward = chart.points[0].distanceTo(twin.vertex.position) <= chart.points[0].distanceTo(h.vertex.position);
    [h, twin].forEach((half, side) => {
        // A build that left a face out (an import's kept shell, after its trial) may reuse the chart on its other side.
        const s = half.face?.surface;
        if (s?.kind !== 'trimmed-patch') return;
        const along = sampleHalfEdgeUniform(half, TIGHTEN_SAMPLES, mesh);
        const measured = (t: ParametricTrimCurve | undefined) => {
            const dev = t ? trimDeviation(s.patch, t, along) : Infinity;
            return t && Number.isFinite(dev) ? { ...t, tolerance: Math.max(2 * dev, band) } : undefined;
        };
        const own = nodeTrim(chart, side, forward === (half === h), half.paramTrim);
        const [mine, old] = [measured(own), measured(half.paramTrim)];
        half.paramTrim = mine && (!old || mine.tolerance <= old.tolerance) ? mine : old;
    });
    return chart;
}

/**
 * The chart's nodes on surface `k` (`[u, v]` on the first, `[s, t]` on the
 * second) as a trim, a cubic piece between each pair of nodes with the
 * curve's own `(u, v)` tangent at both (Hermite); reversed unless
 * `forward`. Its ends are `was`'s, where the trims beside it meet it in
 * `(u, v)`. A piece straight between its nodes cuts the region's `(u, v)`
 * short by the chord's sag, which the area integrates (NIST STC 10: the
 * straight pieces stood 6.4e-8 off the curve, these 1e-10).
 * @internal
 */
export function nodeTrim(chart: PatchIntersectionCurve, k: number, forward: boolean, was: ParametricTrimCurve | undefined): ParametricTrimCurve | undefined {
    const uv = chart.nodes.map((n): TrimUV => [n[2 * k], n[2 * k + 1]]);
    if (uv.length < 2 || !uv.every((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]))) return undefined;
    const { tangents, domain } = nodeTangents(chart, k);
    // Inside the surface's domain: a node on its rim, the curve running
    // along it, would put a control just past it (the validator reads a
    // trim off its domain). The piece stays in its controls' hull.
    const inDomain = (q: TrimUV): TrimUV => [
        Math.min(domain.u1, Math.max(domain.u0, q[0])), Math.min(domain.v1, Math.max(domain.v0, q[1])),
    ];
    const pieces = uv.slice(1).map((b, i) => {
        const a = uv[i];
        const len = chart.points[i].distanceTo(chart.points[i + 1]) / 3;
        const ta = tangents[i], tb = tangents[i + 1];
        const c1: TrimUV = ta ? inDomain([a[0] + len * ta[0], a[1] + len * ta[1]]) : lerpUV(a, b, 1 / 3);
        const c2: TrimUV = tb ? inDomain([b[0] - len * tb[0], b[1] - len * tb[1]]) : lerpUV(a, b, 2 / 3);
        return [a, c1, c2, b] as [TrimUV, TrimUV, TrimUV, TrimUV];
    });
    if (!forward) {
        pieces.reverse();
        for (const c of pieces) c.reverse();
    }
    if (was) {
        pieces[0][0] = was.pieces[0].controls[0];
        pieces[pieces.length - 1][3] = was.pieces[was.pieces.length - 1].controls[3];
    }
    if (!pieces.every((c) => c.every((q) => Number.isFinite(q[0]) && Number.isFinite(q[1])))) return undefined;
    return {
        type: 'parametric-rational-bezier-cubic',
        pieces: pieces.map((controls) => ({ controls, weights: [1, 1, 1, 1] as const })),
        tolerance: 0,
    };
}

const lerpUV = (a: TrimUV, b: TrimUV, f: number): TrimUV => [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];

/**
 * The curve's `(u, v)` on surface `k` per unit length along it, at each
 * node, in the chart's order: its 3D tangent (the two surfaces' normals
 * crossed, or where they are near parallel the chord through the nodes
 * either side) carried into `(u, v)` by the surface's partials. `null`
 * at a node where the partials are degenerate (a pole).
 */
function nodeTangents(chart: PatchIntersectionCurve, k: number): { tangents: Array<[number, number] | null>; domain: SurfaceEval } {
    const [own, other] = [k, 1 - k].map((i) => {
        const s = chart.surfaces[i];
        return 'grid' in s ? gridSurfaceEval(s.grid) : railPairSurface(s.rails, false);
    });
    const n = chart.nodes.length;
    const tangents = chart.nodes.map((node, i): [number, number] | null => {
        const chord = chart.points[Math.min(n - 1, i + 1)].clone().sub(chart.points[Math.max(0, i - 1)]);
        if (!(chord.lengthSq() > 0)) return null;
        const pa = own.partials(node[2 * k], node[2 * k + 1]);
        const pb = other.partials(node[2 * (1 - k)], node[2 * (1 - k) + 1]);
        const na = pa.su.clone().cross(pa.sv).normalize(), nb = pb.su.clone().cross(pb.sv).normalize();
        let t = na.clone().cross(nb);
        if (t.length() < NORMALS_CROSS_TANGENT_MIN) t = chord.clone();
        t.normalize();
        if (t.dot(chord) < 0) t.negate();
        // Least squares on S_u du + S_v dv = t.
        const { su, sv } = pa;
        const a11 = su.dot(su), a12 = su.dot(sv), a22 = sv.dot(sv);
        const det = a11 * a22 - a12 * a12;
        if (!(Math.abs(det) > UNIT_ZERO * a11 * a22)) return null;
        const b1 = su.dot(t), b2 = sv.dot(t);
        return [(a22 * b1 - a12 * b2) / det, (a11 * b2 - a12 * b1) / det];
    });
    return { tangents, domain: own };
}

/**
 * D5's vertex case (`tightenVertex`): a vertex of tolerant edges only,
 * off a face at it by more than `band`, solved onto every face at it:
 * for two faces (a split point along one edge between them, as an import
 * writes a long edge in pieces) the nearest point of their intersection,
 * in the plane square to it through the vertex; for three, their common
 * point. Within the vertex's tolerance (its tube) of where it was, or
 * `null`. Faces other than flat or `trimmed-patch`, or more than three,
 * are not solved.
 */
function solveVertex(near: NearOf, v: Vertex, ring: readonly HalfEdge[], band: number, tolerant: ReadonlySet<HalfEdge>): Vector3 | null {
    if (ring.length === 0 || !ring.every((h) => tolerant.has(h) || tolerant.has(h.twin!))) return null;
    const faces = [...new Set(ring.flatMap((h) => [h.face, h.twin?.face]).filter((f): f is Face => !!f))];
    if (faces.length < 2 || faces.length > 3) return null;
    const sides = faces.map(near);
    if (!sides.every((s): s is Near => !!s) || !sides.some((s) => s.grid)) return null;
    const p = v.position;
    const incidence = incidenceOf(sides);
    if (sides.every((s) => s.nearest(p).distanceTo(p) <= incidence)) return null;
    let square: { n: Vector3; p: Vector3 } | null = null;
    if (sides.length === 2) {
        const n = sides[0].normal(sides[0].nearest(p)).cross(sides[1].normal(sides[1].nearest(p)));
        if (!(n.length() >= NORMALS_CROSS_TANGENT_MIN)) return null;
        square = { n: n.normalize(), p };
    }
    const x = onAllSides(sides, p, square, incidence);
    return x && x.distanceTo(p) <= vertexTolerance(v) + band ? x : null;
}

/**
 * Solve the vertices of the tolerant edges `edges` onto their faces
 * ({@link solveVertex}) where every edge at the vertex can then be solved
 * again between its ends ({@link solveChart}); those edges take their
 * charts and lose their tolerance. A vertex an edge at it cannot follow
 * goes back where it was, and the edges at it are tried again from there
 * (a run of split points along one edge moves together or not at all).
 * Returns the edges made exact.
 */
function tightenVertices(
    mesh: HalfEdgeMesh, edges: readonly HalfEdge[], band: number, near: NearOf, iso: boolean,
    keys?: ReadonlyMap<HalfEdge, object>,
): Set<HalfEdge> {
    const tolerant = new Set(edges);
    const bound = mesh.loopWalkBound();
    const was = new Map<Vertex, Vector3>();
    const ringOf = new Map<Vertex, HalfEdge[]>();
    for (const h of edges) {
        for (const v of [h.vertex, h.twin!.vertex]) {
            if (ringOf.has(v)) continue;
            ringOf.set(v, collectVertexRing(v, bound, 'tightenVertices'));
            const x = solveVertex(near, v, ringOf.get(v)!, band, tolerant);
            if (!x) continue;
            was.set(v, v.position.clone());
            v.position.copy(x);
        }
    }
    const edgeOf = (h: HalfEdge) => (tolerant.has(h) ? h : h.twin!);
    // Each edge's fix: its patch's own line (where `iso`), else its chart.
    const fixes = new Map<HalfEdge, { apply: () => void; chart?: PatchIntersectionCurve } | null>();
    const fixOf = (e: HalfEdge) => {
        const line = iso ? isoFix(e, band, near) : null;
        if (line) return { apply: line };
        // The import's second build of the shell: the chart its first build gave this edge.
        const key = keys?.get(e);
        const chart = (key ? RESOLVED.get(key) : undefined) ?? solveChart(mesh, e, band, was);
        return chart ? { chart, apply: () => applyChart(mesh, e, chart, band) } : null;
    };
    for (let changed = true; changed && was.size > 0;) {
        changed = false;
        const back = new Set<Vertex>();
        for (const v of was.keys()) {
            for (const r of ringOf.get(v)!) {
                const e = edgeOf(r);
                if (!fixes.has(e)) fixes.set(e, fixOf(e));
                if (fixes.get(e)) continue;
                for (const end of [e.vertex, e.twin!.vertex]) if (was.has(end)) back.add(end);
            }
        }
        for (const v of back) {
            v.position.copy(was.get(v)!);
            was.delete(v);
            // Tried again from where the vertex was.
            for (const r of ringOf.get(v)!) fixes.delete(edgeOf(r));
            changed = true;
        }
    }
    const exact = new Set<HalfEdge>();
    for (const [v, ring] of ringOf) {
        if (!was.has(v)) continue;
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        for (const r of ring) {
            const e = edgeOf(r);
            if (exact.has(e)) continue;
            const fix = fixes.get(e)!;
            fix.apply();
            const key = keys?.get(e);
            if (key && fix.chart) RESOLVED.set(key, fix.chart);
            e.tol = undefined;
            e.twin!.tol = undefined;
            exact.add(e);
        }
        if (v.tol !== undefined) v.tol = undefined;
    }
    return exact;
}

/**
 * Tighten each tolerant edge of `hes` (either half may be given); the
 * number left tolerant. `keys` names an edge across builds of one shell,
 * so its curve is solved once. With `iso` (before a carve, see
 * {@link tightenFaceEdges}) an edge along its patch's parameter line
 * takes that line, and vertices off their faces are solved first
 * ({@link tightenVertices}); an import leaves its vertices where the
 * file put them.
 * @internal
 */
export function tightenEdges(
    mesh: HalfEdgeMesh, hes: Iterable<HalfEdge>, diagonal: number,
    keys?: ReadonlyMap<HalfEdge, object>, iso = false,
): number {
    const outer = keptPlanes;
    keptPlanes = outer ?? new Map();
    try {
        const edges = [...hes].filter((h) => h.tol !== undefined && h.twin);
        const near = nearCache(mesh);
        const exact = iso ? tightenVertices(mesh, edges, RESOLUTION_REL * diagonal, near, iso, keys) : new Set<HalfEdge>();
        // Vertices solved onto their faces may have moved: planes read anew.
        if (exact.size > 0) keptPlanes.clear();
        let left = 0;
        for (const h of edges) if (!exact.has(h) && h.tol !== undefined && !tightenEdge(mesh, h, diagonal, keys?.get(h), iso ? near : undefined)) left++;
        return left;
    } finally {
        keptPlanes = outer;
    }
}

/**
 * D5 before an operation on `face` (a carve whose cutter stands on its
 * rim): its loops' tolerant edges tightened ({@link tightenEdges}), the
 * body's size read from its vertices. Returns what puts back every
 * vertex and edge it changed, or `null` when it changed nothing.
 * @internal
 */
export function tightenFaceEdges(mesh: HalfEdgeMesh, face: Face): (() => void) | null {
    const loops = [mesh.getFaceHalfEdges(face), ...face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i))].flat();
    const tolerant = loops.filter((h) => h.tol !== undefined && h.twin);
    // An exact `patch-intersection` rim along a patch's parameter line:
    // that line's Bézier, as the tightened rims get (the cutter's walls
    // are then all swept from Béziers, which the imprint reads alike).
    const charted = loops.filter((h) => h.tol === undefined && h.twin && h.curve.type === 'patch-intersection');
    if (tolerant.length === 0 && charted.length === 0) return null;
    const halves = loops.flatMap((h) => [h, h.twin!]);
    const saved = halves.map((h) => ({ h, curve: h.curve, paramTrim: h.paramTrim, tol: h.tol }));
    const vertices = [...new Set(loops.map((h) => h.vertex))];
    const at = vertices.map((v) => ({ v, position: v.position.clone(), tol: v.tol }));
    const diagonal = scaleFor([...mesh.vertices.values()].map((v) => v.position));
    const left = tolerant.length > 0 ? tightenEdges(mesh, tolerant, diagonal, undefined, true) : 0;
    const near = nearCache(mesh);
    let rewritten = 0;
    for (const h of charted) {
        const fix = isoFix(h, RESOLUTION_REL * diagonal, near);
        if (fix) { fix(); rewritten++; }
    }
    if (left === tolerant.length && rewritten === 0) return null;
    return () => {
        for (const { h, curve, paramTrim, tol } of saved) { h.curve = curve; h.paramTrim = paramTrim; h.tol = tol; }
        for (const { v, position, tol } of at) {
            if (v.position.equals(position)) continue;
            v.position.copy(position);
            v.tol = tol;
            mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        }
    };
}
