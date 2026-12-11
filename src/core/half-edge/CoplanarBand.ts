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
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { distanceToRailSurface } from './RailSurfaceDistance';
import { railPairOfFace } from './RailPairOfFace';
import { projectToRailPair, railPairPoint } from '../math/RailPairEval';
import { gridSurfaceEval } from '../math/GridSurface';
import { projectToSurface } from '../math/SurfaceProjection';
import { faceModel, type PlaneModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';

/** The plane of a flat face, or `null` (the model the solve itself reads, held for the imprint). */
function planeOf(face: Face, faces: ReadonlyMap<string, Face>): PlaneModel | null {
    const m = cachedFaceModel(face, { faces }, faceModel, true);
    return typeof m === 'string' ? null : m.plane ?? null;
}

/**
 * For two closed solids: the band two flat faces, `fa` of `ma` and `fb` of
 * `mb`, lie on one plane within, when every vertex of each lies within it
 * of the other's plane: `tol` plus the largest tolerance of an edge or
 * vertex of either face; `null` when they do not or a face is not flat.
 * A pair is first held to `tol` plus the widest tolerance in either mesh
 * at one vertex, so most pairs (parallel planes far apart) cost a plane
 * each and one dot product.
 * @internal
 */
export function coplanarBands(
    ma: HalfEdgeMesh, mb: HalfEdgeMesh, faces: ReadonlyMap<string, Face>, tol: number,
): (fa: Face, fb: Face) => number | null {
    let widest = -1;
    const widestOf = (): number => {
        if (widest < 0) {
            widest = 0;
            for (const m of [ma, mb]) for (const h of m.halfEdges.values()) widest = Math.max(widest, h.tol ?? 0, h.vertex.tol ?? 0);
        }
        return widest;
    };
    return (fa, fb) => {
        const pa = planeOf(fa, faces);
        const pb = pa ? planeOf(fb, faces) : null;
        if (!pa || !pb || !fb.outerLoop) return null;
        if (Math.abs(pa.n.dot(fb.outerLoop.vertex.position) - pa.d) > tol + widestOf()) return null;
        const loops = [[ma, fa], [mb, fb]] as const;
        let own = 0;
        for (const [m, f] of loops) {
            for (const h of m.getFaceHalfEdges(f, 'all')) own = Math.max(own, h.tol ?? 0, h.vertex.tol ?? 0);
        }
        const band = tol + own;
        for (const [[m, f], p] of [[loops[0], pb], [loops[1], pa]] as const) {
            for (const h of m.getFaceHalfEdges(f, 'all')) if (Math.abs(p.n.dot(h.vertex.position) - p.d) > band) return null;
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
    if (pair) return (p) => offRuling(pair.rails, p);
    if (s.kind === 'ruled' || s.kind === 'developable-bezier' || s.kind === 'host-patch' || s.kind === 'trimmed-rail') return (p) => distanceToRailSurface(m, f, p);
    const g = s.kind === 'trimmed-patch' ? s.patch
        : s.kind === 'nurbs-surface-bicubic' || s.kind === 'rational-bezier-bicubic-patch' || s.kind === 'tangent-developable' ? s : null;
    if (!g) return null;
    const ev = gridSurfaceEval(g);
    return (p) => projectToSurface(ev, p).dist;
}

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
        for (const [m, f] of [[ma, fa], [mb, fb]] as const) for (const h of m.getFaceHalfEdges(f, 'all')) own = Math.max(own, h.tol ?? 0, h.vertex.tol ?? 0);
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
        for (const [mesh, f] of [[ma, fa], [mb, fb]] as const) for (const h of mesh.getFaceHalfEdges(f, 'all')) own = Math.max(own, h.tol ?? 0, h.vertex.tol ?? 0);
        const band = tol + own;
        for (let i = 0; i <= FAN_RAIL_SAMPLES; i++) {
            const u = i / FAN_RAIL_SAMPLES;
            for (const p of [m.rails.a(u), m.rails.b(u)]) if (!(Math.abs(pl.n.dot(p) - pl.d) <= band)) return false;
        }
        return true;
    };
}

