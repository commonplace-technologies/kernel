/**
 * Two flat faces on one plane within the imprint's band, though the face ×
 * face solve read them apart at its own (`imprintSolids` step 2).
 *
 * The solve judges a pair at `railSurfaceIncidenceRel` of the pair's own
 * size, so two small flat faces a few 1e-11 apart are two parallel planes,
 * and the pair has no curve and no overlap. An imported flat face is flat
 * only to its edges' tolerance (ADR-126), and a cutter's wall stood on it
 * holds its plane only as well (ABC 00060088: a host's flat face 5e-9 off
 * square, its edges 2.3e-11 tolerant, and the push's prism wall beside it
 * 3e-11 off its plane): the host's edge between that face and its round
 * then lies on the cutter's wall with no edge of the cutter's under it,
 * and the seam has no partner. Such a pair is solved again in the band the
 * imprint judges everything else in, widened by the faces' own edge
 * tolerances, where the solve reads their overlap.
 */
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { Vector3 } from '../math/linear';
import { hypot2 } from '../math/hypot';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { distanceToRailSurface } from './RailSurfaceDistance';
import { railPairOfFace } from './RailPairOfFace';
import { projectToRailPair, railPairPoint } from '../math/RailPairEval';
import { gridSurfaceEval } from '../math/GridSurface';
import { projectToSurface } from '../math/SurfaceProjection';
import { faceModel, type PlaneModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { largestTolerance, loopTolerance } from './TouchBand';
import { faceFillTriangles } from './FaceFillTriangles';

/** The plane of a flat face, or `null` (the model the solve itself reads, held for the imprint). */
function planeOf(face: Face, faces: ReadonlyMap<string, Face>): PlaneModel | null {
    const m = cachedFaceModel(face, { faces }, faceModel, true);
    return typeof m === 'string' ? null : m.plane ?? null;
}

/** How far the corners of a flat face lie off the plane its model reads. */
function offItsPlane(m: HalfEdgeMesh, f: Face, p: PlaneModel): number {
    let off = 0;
    for (const h of m.getFaceHalfEdges(f, 'all')) off = Math.max(off, Math.abs(p.n.dot(h.vertex.position) - p.d));
    return off;
}

/**
 * The band `other` lies on `host` within, for a flat face `host` whose own
 * corners miss its plane by more than `tol`: when each corner of `other`
 * lies within `tol` of the plane of the triangle of `host`'s fill nearest
 * it, how far they lie off `host`'s plane, plus `tol`; `null` otherwise.
 * One corner an importer read a few microns out tilts the plane of the
 * whole face, and a push's wall that lies on the face to its own accuracy
 * then stands off that plane by as much (ABC-0007 00072680: ten corners in
 * one plane to 0.03 microns, the eleventh 2.9 microns off it).
 */
function bandOnFill(host: readonly [HalfEdgeMesh, Face], p: PlaneModel, other: readonly [HalfEdgeMesh, Face], tol: number): number | null {
    const tris = faceFillTriangles(host[0], host[1]);
    if (!tris) return null;
    const planes: { n: Vector3; d: number; sides: { n: Vector3; d: number }[] }[] = [];
    for (let i = 0; i < tris.length; i += 9) {
        const c = [0, 3, 6].map((k) => new Vector3(tris[i + k], tris[i + k + 1], tris[i + k + 2]));
        const n = c[1].clone().sub(c[0]).cross(c[2].clone().sub(c[0]));
        if (n.length() === 0) continue;
        n.normalize();
        planes.push({ n, d: n.dot(c[0]), sides: c.map((q, k) => {
            const out = c[(k + 1) % 3].clone().sub(q).cross(n).normalize();
            return { n: out, d: out.dot(q) };
        }) });
    }
    let off = 0;
    for (const h of other[0].getFaceHalfEdges(other[1], 'all')) {
        const q = h.vertex.position;
        let nearest = Infinity, from = Infinity;
        for (const t of planes) {
            const outside = Math.max(0, ...t.sides.map((s) => s.n.dot(q) - s.d));
            if (outside < nearest) { nearest = outside; from = Math.abs(t.n.dot(q) - t.d); }
        }
        if (!(from <= tol)) return null;
        off = Math.max(off, Math.abs(p.n.dot(q) - p.d));
    }
    return off + tol;
}

/**
 * For two closed solids: the band two flat faces, `fa` of `ma` and `fb` of
 * `mb`, lie on one plane within, when every vertex of each lies within it
 * of the other's plane: `tol` plus the largest tolerance of an edge or
 * vertex of either face; `null` when they do not or a face is not flat.
 * A pair is first held to `tol` plus the widest tolerance in either mesh
 * at one vertex, so most pairs (parallel planes far apart) cost a plane
 * each and one dot product. Where a face's own corners miss its plane by
 * more, the other is read against its fill ({@link bandOnFill}).
 * @internal
 */
export function coplanarBands(
    ma: HalfEdgeMesh, mb: HalfEdgeMesh, faces: ReadonlyMap<string, Face>, tol: number,
): (fa: Face, fb: Face) => number | null {
    let widest = -1;
    const widestOf = (): number => {
        if (widest < 0) {
            widest = 0;
            widest = largestTolerance([ma, mb]);
        }
        return widest;
    };
    const offs = new Map<Face, number>();
    const offOf = (m: HalfEdgeMesh, f: Face, p: PlaneModel): number => offs.get(f) ?? offs.set(f, offItsPlane(m, f, p)).get(f)!;
    return (fa, fb) => {
        const pa = planeOf(fa, faces);
        const pb = pa ? planeOf(fb, faces) : null;
        if (!pa || !pb || !fb.outerLoop) return null;
        const offA = offOf(ma, fa, pa), offB = offOf(mb, fb, pb);
        if (Math.abs(pa.n.dot(fb.outerLoop.vertex.position) - pa.d) > tol + widestOf() + 2 * (offA + offB)) return null;
        const loops = [[ma, fa], [mb, fb]] as const;
        let own = 0;
        for (const [m, f] of loops) own = Math.max(own, loopTolerance(m.getFaceHalfEdges(f, 'all')));
        const band = tol + own;
        for (const [[m, f], p] of [[loops[0], pb], [loops[1], pa]] as const) {
            for (const h of m.getFaceHalfEdges(f, 'all')) if (Math.abs(p.n.dot(h.vertex.position) - p.d) > band) {
                return (offA > tol ? bandOnFill(loops[0], pa, loops[1], tol) : null) ?? (offB > tol ? bandOnFill(loops[1], pb, loops[0], tol) : null);
            }
        }
        return band;
    };
}

/** Samples of each edge of a face read against the other face's surface. */
const COSURFACE_EDGE_SAMPLES = 3;

/**
 * The distance from a point to a curved face's surface: its rails' surface
 * for a rail pair, its patch for a grid surface; `null` for any other. A
 * rail pair's surface runs on along its rulings past its rails: two walls
 * on one cylinder that overlap in a strip only (a box pushed past a
 * cylinder's rim through a hole in its wall, the two 3e-4 apart) lie on
 * one surface, though neither lies on the other's patch.
 */
function surfaceDistanceOf(m: HalfEdgeMesh, f: Face): ((p: Vector3) => number | null) | null {
    const s = f.surface;
    const pair = s.kind === 'host-patch' ? null : railPairOfFace(f);
    if (pair) {
        const round = revolvedRulingOf(pair.rails);
        return round ? (p) => Math.min(offRuling(pair.rails, p), round(p)) : (p) => offRuling(pair.rails, p);
    }
    if (s.kind === 'ruled' || s.kind === 'developable-bezier' || s.kind === 'host-patch' || s.kind === 'trimmed-rail') return (p) => distanceToRailSurface(m, f, p);
    const g = s.kind === 'trimmed-patch' ? s.patch
        : s.kind === 'nurbs-surface-bicubic' || s.kind === 'rational-bezier-bicubic-patch' || s.kind === 'tangent-developable' ? s : null;
    if (!g) return null;
    const ev = gridSurfaceEval(g);
    return (p) => projectToSurface(ev, p).dist;
}

/**
 * A rail pair between two arcs about one axis whose end rulings each lie
 * in a plane through the axis is a piece of a cylinder or cone. The
 * distance from a point to the whole of that surface, round the axis past
 * the arcs' ends as well as along the rulings (two walls of one cylinder
 * that overlap in a strip round it: a hinge turn's wedge on the wall a
 * turn before it raised); `null` for any other rail pair.
 */
function revolvedRulingOf(rails: Parameters<typeof projectToRailPair>[0]): ((p: Vector3) => number) | null {
    const { railA: a, railB: b } = rails;
    if (a.type !== 'arc' || b.type !== 'arc') return null;
    const axis = a.normal.clone().normalize();
    const size = Math.max(a.radius, b.radius, a.center.distanceTo(b.center));
    const near = REVOLVED_RULING_REL * Math.max(size, Number.MIN_VALUE);
    if (Math.abs(Math.abs(axis.dot(b.normal.clone().normalize())) - 1) > REVOLVED_RULING_REL) return null;
    const off = (q: Vector3) => { const d = q.clone().sub(a.center); return d.sub(axis.clone().multiplyScalar(d.dot(axis))).length(); };
    if (off(b.center) > near) return null;
    // Each end ruling in a plane through the axis: its two ends at one angle round it.
    for (const u of [0, 1]) {
        const pa = railPairPoint(rails, u, 0), pb = railPairPoint(rails, u, 1);
        const ra = pa.clone().sub(a.center), rb = pb.clone().sub(b.center);
        ra.sub(axis.clone().multiplyScalar(ra.dot(axis)));
        rb.sub(axis.clone().multiplyScalar(rb.dot(axis)));
        if (ra.clone().cross(rb).length() > near * Math.max(ra.length(), rb.length()) || ra.dot(rb) < 0) return null;
    }
    // The generator in the half-plane (ρ, z) round the axis through A's center.
    const zB = b.center.clone().sub(a.center).dot(axis);
    const g = { r: b.radius - a.radius, z: zB }, len = hypot2(g.r, g.z);
    if (!(len > 0)) return null;
    return (p) => {
        const d = p.clone().sub(a.center), z = d.dot(axis), rho = d.sub(axis.clone().multiplyScalar(z)).length();
        return Math.abs((rho - a.radius) * g.z - z * g.r) / len;
    };
}

/** How far, relative to a rail pair's size, two arcs' axes and a ruling's ends may be from one axis and one plane through it. */
const REVOLVED_RULING_REL = RESOLUTION_REL;

/** The distance from `p` to the line of the ruling nearest it on the rail pair `rails`. */
function offRuling(rails: Parameters<typeof projectToRailPair>[0], p: Vector3): number {
    const { u } = projectToRailPair(rails, p);
    const a = railPairPoint(rails, u, 0), b = railPairPoint(rails, u, 1);
    const along = b.clone().sub(a);
    const len = along.length();
    if (len === 0) return p.distanceTo(a);
    const ap = p.clone().sub(a);
    return ap.sub(along.multiplyScalar(ap.dot(along) / (len * len))).length();
}

/**
 * The curved counterpart of {@link coplanarBands}: the band two curved
 * faces lie on one surface within, when every edge of one (its ends and
 * midpoint) lies within it of the other's surface; `null` otherwise. The
 * solve judges a pair at its own size's incidence (ABC 00065346: a part's
 * NURBS face on the push's ruled wall to 6e-9, read apart at 2.7e-11), so
 * the part's edge across the wall had no edge of the wall's under it. The
 * band is `tol` plus the faces' own edge and vertex tolerances; the caller
 * keeps the second solve only where it finds the overlap.
 * @internal
 */
export function cosurfaceBands(ma: HalfEdgeMesh, mb: HalfEdgeMesh, faces: ReadonlyMap<string, Face>, tol: number): (fa: Face, fb: Face) => number | null {
    const on = (m: HalfEdgeMesh, f: Face, om: HalfEdgeMesh, of: Face, band: number): boolean => {
        const off = surfaceDistanceOf(om, of);
        const hs = m.getFaceHalfEdges(f, 'outer');
        return !!off && hs.length >= 2 && hs.every((h) => sampleHalfEdgeUniform(h, COSURFACE_EDGE_SAMPLES, m).every((p) => { const d = off(p); return d !== null && d <= band; }));
    };
    return (fa, fb) => {
        if (planeOf(fa, faces) || planeOf(fb, faces)) return null;
        let own = 0;
        for (const [m, f] of [[ma, fa], [mb, fb]] as const) own = Math.max(own, loopTolerance(m.getFaceHalfEdges(f, 'all')));
        const band = tol + own;
        return on(ma, fa, mb, fb, band) || on(mb, fb, ma, fa, band) ? band : null;
    };
}

/** Points of each rail read against the plane: the rail's ends and between. */
const FAN_RAIL_SAMPLES = 16;

/**
 * A flat face and a rail-pair face whose two rails both lie within `band`
 * of the flat face's plane, either way round: every ruling joins a point
 * of each rail, so the whole rail-pair surface lies in that band, and the
 * two faces lie on one plane in it. The solve reads such a pair at its own
 * incidence (a fan of rulings whose apex sits 1e-6 off its base curve's
 * plane: fuzz hunt, verbs/random) as two surfaces meeting nearly tangent
 * along every ruling, hundreds of tangent curves, no overlap; the imprint
 * reads the pair as overlapping instead. `band` is the caller's
 * ({@link cosurfaceBands}'s rule: the imprint's band plus the faces' own
 * edge and vertex tolerances).
 * @internal
 */
export function railsInPlaneBand(
    ma: HalfEdgeMesh, mb: HalfEdgeMesh, faces: ReadonlyMap<string, Face>, tol: number,
): (fa: Face, fb: Face) => boolean {
    return (fa, fb) => {
        const pa = planeOf(fa, faces), pb = planeOf(fb, faces);
        if (!pa === !pb) return false;
        const [pl, curved] = pa ? [pa, fb] : [pb!, fa];
        const m = cachedFaceModel(curved, { faces }, faceModel, true);
        if (typeof m === 'string' || !m.rails) return false;
        let own = 0;
        for (const [mesh, f] of [[ma, fa], [mb, fb]] as const) own = Math.max(own, loopTolerance(mesh.getFaceHalfEdges(f, 'all')));
        const band = tol + own;
        for (let i = 0; i <= FAN_RAIL_SAMPLES; i++) {
            const u = i / FAN_RAIL_SAMPLES;
            for (const p of [m.rails.a(u), m.rails.b(u)]) if (!(Math.abs(pl.n.dot(p) - pl.d) <= band)) return false;
        }
        return true;
    };
}

