/**
 * Placing a wire in a vertex fan that has a curved face in it.
 *
 * The fan sorts in `HalfEdgeMesh` order a fan by the darts' directions
 * projected on ONE tangent plane at the vertex. Where a curved face meets
 * the vertex there is no such plane: each face has its own tangent plane
 * there, and a straight segment drawn on a curved face leaves the vertex
 * along a chord, which is in no face's plane at all. Projected on a
 * compromise plane, that chord can fall in the sector of the face beside
 * the one it was drawn on: a line from a point of the curve two curved
 * walls share, drawn along one of them, was threaded into the other
 * (ADR-106 Phase 5), and a window begun on a notch jamb of a curved wall
 * was given to the flat jamb face (ADR-026 §G slice 3).
 *
 * Here each face is asked separately. A wire belongs to the face whose
 * surface its direction lies closest to (`|t · n_F(v)|` smallest, `n_F`
 * the face's own surface normal AT the vertex) among the faces inside
 * whose wedge it falls, the wedge measured in that face's tangent plane
 * from its outgoing dart counter-clockwise (about its front normal) to
 * its incoming one.
 *
 * Narrow by design: it runs only when a face at the vertex is curved, and
 * it declines (the caller's existing sorts then run unchanged) whenever
 * anything is undecided — a flat face visiting the vertex in two sectors
 * (a curved one is a closed band at its seam: its sectors are told apart
 * by the stored ring), a face whose surface it cannot evaluate, a wire in no wedge or standing
 * further than 45° off every candidate surface, two candidates it cannot
 * tell apart. The face-bound order is read off the `.face` labels, which
 * the `linkEdgePairAtVertex` pre-splice does not touch (ADR-053 Risk #1).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import { SurfaceTrimUnresolved } from './EdgeCurve';
import { normalAt as ruledNormalAt } from './RuledSurface';
import { projectPointToRuledUV } from './PointLocation';
import { projectToRailPair, railPairNormal } from '../math/RailPairEval';
import { railPairScale } from '../math/RailPairScale';
import { TOLERANCES } from '../math/KernelTolerances';
import { scaleFor, planarityBand } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { incidentFaceCornerArea } from './FanGeometry';
import * as libm from '../math/fdlibm';
import { bendsIntoWedge } from './WedgeSide';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { pointAt } from './TrimmedRailCusp';

/** A wire standing further off every candidate surface than this (sin 45°) is not placed here. */
const MAX_OFF_SURFACE = Math.SQRT1_2;

/**
 * What the fan sort lends this module (its private helpers).
 * @internal
 */
export interface CurvedFanContext {
    mesh: HalfEdgeMesh;
    v: Vertex;
    /** Unit outgoing tangent of a dart at `v`. */
    dir(e: HalfEdge): Vector3;
    /** Unit front normal of a PLANAR face incident to `v`, or null. */
    planeNormal(face: Face): Vector3 | null;
    /**
     * The vector area of a face's outer-loop corners, read so a loop the
     * pre-splice has broken still gives it, and whether the loop is intact.
     */
    cornerArea(face: Face): { area: Vector3; intact: boolean } | null;
}

/** A reference closer to the tangent plane than this (cos ≈ 80°) cannot orient a normal. */
const ORIENTING_DOT = 0.17;

/**
 * Is `face` curved — does its surface normal change across it? Pure reads
 * of the descriptor and the rails' end vertices (never a loop walk: the
 * loops may be mid-splice).
 * @internal
 */
export function isCurvedFaceForFanSort(face: Face): boolean {
    const s = face.surface;
    switch (s.kind) {
        case 'planar':
            return false;
        case 'ruled':
        case 'developable-bezier': {
            if (s.railA.curve.type !== 'line' || s.railB.curve.type !== 'line') return true;
            // Straight rails: flat unless the four corners twist.
            const pts = [s.railA.twin, s.railA, s.railB.twin, s.railB]
                .map((h) => h?.vertex.position)
                .filter((p): p is Vector3 => p !== undefined);
            if (pts.length < 4) return false;
            const n = new Vector3().subVectors(pts[1], pts[0])
                .cross(new Vector3().subVectors(pts[3], pts[0]));
            const len = n.length();
            if (!(len > 0)) return false;
            n.divideScalar(len);
            const band = planarityBand(scaleFor(pts), getPlanarityRel());
            return Math.abs(new Vector3().subVectors(pts[2], pts[0]).dot(n)) > band;
        }
        default:
            // trimmed-rail, host-patch, and the doubly curved kinds.
            return true;
    }
}

/**
 * The front normal of a curved face's surface at `p` (a point of the
 * face), or null when the surface cannot be evaluated there.
 */
function curvedFrontNormalAt(ctx: Pick<CurvedFanContext, 'mesh' | 'cornerArea'>, face: Face, p: Vector3, depth = 0): Vector3 | null {
    const { mesh } = ctx;
    const s = face.surface;
    let n: Vector3 | null = null;
    let residual = Infinity;
    let scale = 1;
    if (s.kind === 'trimmed-rail') {
        // A rail that is a trim rim (ADR-108 K4) reads its lazy evaluator,
        // which may not have loaded yet: then this surface cannot be read.
        try {
            const pr = projectToRailPair(s.rails, p);
            n = railPairNormal(s.rails, pr.u, pr.v);
            residual = pr.dist;
            scale = railPairScale(s.rails);
        } catch (err) {
            if (err instanceof SurfaceTrimUnresolved) return null;
            throw err;
        }
    } else if (hasRails(s)) {
        const pr = projectPointToRuledUV(p, face);
        if (!pr) return null;
        n = ruledNormalAt(mesh, face, pr.u, pr.v);
        // `normalAt` orients by the face's corner-Newell normal, walked
        // along `.next` — which the pre-splice may have broken. The same
        // reference read off the loop's members cannot be; where it is
        // too close to the tangent plane to tell (a closed band's corners
        // span nothing), `normalAt`'s own rules are trusted only on an
        // intact loop.
        const ref = ctx.cornerArea(face);
        if (!ref) return null;
        const len = ref.area.length();
        const along = len > 0 ? n.dot(ref.area) / len : 0;
        if (Math.abs(along) >= ORIENTING_DOT * n.length()) {
            if (along < 0) n.negate();
        } else if (!ref.intact) {
            return null;
        }
        residual = Math.sqrt(pr.distSq);
        const ends = [s.railA, s.railB].flatMap((h) => (h.twin ? [h.vertex.position, h.twin.vertex.position] : []));
        scale = scaleFor([p, ...ends]);
    } else if (s.kind === 'host-patch' && depth === 0) {
        // A patch faces like its host (panes are wound like their host;
        // an offset cap lies along the host's normal), so the host's
        // normal at the foot of `p` is the patch's.
        const host = mesh.faces.get(s.hostFaceId);
        if (!host) return null;
        return curvedFrontNormalAt(ctx, host, p, depth + 1);
    } else {
        return null;
    }
    if (!n || !(n.lengthSq() > 0)) return null;
    // `p` is a vertex of the face, so it is on the surface; a foot far
    // from it means the inverse found another basin.
    const tol = TOLERANCES.railSurfaceIncidenceRel * Math.max(1, scale);
    if (!(residual <= Math.max(tol, planarityBand(scale, getPlanarityRel())))) return null;
    return n.normalize();
}

/**
 * The front normal of the curved face `face` at `p`, a point of it, or
 * null where its surface cannot be read there. The sense for a fan of
 * wires drawn into the face, which has no loop of its own at `p` yet.
 * @internal
 */
export function curvedFaceNormalAt(mesh: HalfEdgeMesh, face: Face, p: Vector3): Vector3 | null {
    return isCurvedFaceForFanSort(face) ? curvedFrontNormalAt({ mesh, cornerArea: (f) => incidentFaceCornerArea(mesh, f) }, face, p) : null;
}

const TWO_PI = 2 * Math.PI;

/**
 * Is `e` the face-bound dart just before `last` in the stored ring at
 * their vertex (wires between them skipped)? The ring is the state before
 * the edge being linked, which the pre-splice does not touch; a ring that
 * does not get there answers no.
 */
function ringPrecedes(e: HalfEdge, last: HalfEdge, faceBound: readonly HalfEdge[], fanSize: number): boolean {
    let r = e.rotationNext;
    for (let steps = 0; r && steps < fanSize; steps++) {
        if (r === last) return true;
        if (faceBound.includes(r) || r === e) return false;
        r = r.rotationNext;
    }
    return false;
}

/** Counter-clockwise angle about `n` from `from` to `to`, both projected on n's plane, in [0, 2π). */
function ccwAngle(from: Vector3, to: Vector3, n: Vector3): number {
    const u = from.clone().addScaledVector(n, -from.dot(n));
    if (!(u.lengthSq() > 0)) return NaN;
    u.normalize();
    const w = new Vector3().crossVectors(n, u);
    const a = libm.atan2(to.dot(w), to.dot(u));
    return a < 0 ? a + TWO_PI : a;
}

/**
 * The fan's cyclic order with every wire placed, or null to leave the fan
 * to the existing sorts. Does not relink.
 * @internal
 */
export function curvedFanOrder(
    ctx: CurvedFanContext,
    faceBound: readonly HalfEdge[],
    wireOnly: readonly HalfEdge[],
): HalfEdge[] | null {
    if (faceBound.length === 0 || wireOnly.length === 0) return null;
    const { v } = ctx;

    // (0) Engage only where a face at the vertex is curved.
    const faces = new Set<Face>();
    for (const e of faceBound) {
        if (e.face) faces.add(e.face);
        if (e.twin?.face) faces.add(e.twin.face);
    }
    let curved = false;
    for (const f of faces) {
        if (isCurvedFaceForFanSort(f)) { curved = true; break; }
    }
    if (!curved) return null;

    // (1) The face-bound chain, from labels only. The sector between
    //     CCW-adjacent darts (e, e') is face F = e.face = e'.twin.face.
    //     Closed fan: every dart has a face on both sides. Open fan: one
    //     dart has none on its right (the chain's start), one none on its
    //     left (its end), and the gap between them is no face's.
    const starts = faceBound.filter((e) => e.twin?.face === null || e.twin === null);
    const tails = faceBound.filter((e) => e.face === null);
    let open: boolean;
    if (starts.length === 0 && tails.length === 0) open = false;
    else if (starts.length === 1 && tails.length === 1) open = true;
    else return null;
    const chain: HalfEdge[] = [open ? starts[0] : faceBound[0]];
    for (;;) {
        const last = chain[chain.length - 1];
        if (last.face === null) break;
        let next = faceBound.filter((e) => e.twin?.face === last.face && (e !== last || faceBound.length === 1));
        // A closed band met at its seam by another face (a piece already
        // cut off beside the seam) has two sectors here, so its label
        // names two successors: the one before `last` in the stored ring
        // is the sector's other side.
        if (next.length > 1) next = next.filter((e) => ringPrecedes(e, last, faceBound, faceBound.length + wireOnly.length));
        if (next.length !== 1) return null;
        if (next[0] === chain[0]) break;
        if (chain.includes(next[0]) || chain.length >= faceBound.length) return null;
        chain.push(next[0]);
    }
    if (chain.length !== faceBound.length) return null;
    if (open && chain[chain.length - 1] !== tails[0]) return null;

    // (2) Each face sector: the face's front normal at v, and its wedge.
    const sectorCount = open ? chain.length - 1 : chain.length;
    const sectors: { at: number; normal: Vector3; a: Vector3; span: number }[] = [];
    const seen = new Set<Face>();
    for (let i = 0; i < sectorCount; i++) {
        const face = chain[i].face!;
        // A flat face in two sectors at v (a slit) is left to the other
        // sorts. A curved face in two (a closed band at its seam) has one
        // surface normal there and two wedges either side of the seam; the
        // wire is in the one it falls in.
        if (seen.has(face) && chain.length > 1 && !isCurvedFaceForFanSort(face)) return null;
        seen.add(face);
        // (A ruled face with its whole outline in one plane is flat: its
        // plane, read with its arcs. Its corners alone can wind the other
        // way, an arc between two of them reaching past the others.)
        const flat = !isCurvedFaceForFanSort(face) || (face.surface.kind !== 'trimmed-rail' && hasRails(face.surface));
        const n = (flat ? ctx.planeNormal(face) : null)
            ?? (isCurvedFaceForFanSort(face) ? curvedFrontNormalAt(ctx, face, v.position) : null);
        if (!n) return null;
        const a = ctx.dir(chain[i]);
        let span: number;
        if (chain.length === 1) {
            span = TWO_PI;
        } else {
            span = ccwAngle(a, ctx.dir(chain[(i + 1) % chain.length]), n);
            if (!Number.isFinite(span)) return null;
            // Two darts leaving along one tangent: the wedge has no extent
            // the projection can see.
            if (span === 0) return null;
        }
        sectors.push({ at: i, normal: n, a, span });
    }

    // (3) Place each wire.
    const SLACK = TOLERANCES.sinThetaDegeneracy;
    const buckets: { wire: HalfEdge; key: number }[][] = chain.map(() => []);
    for (const w of wireOnly) {
        const t = ctx.dir(w);
        let best: { at: number; off: number; key: number } | null = null;
        let second = Infinity;
        for (const sec of sectors) {
            const off = Math.abs(t.dot(sec.normal));
            if (off > MAX_OFF_SURFACE) continue;
            if (leavesFlatFace(ctx, w, chain[sec.at].face!, sec.normal)) continue;
            let ang = ccwAngle(sec.a, t, sec.normal);
            if (!Number.isFinite(ang)) continue;
            // Along a side of the wedge, closer than the tangent's own lean
            // off the face can tell: in it when it bends in.
            const near = Math.max(SLACK, 2 * off);
            const tie = ang <= near || ang >= TWO_PI - near ? 'first' : Math.abs(ang - sec.span) <= near ? 'last' : null;
            if (tie) {
                if (!bendsIntoWedge(w, tie === 'first' ? chain[sec.at] : chain[(sec.at + 1) % chain.length], sec.normal, tie === 'first')) continue;
                ang = tie === 'first' ? Math.max(ang < Math.PI ? ang : 0, SLACK) : Math.min(ang, sec.span - SLACK);
            } else if (!(ang > SLACK && ang < sec.span - SLACK)) continue;
            if (!best || off < best.off) {
                if (best) second = best.off;
                best = { at: sec.at, off, key: ang };
            } else if (off < second) {
                second = off;
            }
        }
        if (!best) return null;
        if (second - best.off <= SLACK) return null;
        buckets[best.at].push({ wire: w, key: best.key });
    }

    const order: HalfEdge[] = [];
    for (let i = 0; i < chain.length; i++) {
        order.push(chain[i]);
        const sec = sectors.find((x) => x.at === i);
        for (const b of buckets[i].sort((p, q) => (Math.abs(p.key - q.key) > SLACK || !sec ? p.key - q.key : alongTangent(ctx.v.position, p.wire, q.wire, sec)))) order.push(b.wire);
    }
    return order;
}

/**
 * Whether the wire `w` leaves the plane of the flat `face`: a point along
 * it lies off that plane by more than the face's flatness band. A wire
 * leaving `v` along the rim of a flat cap, tangent to it there, lies on the
 * curved side beside the cap and not on the cap, which its tangent alone
 * cannot tell (a cone's top rim touching a cylinder's wall inside its end:
 * fuzz hunt fb9ff3ce53).
 */
function leavesFlatFace(ctx: CurvedFanContext, w: HalfEdge, face: Face, n: Vector3): boolean {
    if (face.surface.kind !== 'planar' || !w.vertex || !w.twin?.vertex) return false; // a wire known by its direction alone
    const pts = sampleHalfEdgeUniform(w, 4, ctx.mesh), at = ctx.v.position;
    const band = planarityBand(scaleFor(pts), getPlanarityRel());
    return pts.some((p) => Math.abs(p.clone().sub(at).dot(n)) > band);
}

/**
 * The order in a sector of two wires leaving `at` along one tangent: by
 * where each is at one distance from `at`, an eighth of the nearer far
 * end's, read in the sector as the tangent is. Two cuts of a cylinder's
 * wall by upright planes leave a point on its side both straight up, and
 * part only as they bend (fuzz hunt fb9ff3ce53: placed by the tangent
 * alone, a cut laid earlier fell in the sector of a piece the later one
 * split off, and the wall was left undivided in one frame).
 */
function alongTangent(at: Vector3, p: HalfEdge, q: HalfEdge, sec: { normal: Vector3; a: Vector3 }): number {
    const d = Math.min(p.vertex.position.distanceTo(at), q.vertex.position.distanceTo(at)) / 8;
    const [x, y] = [pointAt(p, at, d), pointAt(q, at, d)];
    if (!x || !y) return 0;
    const ax = ccwAngle(sec.a, x.sub(at), sec.normal), ay = ccwAngle(sec.a, y.sub(at), sec.normal);
    return Number.isFinite(ax) && Number.isFinite(ay) ? ax - ay : 0;
}
