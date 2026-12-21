/**
 * Patch carriers: the curved surfaces a model's paper-surface faces lie
 * on, read for carrier-based naming (Rockwood, "Carrier-Based Naming",
 * December 2026; phase 3 of the kernel's build).
 *
 * A curved face is named by the patch it lies on and the side of each
 * cut, read in the patch's own flat parameter domain `[0, 1]²`. A cut by
 * a plane is the plane's side (its sign, restricted to the patch, is the
 * side of the plane's trace in the domain); a cut by another patch is the
 * side of that patch's surface where its foot point is a true foot; a cut
 * along the patch itself (a ruling, a line drawn across the face) is a
 * **trace**: a straight line in the domain, with the side of it there.
 * When an edit rebuilds a patch (a push moves the wall), its carrier
 * follows the face's lineage (`became`) to the new surface, as a plane
 * carrier follows a moved face.
 *
 * The surface is held by value: the rail pair of a ruled or developable
 * face or a tangent developable, as {@link surfaceCarrierOf} reads it.
 * Bézier and NURBS patches (grid surfaces, mostly parts placed from STEP
 * files) get no patch carrier: their surface by value can be thousands of
 * numbers, which every carrier would save again. They keep `became`
 * alone, as before. A face is on a patch
 * when every point of its loops projects onto the surface within the
 * band, so the pieces a cut leaves of a wall stay on the wall's carrier
 * whatever rails each piece now reads off its own edges.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { surfaceCarrierOf } from './FaceCarrier';
import { edgePoints } from '../math/FaceLoopPoints';
import { faceFillTriangles } from './FaceFillTriangles';
import { projectToRailPair, railPairNormal, railPairPoint, type RailPairValue } from '../math/RailPairEval';
import { railPairScale } from '../math/RailPairScale';
import { railPairSignature } from '../math/RailPairSurface';
import { hypot2 } from '../math/hypot';
import { CENTRAL_DIFFERENCE_STEP } from '../math/tolerances/basis';

/** Interior samples per curved edge when a face's points are read. */
const CURVED_EDGE_SAMPLES = 4;
/** The most half-edges one loop walk reads (a corrupt loop stops here). */
const LOOP_WALK_CAP = 1 << 20;
/**
 * The least cosine between the offset of a point from its foot on a patch
 * and the patch's normal there for the foot to be a true foot (the offset
 * square to the surface): past the patch's edge the projection clamps to
 * the border and the offset leans, and no side is read there.
 */
const FOOT_SQUARE_COS = 0.99;
/** The step, in the unit domain, of the finite difference that reads a patch's speed. */
const SPEED_STEP = CENTRAL_DIFFERENCE_STEP;

/**
 * A patch carrier's surface, by value: a rail pair, `S(u, v) = (1 − v)·A(u) + v·B(u)`
 * on the unit domain.
 * @internal
 */
export interface PatchSurface {
    readonly kind: 'rails';
    readonly rails: RailPairValue;
}

/**
 * A point of a patch's unit domain.
 * @internal
 */
export type DomainPoint = readonly [number, number];

/**
 * The foot of a point on a patch: where on the unit domain, the surface
 * point there, and its front normal `S_u × S_v` (unit).
 * @internal
 */
export interface PatchFoot {
    readonly uv: DomainPoint;
    readonly point: Vector3;
    readonly normal: Vector3;
}

/**
 * The patch `face` lies on, by value, or `null` for a flat face, a grid
 * surface, or one whose rail pair is not held by value (a ruled face of
 * many strips, a patch offset from its host).
 * @internal
 */
export function patchSurfaceOf(mesh: HalfEdgeMesh, face: Face): PatchSurface | null {
    const s = surfaceCarrierOf(face, mesh);
    return s?.kind === 'rail-pair' && s.rails ? { kind: 'rails', rails: s.rails } : null;
}

/**
 * `S(u, v)` on the unit domain.
 * @internal
 */
export function patchPoint(s: PatchSurface, u: number, v: number): Vector3 {
    return railPairPoint(s.rails, u, v);
}

/**
 * The nearest point of the patch to `p`.
 * @internal
 */
export function patchFoot(s: PatchSurface, p: Vector3): PatchFoot {
    const q = projectToRailPair(s.rails, p);
    return { uv: [q.u, q.v], point: railPairPoint(s.rails, q.u, q.v), normal: railPairNormal(s.rails, q.u, q.v) };
}

/**
 * A length on the patch's scale.
 * @internal
 */
export function patchScale(s: PatchSurface): number {
    return railPairScale(s.rails);
}

/**
 * Whether two surfaces are the same by value (every number of their
 * rails equal). Surfaces that only coincide are told by {@link onPatch}.
 * @internal
 */
export function samePatchSurface(a: PatchSurface, b: PatchSurface): boolean {
    return a === b || a.rails === b.rails || railPairSignature(a.rails) === railPairSignature(b.rails);
}

/**
 * Whether every point lies within `band` of the patch.
 * @internal
 */
export function onPatch(points: readonly Vector3[], s: PatchSurface, band: number): boolean {
    for (const p of points) if (patchFoot(s, p).point.distanceTo(p) > band) return false;
    return true;
}

/**
 * The signed distance of `p` from the patch, in front where its normal
 * points; `null` where the foot is no true foot (past the patch's edge,
 * where the projection clamps to its border).
 * @internal
 */
export function patchSignedDistance(s: PatchSurface, p: Vector3, band: number): number | null {
    const f = patchFoot(s, p);
    const off = p.clone().sub(f.point);
    const d = off.dot(f.normal);
    const len = off.length();
    if (len > band && Math.abs(d) < FOOT_SQUARE_COS * len) return null;
    return d;
}

/**
 * The signed distance of `p` from the trace `a → b` in the patch's
 * domain, to its left (counter-clockwise in `(u, v)`), read in world
 * units: the domain distance times the surface's speed across the trace
 * at the foot.
 * @internal
 */
export function traceSignedDistance(s: PatchSurface, a: DomainPoint, b: DomainPoint, p: Vector3): number | null {
    const du = b[0] - a[0], dv = b[1] - a[1];
    const len = hypot2(du, dv);
    if (!(len > 0)) return null;
    const { uv } = patchFoot(s, p);
    // The unit normal of the trace, to its left.
    const nu = -dv / len, nv = du / len;
    const d = (uv[0] - a[0]) * nu + (uv[1] - a[1]) * nv;
    return d * patchSpeed(s, uv, nu, nv);
}

/**
 * The surface's speed at `uv` along the unit domain direction `(nu, nv)`:
 * world length per unit of domain, by a forward difference (backward at
 * the domain's far border).
 * @internal
 */
export function patchSpeed(s: PatchSurface, uv: DomainPoint, nu: number, nv: number): number {
    const fu = uv[0] + SPEED_STEP * nu, fv = uv[1] + SPEED_STEP * nv;
    const step = fu < 0 || fu > 1 || fv < 0 || fv > 1 ? -SPEED_STEP : SPEED_STEP;
    const p = patchPoint(s, uv[0], uv[1]);
    const q = patchPoint(s, uv[0] + step * nu, uv[1] + step * nv);
    return p.distanceTo(q) / SPEED_STEP;
}

/**
 * The half-edges of a loop, in order.
 * @internal
 */
export function loopHalfEdges(start: HalfEdge | null): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h = start;
    for (let i = 0; h && i < LOOP_WALK_CAP; i++) {
        out.push(h);
        h = h.next;
        if (h === start) break;
    }
    return out;
}

/**
 * The points of a loop: corners, and samples of curved edges.
 * @internal
 */
export function loopPoints(start: HalfEdge | null): Vector3[] {
    const pts: Vector3[] = [];
    for (const h of loopHalfEdges(start)) pts.push(...edgePoints(h, h.curve.type === 'line' ? 0 : CURVED_EDGE_SAMPLES));
    return pts;
}

/**
 * A curved face as the sync and the names read it.
 * @internal
 */
export interface CurvedFaceReading {
    readonly face: Face;
    /** The patch its surface is, by value. */
    readonly surface: PatchSurface;
    /** The points of all its loops: corners, and samples of curved edges. */
    readonly points: readonly Vector3[];
    /** Its area, read off its fill. */
    readonly area: number;
    /** A point inside it (the centroid of its largest fill triangle), or `null` when it has no fill. */
    readonly at: Vector3 | null;
    /** Its front at {@link at}: the normal of that triangle, wound as the face's loops are. */
    readonly front: Vector3 | null;
}

/** A face's fill, read once: its area, and its largest triangle's centroid and normal. */
function fillOf(mesh: HalfEdgeMesh, face: Face): { area: number; at: Vector3 | null; front: Vector3 | null } {
    const tris = faceFillTriangles(mesh, face);
    let area = 0, best = 0;
    let at: Vector3 | null = null, front: Vector3 | null = null;
    for (let i = 0; tris && i + 8 < tris.length; i += 9) {
        const a = new Vector3(tris[i], tris[i + 1], tris[i + 2]);
        const b = new Vector3(tris[i + 3], tris[i + 4], tris[i + 5]);
        const c = new Vector3(tris[i + 6], tris[i + 7], tris[i + 8]);
        const n = b.clone().sub(a).cross(c.clone().sub(a));
        const twice = n.length();
        area += twice / 2;
        if (twice > best) {
            best = twice;
            at = a.add(b).add(c).divideScalar(3);
            front = n.divideScalar(twice);
        }
    }
    return { area, at, front };
}

/**
 * The reading of a curved face, or `null` (a flat face, a surface not
 * held by value). Its fill is read only when asked for (the sync weighs
 * pieces by area only when a patch's faces part).
 * @internal
 */
export function readCurvedFace(mesh: HalfEdgeMesh, face: Face): CurvedFaceReading | null {
    if (!face.outerLoop || face.surface.kind === 'planar') return null;
    const surface = patchSurfaceOf(mesh, face);
    if (!surface) return null;
    const points: Vector3[] = [];
    for (const loop of [face.outerLoop, ...face.innerLoops]) points.push(...loopPoints(loop));
    let fill: ReturnType<typeof fillOf> | null = null;
    const read = () => (fill ??= fillOf(mesh, face));
    return {
        face, surface, points,
        get area() { return read().area; },
        get at() { return read().at; },
        get front() { return read().front; },
    };
}

/**
 * Which way the face of `r` faces on the patch `s`: `1` along its normal
 * `S_u × S_v`, `-1` against it.
 * @internal
 */
export function wayOnPatch(s: PatchSurface, r: CurvedFaceReading): 1 | -1 {
    if (!r.at || !r.front) return 1;
    return patchFoot(s, r.at).normal.dot(r.front) >= 0 ? 1 : -1;
}
