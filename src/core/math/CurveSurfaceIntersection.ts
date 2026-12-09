/**
 * ADR-108 K2 — where a curve meets a face (the pierce).
 *
 * {@link intersectCurveFace} is the one answer for a curve against a face
 * (ADR-108 D1): every point where the curve meets the face's surface, with
 * the curve's parameter, the face's `(u, v)`, whether the contact is
 * tangential, and whether the point is inside the TRIMMED face (its outer
 * loop minus its holes); and every stretch where the curve lies in the
 * surface, as parameter intervals, split where it enters and leaves the
 * trimmed face (D3). Nothing here is tessellated: points are solved
 * against the surface's own evaluator, and the inside test reads each
 * loop's edges in their own form (`FaceTrimRegion.ts`).
 *
 * ## Curves
 *
 * A straight edge (`line`, with its two ends), a `ray` (half-line, for
 * picking), an `arc`, and the four Bézier kinds. A curve's `t` is its own
 * parameter: `[0, 1]` start to end for a line, an arc and a Bézier, and the
 * distance along the (normalized) direction for a ray.
 *
 * ## Faces, and the `(u, v)` reported
 *
 * | Kind | Surface | `(u, v)` |
 * |---|---|---|
 * | `planar` | the face's plane | coordinates in the plane frame: origin at the outer loop's first vertex, `e1` along its first edge (an arc's reference axis for a one-vertex loop), `e2 = n × e1` |
 * | `ruled`, `developable-bezier` | `S(u, v) = (1 − v)·A(u) + v·B(ũ)`, `ũ = 1 − u` unless the rails pair the other way (`resolveRailBFlip`) — the trim / `projectPointToRuledUV` convention | `[0, 1]²` |
 * | `trimmed-rail` | its rail pair, by value | `[0, 1]²` |
 * | `host-patch` | its rail host's surface, lifted by `offset` along the host's front normal `S_u × S_v` | the host's `(u, v)` |
 * | `tangent-developable` | `c(t) + s·c′(t)` | `(t, s)`, `s` in the face's `sRange` |
 * | `rational-bezier-bicubic-patch` | the patch | `[0, 1]²` |
 * | `nurbs-surface-bicubic` | the surface | its knot domain |
 *
 * A flat `ruled` face (an ADR-003 quad) is solved against its plane and
 * reports its rail-pair `(u, v)`.
 *
 * The face's reading ({@link faceModel}) does not depend on the curve and
 * is kept per face while the face reads the same (`FaceModelCache.ts`).
 *
 * ## Which solver
 *
 * Closed forms (`CurveSurfaceSolve.ts`): every curve × plane (a Bernstein
 * polynomial, or `a·cos θ + b·sin θ + c` for an arc); a line or ray × a
 * rail pair that certifies as a right circular cylinder or cone
 * (`classifyDevelopment`; a quadratic); a line or ray × any other rail
 * pair (one equation in the ruling parameter `u`: a Bernstein polynomial
 * when the rulings are, `RulingPolynomial.ts` — segment or cubic Bézier
 * rails, and the tangent developable over a cubic Bézier — else sampled
 * at two agreeing resolutions). Everything else —
 * arcs and Béziers × curved surfaces, every curve × the grid kinds and
 * lifted host patches — is the generic solve: subdivision of both with
 * conservative boxes, Newton for the point, at two resolutions that must
 * agree on the count.
 *
 * Evaluators: rail pairs, rational bicubic patches and NURBS (through
 * their exact Bézier decomposition) have analytic partials. The
 * tangent-developable kind's `S_t` and a lifted surface's partials are
 * central finite differences of the production point evaluator (the
 * tangent-developable `S_s = c′(t)` is exact); rails of a kind the
 * by-value form does not carry (a rational or general-degree Bézier rail,
 * a trim rail) are read through `sampleHalfEdgeAtParameters` with
 * finite-difference derivatives.
 *
 * ## Tolerance
 *
 * Points are solved to rounding; a point counts when it is within `tol` of
 * both entities, and a curve counts as lying in the surface when it stays
 * within `tol`. `tol` defaults to `TOLERANCES.railSurfaceIncidenceRel`
 * times the larger of the two entities' extents; a caller that
 * wants the user-facing coincidence band passes `activeWeldTolerance()`.
 *
 * ## Refusals (ADR-108 D9)
 *
 * Two, both a statement that there is no curve or no surface to meet:
 * `degenerate-curve` (a zero-length line or ray direction, a zero-radius
 * or zero-sweep arc, a Bézier whose controls coincide) and
 * `surface-unresolved` (a `host-patch` whose host face cannot be found:
 * no `faces` map was given and its trims' host cache is unbound, or the
 * host has no rail pair; or a face with no outer loop, or a `planar` face
 * whose boundary spans no plane). Loops that cannot be read (a decal
 * whose host does not develop, or whose evaluator chunk has not loaded; a
 * loop that winds round a closed band) are counted in `unreadableLoops`
 * and skipped as holes, never thrown.
 * @internal
 */
import { Vector3 } from 'three';
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import type {
    ArcCurve, BezierCurve, BezierGeneralEdgeCurve, DevelopedArcTrim, EllipseCurve, GeodesicCircleTrim,
    IntrinsicCircleTrim, RationalBezierCubic, RationalBezierGeneralEdgeCurve,
} from '../half-edge/EdgeCurve';
import { surfaceTrimHostCache } from '../half-edge/EdgeCurve';
import { hasRails, type FaceSurface } from '../half-edge/FaceSurface';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { railReaders } from '../half-edge/TranslatedRail';
import { resolveRailBFlip } from '../half-edge/RuledSurface';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { trimmedRailImplOrNull } from '../half-edge/TrimmedRailCore';
import { railHostOf } from '../half-edge/RailHostView';
import { edgePoints, originOf, planeOfPoints, walkLoop } from './FaceLoopPoints';
import { fitRailToSamples, offsetRailPair, railPairIsClosed, type RailPairValue } from './RailPairSurface';
import { classifyDevelopmentCached, developPoint } from './RuledDevelopment';
import { gridSurfaceEval, type GridSurfaceValue } from './GridSurface';
import { trimAt, usableTrims } from '../half-edge/ParametricTrimEval';
import type { ParametricTrimCurve } from '../half-edge/ParametricTrim';
import { TOLERANCES } from './KernelTolerances';
import { ellipseBoundingBox, isEllipseCollapsed } from './EllipseMath';
import { arcBoundingBox } from './ArcMath';
import {
    CURVE_SURFACE_TANGENT_SIN, type Box3, type CurveEval, type QuadricOfRevolution, type SurfaceEval,
    arcCurve, arcParamOfAngle, bernsteinCurve, ellipseCurve, boxDiag, crossingSin, curvePlaneRoots,
    genericCurveSurface, lineQuadricRoots, lineRailPairRoots, newtonCurveSurface, offsetSurface,
    projectToSurface, railPairSurface, sampledRailPairSurface, type CurveSurfacePoint,
} from './CurveSurfaceSolve';
import { type Loop2, type P2, type Piece2, type Region, regionCircleCrossings, regionContains, regionLineCrossings } from './FaceTrimRegion';
import { controlsOnChord } from './BezierOnChord';
import { cachedFaceModel } from './FaceModelCache';
import {
    lineRulingRoots, rulingPolynomialOfRails, rulingPolynomialOfTangentDevelopable, type RulingPolynomial,
} from './RulingPolynomial';
import { TINY } from './tolerances/basis';
import { BOOLEAN_BAND_COORDINATE_REL } from './tolerances/halfEdge';
import { renderDeviationFor, surfaceTrimSize } from '../half-edge/RenderDeviation';
import { isSurfaceBorne } from '../half-edge/CurveCarrier';
import { gridOfSurface } from '../half-edge/GridCarrier';

// ─── Public types ────────────────────────────────────────────────────

/**
 * A curve to intersect with a face. `line` is a straight edge with its
 * two ends (`t = 0` at `start`); `ray` is a half-line (`t` = distance
 * along the normalized `direction`).
 * @internal
 */
export type CurveFaceInput =
    | { type: 'line'; start: Vector3; end: Vector3 }
    | { type: 'ray'; origin: Vector3; direction: Vector3 }
    | ArcCurve
    | EllipseCurve
    | BezierCurve
    | RationalBezierCubic
    | BezierGeneralEdgeCurve
    | RationalBezierGeneralEdgeCurve;

/**
 * A point where the curve meets the face's surface.
 * @internal
 */
export interface CurveFacePierce {
    /** The point: on the curve at `t`, on the surface at `(u, v)`. */
    point: Vector3;
    t: number;
    u: number;
    v: number;
    /** The curve meets the surface tangentially here (ADR-108 D4). */
    tangent: boolean;
    /** Inside the trimmed face (outer loop minus holes). */
    inside: boolean;
}

/**
 * A stretch of the curve lying in the face's surface (ADR-108 D3).
 * @internal
 */
export interface CurveFaceOverlap {
    /** `t` range, `t0 < t1`; a ray's last stretch may run to `Infinity`. */
    t0: number;
    t1: number;
    /** The stretch is inside the trimmed face. Stretches alternate. */
    inside: boolean;
}

/**
 * Which solver answered. `closed-form` covers the plane, the quadric and
 * the arc formulas; `ruling-equation` the line × rail-pair equation in
 * `u`; `subdivision` the generic solve.
 * @internal
 */
export type CurveFaceMethod = 'closed-form' | 'ruling-equation' | 'subdivision';

/**
 * Why there is no answer (ADR-108 D9).
 * @internal
 */
export type CurveFaceRefusal = 'degenerate-curve' | 'surface-unresolved';

/**
 * The outcome of {@link intersectCurveFace}.
 * @internal
 */
export type CurveFaceIntersection =
    | {
        kind: 'intersection';
        /** Isolated points, by increasing `t` (points within an overlap are not repeated). */
        points: CurveFacePierce[];
        /** Stretches in the surface, by increasing `t`. */
        overlaps: CurveFaceOverlap[];
        method: CurveFaceMethod;
        /** Where subdivision decided the count, two resolutions agreed. */
        certified: boolean;
        /** Loops that could not be read and were not treated as holes. */
        unreadableLoops: number;
    }
    | { kind: 'refused'; reason: CurveFaceRefusal; message: string };

/** @internal */
export interface IntersectCurveFaceOptions {
    /** Incidence band in world units (see the module doc). */
    tol?: number;
    /** The mesh's faces, to resolve a `host-patch`'s host. */
    faces?: ReadonlyMap<string, Face>;
}

/** The incidence band, relative to the larger entity's extent. */
const INCIDENCE_REL = TOLERANCES.railSurfaceIncidenceRel;
/** Parameter slack for "inside the domain". */
const PARAM_SLACK = TOLERANCES.railSurfaceParam;

/**
 * A half-edge's curve as a {@link CurveFaceInput}, in the curve's own
 * parameter (a straight edge runs origin → destination).
 * @internal
 */
export function curveInputOfHalfEdge(he: HalfEdge): CurveFaceInput | null {
    const c = he.curve;
    const origin = he.twin?.vertex.position ?? he.prev?.vertex.position;
    if (c.type === 'line') return origin ? { type: 'line', start: origin.clone(), end: he.vertex.position.clone() } : null;
    return isSurfaceBorne(c) ? null : c;
}

// ─── Curves ──────────────────────────────────────────────────────────

/** The curve as a solver curve on `s ∈ [0, 1]`, and how `s` maps to the reported `t`. */
interface PreparedCurve {
    eval: CurveEval;
    /** `t = tOf(s)`. */
    tOf: (s: number) => number;
    /** A ray: its origin and unit direction (the solve uses a clipped segment). */
    ray: { origin: Vector3; dir: Vector3 } | null;
    /** A straight curve: start and (end − start). */
    line: { O: Vector3; D: Vector3 } | null;
}

function prepareCurve(c: CurveFaceInput, bounds: () => Box3): PreparedCurve | string {
    if (c.type === 'line') {
        const D = c.end.clone().sub(c.start);
        if (!(D.length() > 0)) return 'The line has no length.';
        return { eval: bernsteinCurve([c.start, c.end]), tOf: (s) => s, ray: null, line: { O: c.start.clone(), D } };
    }
    if (c.type === 'ray') {
        const len = c.direction.length();
        if (!(len > 0) || !Number.isFinite(len)) return 'The ray has no direction.';
        const dir = c.direction.clone().divideScalar(len);
        // Clip to the face's box: the far end is past every corner.
        const b = bounds();
        let tmax = 0;
        for (let i = 0; i < 8; i++) {
            const corner = new Vector3(
                i & 1 ? b.hi[0] : b.lo[0], i & 2 ? b.hi[1] : b.lo[1], i & 4 ? b.hi[2] : b.lo[2],
            );
            tmax = Math.max(tmax, corner.sub(c.origin).dot(dir));
        }
        tmax += boxDiag(b) / 1024 + TINY;
        const end = c.origin.clone().addScaledVector(dir, tmax);
        return {
            eval: bernsteinCurve([c.origin, end]), tOf: (s) => s * tmax,
            ray: { origin: c.origin.clone(), dir }, line: { O: c.origin.clone(), D: end.sub(c.origin) },
        };
    }
    if (c.type === 'arc') {
        if (!(c.radius > 0) || !(Math.abs(c.sweepAngle) > 0)) return 'The arc has no length.';
        return { eval: arcCurve(c), tOf: (s) => s, ray: null, line: null };
    }
    if (c.type === 'ellipse') {
        if (isEllipseCollapsed(c) || !(Math.abs(c.sweepAngle) > 0)) return 'The ellipse has no length.';
        return { eval: ellipseCurve(c), tOf: (s) => s, ray: null, line: null };
    }
    const controls = c.controls as readonly Vector3[];
    const weights = 'weights' in c ? (c.weights as readonly number[]) : undefined;
    if (controls.length < 2 || controls.every((p) => p.distanceTo(controls[0]) === 0)) {
        return 'The curve has no length.';
    }
    return { eval: bernsteinCurve(controls, weights), tOf: (s) => s, ray: null, line: null };
}

// ─── Faces ───────────────────────────────────────────────────────────

/**
 * A flat face: its plane and frame.
 * @internal
 */
export interface PlaneModel {
    n: Vector3;
    d: number;
    origin: Vector3;
    e1: Vector3;
    e2: Vector3;
}

/**
 * What a face reads as (shared with the plane × face solve, ADR-108 K3).
 * @internal
 */
export interface FaceModel {
    /** Solve against this plane (flat faces). */
    plane: PlaneModel | null;
    /** The surface (curved faces; also a flat ruled face, for its `(u, v)`). */
    surf: SurfaceEval | null;
    /** A rail pair's rails at the surface `u`, for the ruling equation. */
    rails: { a: (u: number) => Vector3; b: (u: number) => Vector3 } | null;
    quadric: QuadricOfRevolution | null;
    /**
     * A curved ruled face whose rulings are polynomial (segment or cubic
     * Bézier rails, a tangent developable over a cubic Bézier): the ruling
     * equation in closed form (`RulingPolynomial.ts`).
     */
    rulings?: RulingPolynomial | null;
    /** The rail pair (the quadric's `u` reads it), or a grid face's surface (`SphereTorusForm.ts`), by value. */
    railValue: RailPairValue | null; grid?: GridSurfaceValue;
    /** Reported `(u, v)` of a point on the plane of a flat face. */
    uvOfPlanePoint: ((p: Vector3) => [number, number]) | null;
    /** The region; `space` says which 2D domain it is in. */
    region: Region;
    space: 'plane' | 'uv';
    unreadable: number;
    bounds: Box3;
    /**
     * A grid face's surface evaluator as `gridSurfaceEval` hands it out:
     * one object for every face carrying the same surface numbers (the
     * pieces an imprint cut from one patch), whatever `surf` wraps it in.
     */
    gridSurf?: SurfaceEval;
}

/**
 * Answers of the generic solve for one curve, per grid surface
 * ({@link FaceModel.gridSurf}): the faces cut from one patch carry its
 * whole surface (and its box), so one ray asks the same solve of each.
 * For one straight curve (a ray): an entry is reused only for the same
 * segment ends and band.
 * @internal
 */
export type CurveSolveMemo = Map<SurfaceEval, { tol: number; start: Vector3; end: Vector3; solved: unknown }>;

function frameOf(n: Vector3, origin: Vector3, first: Vector3 | null): PlaneModel {
    let e1 = first ? first.clone().addScaledVector(n, -first.dot(n)) : new Vector3();
    if (!(e1.length() > INCIDENCE_REL * (first?.length() ?? 1))) {
        e1 = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
        e1.addScaledVector(n, -e1.dot(n));
    }
    e1.normalize();
    const e2 = new Vector3().crossVectors(n, e1);
    return { n, d: n.dot(origin), origin: origin.clone(), e1, e2 };
}

/**
 * A point's coordinates in a flat face's plane frame.
 * @internal
 */
export function toFrame(f: PlaneModel, p: Vector3): [number, number] {
    const q = p.clone().sub(f.origin);
    return [q.dot(f.e1), q.dot(f.e2)];
}

/** One loop of a flat face, in its plane frame. */
function planeLoop(start: HalfEdge, f: PlaneModel): Loop2 | null {
    const hes = walkLoop(start);
    if (!hes) return null;
    const at = new Map<string, P2>();
    const vtx = (v: { id: string; position: Vector3 }): P2 => {
        let p = at.get(v.id);
        if (!p) { p = toFrame(f, v.position); at.set(v.id, p); }
        return p;
    };
    const pieces: Piece2[] = [];
    for (const he of hes) {
        const ov = he.twin?.vertex ?? he.prev?.vertex ?? he.vertex;
        const a = vtx(ov), b = vtx(he.vertex);
        const c = he.curve;
        const selfLoop = ov === he.vertex;
        if (c.type === 'line') { pieces.push({ kind: 'seg', a, b }); continue; }
        if (c.type === 'arc') {
            const s = Math.sign(c.normal.dot(f.n));
            if (s !== 0 && Math.abs(c.normal.dot(f.n)) > 1 - INCIDENCE_REL) {
                const p0 = arcCurve(c).point(0);
                const fwd = selfLoop || p0.distanceToSquared(ov.position) <= p0.distanceToSquared(he.vertex.position);
                const start3 = fwd ? p0 : arcCurve(c).point(1);
                const c2 = toFrame(f, c.center);
                const s2 = toFrame(f, start3);
                pieces.push({
                    kind: 'arc', c: c2, r: c.radius,
                    a0: Math.atan2(s2[1] - c2[1], s2[0] - c2[0]),
                    sweep: s * c.sweepAngle * (fwd ? 1 : -1), a, b,
                });
                continue;
            }
        }
        if (c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic'
            || c.type === 'bezier-general' || c.type === 'rational-bezier-general') {
            const ctrl = c.controls as readonly Vector3[];
            const ws = 'weights' in c ? (c.weights as readonly number[]) : ctrl.map(() => 1);
            const fwd = selfLoop || ctrl[0].distanceToSquared(ov.position) <= ctrl[0].distanceToSquared(he.vertex.position);
            const idx = ctrl.map((_, i) => (fwd ? i : ctrl.length - 1 - i));
            pieces.push(controlsOnChord(ctrl.map((x) => toFrame(f, x)), ws, a, b) ? { kind: 'seg', a, b } : {
                kind: 'bez',
                h: idx.map((i) => { const q = toFrame(f, ctrl[i]); return [ws[i] * q[0], ws[i] * q[1], ws[i]] as const; }),
                a, b,
            });
            continue;
        }
        pieces.push({ kind: 'fn', at: (s) => toFrame(f, sampleHalfEdgeAtParameters(he, [s])[0]), a, b });
    }
    return { kind: 'path', pieces };
}

/** What a uv loop needs from its host. */
interface UvHost {
    surf: SurfaceEval;
    /** The rail host face (trims name it; the decal test develops it). */
    host: Face;
    closed: boolean;
}

function unwrapNear(u: number, near: number, closed: boolean): number {
    return closed ? u + Math.round(near - u) : u;
}

/** A developed-circle decal (one self-loop `developed-arc` trim) as a disc test, or `undefined`. */
function discLoop(hes: HalfEdge[], h: UvHost): Loop2 | null | undefined {
    if (hes.length !== 1) return undefined;
    const he = hes[0];
    const c = he.curve;
    if (he.next !== he || he.twin?.vertex !== he.vertex) return undefined;
    // ADR-108 D7 — a geodesic circle: its own `(u, v)` ring, even-odd.
    if (c.type === 'surface-trim' && c.uvCurve.type === 'geodesic-circle' && c.hostFaceId === h.host.id) {
        const inside = developedArcImplOrNull()?.geodesic.discTest(
            c as GeodesicCircleTrim, railHostOf(h.host) ?? h.host, renderDeviationFor(surfaceTrimSize(c)),
        );
        return inside ? { kind: 'disc', inside } : null;
    }
    if (c.type !== 'surface-trim' || c.uvCurve.type !== 'developed-arc' || c.hostFaceId !== h.host.id) return undefined;
    const arc = (c as DevelopedArcTrim).uvCurve;
    const hd = developedArcImplOrNull()?.developHost(railHostOf(h.host) ?? h.host);
    if (!hd || !hd.ok) return null;
    const dev = hd.development;
    const [uc, vc] = arc.center;
    const ctr = developPoint(dev, uc, vc);
    const r2 = arc.radius * arc.radius;
    return {
        kind: 'disc',
        inside: (u, v) => {
            const uu = dev.closed ? u + Math.round(uc - u) : u;
            const p = developPoint(dev, uu, v);
            const dx = p.x - ctr.x, dy = p.y - ctr.y;
            return dx * dx + dy * dy < r2;
        },
    };
}

/** Where a curved edge is followed when its end's `u` is read (eighths). */
const FOLLOW_PARAMS = [1, 2, 3, 4, 5, 6, 7].map((k) => k / 8);

/** One loop on a curved surface, in its `(u, v)`. `null` = unreadable. */
function uvLoop(start: HalfEdge, h: UvHost): Loop2 | null {
    const hes = walkLoop(start);
    if (!hes) return null;
    const disc = discLoop(hes, h);
    if (disc !== undefined) return disc;
    // ADR-006 addendum — a trimmed NURBS face whose half-edges carry their
    // trim curves is read along them.
    const hostSurface = h.host.surface;
    if (hostSurface.kind === 'trimmed-patch' && !h.closed) {
        const trims = usableTrims(hes, hostSurface.patch);
        if (trims.some((t) => t)) return trimmedLoop(hes, trims, h);
    }
    // Vertex (u, v), each read nearest the one before it (continuous
    // across a closed band's seam). On a closed band a curved edge is
    // followed along its own points first: a rim arc running more than
    // half way round ends nearer the start's other copy, so "nearest the
    // one before" would read it the short way round (ADR-108 K5, found on
    // a re-fitted wall cut by a slot).
    const uvs: P2[] = [];
    let prev: { u: number; v: number } | undefined, turn = 0;
    const follow = (he: HalfEdge, from: { u: number; v: number }): { u: number; v: number } => {
        if (!h.closed || he.curve.type === 'line' || he.curve.type === 'surface-trim') return from;
        let cur = from;
        let pts: Vector3[];
        try {
            pts = sampleHalfEdgeAtParameters(he, FOLLOW_PARAMS);
        } catch {
            return from;
        }
        for (const q of pts) {
            const pr = projectToSurface(h.surf, q, cur);
            cur = { u: unwrapNear(pr.u, cur.u, true), v: pr.v };
        }
        return cur;
    };
    for (let i = 0; i <= hes.length; i++) {
        const p = originOf(hes[i % hes.length]);
        const near = prev && i > 0 ? follow(hes[i - 1], prev) : prev;
        if (i === hes.length) {
            // The loop must close without winding round a closed band (an open surface's `u` jump is a pole's), unless through a cone's apex (below).
            const pr = projectToSurface(h.surf, p, near);
            turn = h.closed ? Math.round(unwrapNear(pr.u, near!.u, h.closed) - uvs[0][0]) : 0;
            break;
        }
        const pr = projectToSurface(h.surf, p, near);
        const u = near ? unwrapNear(pr.u, near.u, h.closed) : pr.u;
        uvs.push([u, pr.v]);
        prev = { u, v: pr.v };
    }
    // A cone tip's loop opened at its apex (`TrimmedRail.apexEnds`). A loop once round a cone through its apex (NIST CTC 01's
    // drill point) winds round the band; the apex's gap takes up the turn, or the apex itself where the seam runs in and back.
    const hs = h.host.surface;
    const apexEnds = (k: number) => (hs.kind === 'trimmed-rail' ? trimmedRailImplOrNull()?.apexEnds(hs.rails, hes.map(originOf), uvs, hes.map((e) => e.curve.type === 'line'), k) : null);
    let open = apexEnds(0);
    if (turn !== 0 && open && !open.gap.some((g) => g)) open = apexEnds(turn);
    if (turn !== 0 && !open?.gap.some((g) => g)) return null;
    const pieces: Piece2[] = [];
    for (let i = 0; i < hes.length; i++) {
        const he = hes[i];
        const a = open?.from[i] ?? uvs[i], b = open?.to[i] ?? uvs[(i + 1) % hes.length];
        const c = he.curve;
        const gap = open?.gap[i];
        if (gap) pieces.push({ kind: 'seg', a: gap, b: a });
        if (c.type === 'line') { pieces.push({ kind: 'seg', a, b }); continue; }
        if (c.type === 'surface-trim' && c.hostFaceId === h.host.id) {
            const uc = c.uvCurve;
            if (uc.type === 'uv-line') { pieces.push({ kind: 'seg', a, b }); continue; }
            if (uc.type === 'uv-arc') {
                const sp: P2 = [uc.center[0] + uc.radius * Math.cos(uc.startAngle), uc.center[1] + uc.radius * Math.sin(uc.startAngle)];
                const e = uc.startAngle + uc.sweepAngle;
                const ep: P2 = [uc.center[0] + uc.radius * Math.cos(e), uc.center[1] + uc.radius * Math.sin(e)];
                const dist = (p: P2, q: P2) => Math.hypot(p[0] - q[0], p[1] - q[1]);
                const shiftOf = (p: P2) => (h.closed ? Math.round(a[0] - p[0]) : 0);
                const fwd = dist([sp[0] + shiftOf(sp), sp[1]], a) <= dist([ep[0] + shiftOf(ep), ep[1]], a);
                const st = fwd ? sp : ep;
                const k = shiftOf(st);
                pieces.push({
                    kind: 'arc', c: [uc.center[0] + k, uc.center[1]], r: uc.radius,
                    a0: fwd ? uc.startAngle : e, sweep: fwd ? uc.sweepAngle : -uc.sweepAngle, a, b,
                });
                continue;
            }
            const impl = developedArcImplOrNull();
            if ((uc.type === 'developed-arc' || uc.type === 'geodesic-circle') && impl) {
                const trim = c as IntrinsicCircleTrim;
                const host = railHostOf(h.host) ?? h.host;
                const at0 = impl.developedArcUVAt(trim, host, [0])[0];
                const fwd = Math.abs(unwrapNear(at0[0], a[0], h.closed) - a[0]) + Math.abs(at0[1] - a[1])
                    <= Math.abs(unwrapNear(at0[0], b[0], h.closed) - b[0]) + Math.abs(at0[1] - b[1]);
                pieces.push({
                    kind: 'fn', a, b,
                    at: (s) => {
                        const q = impl.developedArcUVAt(trim, host, [fwd ? s : 1 - s])[0];
                        return [unwrapNear(q[0], a[0] + s * (b[0] - a[0]), h.closed), q[1]];
                    },
                });
                continue;
            }
            if (uc.type === 'developed-arc' || uc.type === 'geodesic-circle') return null;
        }
        pieces.push({
            kind: 'fn', a, b,
            at: (s) => {
                const guess = { u: a[0] + s * (b[0] - a[0]), v: a[1] + s * (b[1] - a[1]) };
                const pr = projectToSurface(h.surf, sampleHalfEdgeAtParameters(he, [s])[0], guess);
                return [unwrapNear(pr.u, guess.u, h.closed), pr.v];
            },
        });
    }
    return { kind: 'path', pieces };
}

/**
 * A loop of a `trimmed-patch` face some of whose half-edges carry a trim
 * curve (ADR-006 addendum): each such half-edge is its trim's pieces, as
 * Béziers in `(u, v)`; any other is read by projection, as `uvLoop` reads
 * every edge.
 */
function trimmedLoop(hes: HalfEdge[], trims: (ParametricTrimCurve | null)[], h: UvHost): Loop2 {
    const n = hes.length;
    const uvs: P2[] = [];
    let prev: { u: number; v: number } | undefined;
    for (let i = 0; i < n; i++) {
        const own = trims[i], before = trims[(i + n - 1) % n];
        let q: P2;
        if (own) q = trimAt(own, 0);
        else if (before) q = trimAt(before, 1);
        else { const pr = projectToSurface(h.surf, originOf(hes[i]), prev); q = [pr.u, pr.v]; }
        uvs.push(q);
        prev = { u: q[0], v: q[1] };
    }
    const pieces: Piece2[] = [];
    for (let i = 0; i < n; i++) {
        const he = hes[i], trim = trims[i];
        const a = uvs[i], b = uvs[(i + 1) % n];
        if (trim) {
            trim.pieces.forEach((p, k) => {
                const pa: P2 = k === 0 ? a : [p.controls[0][0], p.controls[0][1]];
                const pb: P2 = k === trim.pieces.length - 1 ? b : [p.controls[3][0], p.controls[3][1]];
                pieces.push({ kind: 'bez', h: p.controls.map((c, j) => [p.weights[j] * c[0], p.weights[j] * c[1], p.weights[j]] as const), a: pa, b: pb });
            });
            continue;
        }
        if (he.curve.type === 'line') { pieces.push({ kind: 'seg', a, b }); continue; }
        pieces.push({
            kind: 'fn', a, b,
            at: (t) => {
                const guess = { u: a[0] + t * (b[0] - a[0]), v: a[1] + t * (b[1] - a[1]) };
                const pr = projectToSurface(h.surf, sampleHalfEdgeAtParameters(he, [t])[0], guess);
                return [pr.u, pr.v];
            },
        });
    }
    return { kind: 'path', pieces };
}

function readLoops(starts: readonly HalfEdge[], read: (s: HalfEdge) => Loop2 | null): { loops: Loop2[]; unreadable: number } {
    const loops: Loop2[] = [];
    let unreadable = 0;
    for (const s of starts) {
        let l: Loop2 | null = null;
        try { l = read(s); } catch { l = null; }
        if (l) loops.push(l); else unreadable++;
    }
    return { loops, unreadable };
}

/** The rail pair of a `ruled` / `developable-bezier` face at the surface `u`. */
function railsOfFace(face: Face): {
    a: (u: number) => Vector3;
    b: (u: number) => Vector3;
    value: RailPairValue | null;
    closed: boolean;
} | null {
    if (!hasRails(face.surface)) return null;
    const { railA, railB } = face.surface;
    const flip = resolveRailBFlip(railA, railB);
    const { a, b } = railReaders(railA, railB, flip);
    const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
    if (railA.curve.type === 'line' && railB.curve.type === 'line') {
        // Two straight rails (a quad, ADR-003): the fit of a line reads
        // only the first and last samples, so read only those.
        const [a0, a1] = sampleHalfEdgeAtParameters(railA, [0, 1]);
        const [b0, b1] = sampleHalfEdgeAtParameters(railB, flip ? [1, 0] : [0, 1]);
        return { a, b, value: { railA: { type: 'segment', a: a0, b: a1 }, railB: { type: 'segment', a: b0, b: b1 } }, closed };
    }
    const N = 33;
    const us = Array.from({ length: N }, (_, i) => i / (N - 1));
    const aS = sampleHalfEdgeAtParameters(railA, us);
    const bS = sampleHalfEdgeAtParameters(railB, us.map((u) => (flip ? 1 - u : u)));
    let lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of [...aS, ...bS]) { lo = lo.min(p); hi = hi.max(p); }
    const tol = 16 * INCIDENCE_REL * hi.distanceTo(lo);
    const fa = fitRailToSamples(railA.curve, aS, tol);
    const fb = fitRailToSamples(railB.curve, bS, tol);
    return { a, b, value: fa && fb ? { railA: fa, railB: fb } : null, closed };
}

/**
 * `built` (the surface of `value`), holding only its domain and scale until
 * a point, partials or nodes are asked for; then `railPairSurface(value,
 * closed)` again, kept from then on.
 */
function surfaceOnFirstUse(built: SurfaceEval, value: RailPairValue, closedU: boolean): SurfaceEval {
    let real: SurfaceEval | null = null;
    const get = () => (real ??= railPairSurface(value, closedU));
    return {
        u0: built.u0, u1: built.u1, v0: built.v0, v1: built.v1, closedU: built.closedU, scale: built.scale,
        point: (u, v) => get().point(u, v),
        partials: (u, v) => get().partials(u, v),
        nodes: () => get().nodes(),
    };
}

/** A rail pair that is a right circular cylinder or cone (certified by `classifyDevelopment`). */
function quadricOf(rails: RailPairValue, scale: number): QuadricOfRevolution | null {
    const A = rails.railA, B = rails.railB;
    if (A.type !== 'arc' || B.type !== 'arc') return null;
    const c = classifyDevelopmentCached({ railA: { kind: 'arc', arc: A }, railB: { kind: 'arc', arc: B } });
    if (!c.ok) return null;
    let axis = A.normal.clone().normalize();
    let height = B.center.clone().sub(A.center).dot(axis);
    if (height < 0) { axis = axis.negate(); height = -height; }
    if (!(height > INCIDENCE_REL * scale)) return null;
    return { base: A.center.clone(), axis, r0: A.radius, k: (B.radius - A.radius) / height, height };
}

/** Is every sample of the surface within `band` of one plane? */
function flatPlane(surf: SurfaceEval, band: number, bilinear = false): { n: Vector3; d: number } | null {
    const pts: Vector3[] = [];
    const n = 8;
    // Walk the domain's boundary (for a Newell normal), then its interior.
    for (let i = 0; i < n; i++) pts.push(surf.point(i / n, 0));
    for (let i = 0; i < n; i++) pts.push(surf.point(1, i / n));
    for (let i = n; i > 0; i--) pts.push(surf.point(i / n, 1));
    for (let i = n; i > 0; i--) pts.push(surf.point(0, i / n));
    const pl = planeOfPoints(pts);
    if (!pl) return null;
    // About a point `o` of the plane, not `n · p − d`, which rounds past the band far out
    // (a 1 mm wall at 1e5 read as curved); the band no finer than the rounding (ADR-133 D6).
    const o = pts[0].clone().addScaledVector(pl.n, pl.d - pl.n.dot(pts[0]));
    const within = Math.max(band, BOOLEAN_BAND_COORDINATE_REL * Math.max(Math.abs(o.x), Math.abs(o.y), Math.abs(o.z)));
    // A bilinear patch (two straight rails) is affine along each
    // parameter line, so its distance from a plane is too: it is largest
    // at a corner, and the corners stand for the whole grid.
    const step = bilinear ? n : 1;
    for (let i = 0; i <= n; i += step) {
        for (let j = 0; j <= n; j += step) {
            if (Math.abs(pl.n.dot(surf.point(i / n, j / n).clone().sub(o))) > within) return null;
        }
    }
    return pl;
}

function boundsOfNodes(surf: SurfaceEval): Box3 {
    const b: Box3 = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    for (const nd of surf.nodes()) {
        for (let k = 0; k < 3; k++) {
            b.lo[k] = Math.min(b.lo[k], nd.box.lo[k]);
            b.hi[k] = Math.max(b.hi[k], nd.box.hi[k]);
        }
    }
    return b;
}

function boundsOfLoops(face: Face): Box3 {
    const b: Box3 = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    const add = (p: Vector3) => {
        for (let k = 0; k < 3; k++) { b.lo[k] = Math.min(b.lo[k], p.getComponent(k)); b.hi[k] = Math.max(b.hi[k], p.getComponent(k)); }
    };
    for (const start of face.outerLoop ? [face.outerLoop] : []) {
        for (const he of walkLoop(start) ?? []) {
            add(originOf(he));
            const c = he.curve;
            // The swept span, not the whole circle: a near-axis cut of a cylinder leaves an ellipse far longer than the part.
            if (c.type === 'arc' || c.type === 'ellipse') for (const p of Object.values(c.type === 'arc' ? arcBoundingBox(c) : ellipseBoundingBox(c))) add(p);
            else if ('controls' in c) for (const p of c.controls as readonly Vector3[]) add(p);
            else if (c.type !== 'line') for (const p of edgePoints(he, 31)) add(p);
        }
    }
    return b;
}

/** The rail host of a `host-patch` face, or `null`. */
function hostOfPatch(face: Face, faces: ReadonlyMap<string, Face> | undefined): Face | null {
    const s = face.surface;
    if (s.kind !== 'host-patch') return null;
    let host: Face | null | undefined = faces?.get(s.hostFaceId);
    if (!host) {
        for (const start of [face.outerLoop, ...face.innerLoops]) {
            if (!start) continue;
            for (const he of walkLoop(start) ?? []) {
                if (he.curve.type === 'surface-trim' && he.curve.hostFaceId === s.hostFaceId) {
                    host = surfaceTrimHostCache(he.curve);
                    if (host) break;
                }
            }
            if (host) break;
        }
    }
    if (!host || host.id !== s.hostFaceId) return null;
    return hasRails(host.surface) || host.surface.kind === 'trimmed-rail' ? host : null;
}

/** A rail-pair surface: by value when the rails fit, else through the half-edges. */
function railSurfaceOf(face: Face): {
    surf: SurfaceEval;
    rails: { a: (u: number) => Vector3; b: (u: number) => Vector3 };
    value: RailPairValue | null;
    closed: boolean;
} | null {
    if (face.surface.kind === 'trimmed-rail') {
        const value = face.surface.rails;
        const closed = railPairIsClosed(value, INCIDENCE_REL * railPairSurface(value, false).scale);
        const s = railPairSurface(value, closed);
        return { surf: s, rails: railFns(value), value, closed };
    }
    const r = railsOfFace(face);
    if (!r) return null;
    if (r.value) return { surf: railPairSurface(r.value, r.closed), rails: railFns(r.value), value: r.value, closed: r.closed };
    return { surf: sampledRailPairSurface(r.a, r.b, r.closed), rails: { a: r.a, b: r.b }, value: null, closed: r.closed };
}

function railFns(v: RailPairValue): { a: (u: number) => Vector3; b: (u: number) => Vector3 } {
    const s = railPairSurface(v, false);
    return { a: (u) => s.point(u, 0), b: (u) => s.point(u, 1) };
}

// The two flat models are built outside `readFace` so that their
// `uvOfPlanePoint` closures capture only what they read: a closure
// created inside `readFace` shares that call's context with every other
// closure there, and kept the rail surface, the walked loops and the
// curved branches' state alive for as long as the cached model lived.

function planarModel(f: PlaneModel, outer: Loop2, holes: { loops: Loop2[]; unreadable: number }, bounds: Box3): FaceModel {
    return {
        plane: f, surf: null, rails: null, quadric: null, railValue: null,
        uvOfPlanePoint: (p) => toFrame(f, p),
        region: { outer, holes: holes.loops, domain: null, period: null },
        space: 'plane', unreadable: holes.unreadable, bounds,
    };
}

function flatRailModel(
    f: PlaneModel, surf: SurfaceEval, railValue: RailPairValue | null,
    outer: Loop2, holes: { loops: Loop2[]; unreadable: number }, bounds: Box3,
): FaceModel {
    return {
        plane: f, surf, rails: null, quadric: null, railValue,
        uvOfPlanePoint: (p) => {
            const pr = projectToSurface(surf, p, undefined);
            return [pr.u, pr.v];
        },
        region: { outer, holes: holes.loops, domain: null, period: null },
        space: 'plane', unreadable: holes.unreadable, bounds,
    };
}

/**
 * Read a face. A string is the refusal's message.
 * @internal
 */
export function faceModel(face: Face, opts: IntersectCurveFaceOptions): FaceModel | string {
    const m = readFace(face, opts);
    if (typeof m === 'string' || m.plane) return m;
    const s = face.surface;
    m.rulings = s.kind === 'tangent-developable'
        ? rulingPolynomialOfTangentDevelopable(s)
        : m.rails && m.railValue && !m.quadric ? rulingPolynomialOfRails(m.railValue) : null;
    return m;
}

function readFace(face: Face, opts: IntersectCurveFaceOptions): FaceModel | string {
    if (!face.outerLoop) return 'The face has no boundary.';
    const s: FaceSurface = face.surface;

    if (s.kind === 'planar') {
        const outer = walkLoop(face.outerLoop);
        if (!outer) return 'The face boundary does not close.';
        const pts = outer.flatMap((he) => edgePoints(he, 3));
        const pl = planeOfPoints(pts);
        if (!pl) return 'The face boundary spans no plane.';
        const first = outer[0];
        const firstDir = first.curve.type === 'arc' && outer.length === 1
            ? first.curve.refAxis.clone()
            : first.vertex.position.clone().sub(originOf(first));
        // The fit's normal through the first corner (`d` from the origin): a flat face whose curved edges bow off its
        // corners' plane (a cutter's strip under a patch-intersection edge, ABC 00067966) is solved, imprinted and
        // clipped on one plane, the one containment reads (`PointLocation`, through a corner).
        const f = frameOf(pl.n, originOf(first), firstDir.length() > 0 ? firstDir : null);
        const outerLoop = planeLoop(face.outerLoop, f);
        if (!outerLoop) return 'The face boundary cannot be read.';
        const holes = readLoops(face.innerLoops, (st) => planeLoop(st, f));
        return planarModel(f, outerLoop, holes, boundsOfLoops(face));
    }

    if (hasRails(s) || s.kind === 'trimmed-rail') {
        const rs = railSurfaceOf(face);
        if (!rs) return 'The face has no rail pair.';
        const scale = rs.surf.scale;
        // A flat rail pair (an ADR-003 quad) is solved against its plane.
        if (s.kind !== 'trimmed-rail') {
            const bilinear = rs.value?.railA.type === 'segment' && rs.value.railB.type === 'segment';
            const pl = flatPlane(rs.surf, INCIDENCE_REL * scale, bilinear);
            if (pl) {
                const outer = walkLoop(face.outerLoop);
                if (!outer) return 'The face boundary does not close.';
                const first = outer[0];
                const f = frameOf(pl.n, originOf(first), first.vertex.position.clone().sub(originOf(first)));
                f.d = pl.d;
                const outerLoop = planeLoop(face.outerLoop, f);
                if (!outerLoop) return 'The face boundary cannot be read.';
                const holes = readLoops(face.innerLoops, (st) => planeLoop(st, f));
                // ADR-122 D3: the plane answers every query but the
                // reported `(u, v)`, so a rail pair held by value is built
                // again when first evaluated rather than kept with the
                // model (the same function of the same value: the same
                // surface). Kept, it was over half a flat face's entry.
                const surf = rs.value ? surfaceOnFirstUse(rs.surf, rs.value, rs.closed) : rs.surf;
                return flatRailModel(f, surf, rs.value, outerLoop, holes, boundsOfNodes(rs.surf));
            }
        }
        const uvh: UvHost = { surf: rs.surf, host: face, closed: rs.closed };

        // A ruled / developable-bezier face's outer loop IS its domain's
        // boundary; a trimmed-rail face's is not.
        const outer = s.kind === 'trimmed-rail' ? uvLoop(face.outerLoop, uvh) : null;
        if (s.kind === 'trimmed-rail' && !outer) return 'The face boundary cannot be read.';
        const holes = readLoops(face.innerLoops, (st) => uvLoop(st, uvh));
        return {
            plane: null, surf: rs.surf, rails: rs.rails,
            quadric: rs.value ? quadricOf(rs.value, scale) : null, railValue: rs.value,
            uvOfPlanePoint: null,
            region: { outer, holes: holes.loops, domain: { x0: 0, x1: 1, y0: 0, y1: 1 }, period: rs.closed ? 1 : null },
            space: 'uv', unreadable: holes.unreadable, bounds: boundsOfNodes(rs.surf),
        };
    }

    if (s.kind === 'host-patch') {
        const host = hostOfPatch(face, opts.faces);
        if (!host) return 'The face lies on a wall that cannot be found.';
        const rs = railSurfaceOf(host);
        if (!rs) return 'The face lies on a wall that has no rail pair.';
        const uvh: UvHost = { surf: rs.surf, host, closed: rs.closed };
        const outer = uvLoop(face.outerLoop, uvh);
        if (!outer) return 'The face boundary cannot be read.';
        const holes = readLoops(face.innerLoops, (st) => uvLoop(st, uvh));
        const region: Region = {
            outer, holes: holes.loops, domain: { x0: 0, x1: 1, y0: 0, y1: 1 }, period: rs.closed ? 1 : null,
        };
        if (s.offset === 0) {
            return {
                plane: null, surf: rs.surf, rails: rs.rails,
                quadric: rs.value ? quadricOf(rs.value, rs.surf.scale) : null, railValue: rs.value,
                uvOfPlanePoint: null, region, space: 'uv', unreadable: holes.unreadable, bounds: boundsOfNodes(rs.surf),
            };
        }
        // Lifted: a rail pair again when the offset is one (right
        // cylinders and cones, straight rails), else the lifted evaluator.
        const lifted = rs.value ? offsetRailPair(rs.value, s.offset, INCIDENCE_REL * rs.surf.scale) : null;
        if (lifted) {
            const ls = railPairSurface(lifted, rs.closed);
            return {
                plane: null, surf: ls, rails: railFns(lifted), quadric: quadricOf(lifted, ls.scale), railValue: lifted,
                uvOfPlanePoint: null, region, space: 'uv', unreadable: holes.unreadable, bounds: boundsOfNodes(ls),
            };
        }
        const ls = offsetSurface(rs.surf, s.offset);
        return {
            plane: null, surf: ls, rails: null, quadric: null, railValue: null,
            uvOfPlanePoint: null, region, space: 'uv', unreadable: holes.unreadable, bounds: boundsOfNodes(ls),
        };
    }

    // The grid kinds: the outer loop is the domain's boundary. A
    // `trimmed-patch` (ADR-108 K4) is a region of one, its outer loop
    // read in `(u, v)` like a trimmed-rail face's.
    const g = gridOfSurface(s);
    if (!g) return 'The face has no surface to read.';
    const surf: SurfaceEval = gridSurfaceEval(g);
    const uvh: UvHost = { surf, host: face, closed: false };
    const outer = s.kind === 'trimmed-patch' ? uvLoop(face.outerLoop, uvh) : null;
    if (s.kind === 'trimmed-patch' && !outer) return 'The face boundary cannot be read.';
    const holes = readLoops(face.innerLoops, (st) => uvLoop(st, uvh));
    return {
        plane: null, surf, rails: null, quadric: null, railValue: null, uvOfPlanePoint: null, grid: g, gridSurf: surf,
        region: { outer, holes: holes.loops, domain: { x0: surf.u0, x1: surf.u1, y0: surf.v0, y1: surf.v1 }, period: null },
        space: 'uv', unreadable: holes.unreadable, bounds: boundsOfNodes(surf),
    };
}

// ─── Solving ─────────────────────────────────────────────────────────

interface RawPoint {
    s: number;
    point: Vector3;
    uv: [number, number] | null;
    touch: boolean;
    /** The reported `t`, when it is not `tOf(s)` (a ray against a plane is solved unclipped). */
    t?: number;
}

/** How an overlap's stretch is trimmed: exact crossings with a known form, or sampled. */
type RawOverlap =
    | { s0: number; s1: number; kind: 'plane-line' }
    | { s0: number; s1: number; kind: 'plane-circle' }
    | { s0: number; s1: number; kind: 'ruling'; u: number }
    | { s0: number; s1: number; kind: 'sampled' };

interface Solved {
    points: RawPoint[];
    overlaps: RawOverlap[];
    method: CurveFaceMethod;
    certified: boolean;
}

function solvePlane(pc: PreparedCurve, pl: PlaneModel, tol: number): Solved {
    if (pc.ray) {
        // A half-line against the infinite plane: no clipping needed.
        const { origin, dir } = pc.ray;
        const dn = dir.dot(pl.n), h = pl.n.dot(origin) - pl.d;
        if (Math.abs(dn) <= TOLERANCES.curveSurfaceDegenerateRel && Math.abs(h) <= tol) {
            return { points: [], overlaps: [{ s0: 0, s1: 1, kind: 'plane-line' }], method: 'closed-form', certified: true };
        }
        if (Math.abs(dn) <= TOLERANCES.curveSurfaceDegenerateRel) return { points: [], overlaps: [], method: 'closed-form', certified: true };
        const t = -h / dn;
        if (t < -tol) return { points: [], overlaps: [], method: 'closed-form', certified: true };
        const tt = Math.max(0, t);
        return {
            points: [{ s: NaN, point: origin.clone().addScaledVector(dir, tt), uv: null, touch: false, t: tt }],
            overlaps: [], method: 'closed-form', certified: true,
        };
    }
    const r = curvePlaneRoots(pc.eval, pl.n, pl.d, tol);
    if (r.overlap) {
        const kind = pc.line ? 'plane-line' : pc.eval.form.kind === 'arc' ? 'plane-circle' : 'sampled';
        return { points: [], overlaps: [{ s0: 0, s1: 1, kind }], method: 'closed-form', certified: true };
    }
    return {
        points: r.roots.map((x) => ({ s: x.t, point: pc.eval.point(x.t), uv: null, touch: x.touch })),
        overlaps: [], method: 'closed-form', certified: !r.exhausted,
    };
}

function rawFromSolution(p: CurveSurfacePoint): RawPoint {
    return { s: p.t, point: p.point, uv: [p.u, p.v], touch: false };
}

/** Polish a closed-form point on the surface and keep it when it is on both. */
function polish(pc: PreparedCurve, surf: SurfaceEval, s: number, u: number, v: number, tol: number, scale: number): RawPoint | null {
    const r = newtonCurveSurface(pc.eval, surf, s, u, v, scale);
    if (!(r.residual <= tol)) return null;
    return { s: r.t, point: pc.eval.point(r.t), uv: [r.u, r.v], touch: false };
}

function inUnit(x: number): boolean {
    return x >= -PARAM_SLACK && x <= 1 + PARAM_SLACK;
}

function solveQuadric(pc: PreparedCurve, m: FaceModel, tol: number, scale: number): Solved | null {
    const q = m.quadric!, rails = m.railValue!, surf = m.surf!, line = pc.line!;
    const res = lineQuadricRoots(line.O, line.D, q, tol);
    const out: RawPoint[] = [];
    for (const root of res.roots) {
        if (!inUnit(root.t)) continue;
        const P = pc.eval.point(Math.min(1, Math.max(0, root.t)));
        const z = P.clone().sub(q.base).dot(q.axis);
        const v = z / q.height;
        if (!inUnit(v)) continue;
        const A = rails.railA as ArcCurve;
        const bin = new Vector3().crossVectors(A.normal, A.refAxis);
        const rel = P.clone().sub(A.center);
        const u = arcParamOfAngle(A, Math.atan2(rel.dot(bin), rel.dot(A.refAxis)));
        if (u === null) continue;
        const p = polish(pc, surf, Math.min(1, Math.max(0, root.t)), u, Math.min(1, Math.max(0, v)), tol, scale);
        // The quadric's reading of (u, v) did not land on the rail pair:
        // let the ruling equation answer instead.
        if (!p) return null;
        p.touch = root.touch;
        out.push(p);
    }
    const overlaps: RawOverlap[] = [];
    if (res.overlap) {
        const s0 = Math.max(0, res.overlap[0]), s1 = Math.min(1, res.overlap[1]);
        if (s1 > s0) {
            const mid = pc.eval.point((s0 + s1) / 2);
            const pr = projectToSurface(surf, mid, undefined);
            overlaps.push({ s0, s1, kind: 'ruling', u: pr.u });
        }
    }
    return { points: out, overlaps, method: 'closed-form', certified: true };
}

function solveRulingEquation(pc: PreparedCurve, m: FaceModel, tol: number, scale: number): Solved | null {
    const poly = m.rulings ?? null;
    const { a, b } = poly ?? m.rails!;
    // The surface's `v` at the fraction along the ruling (a tangent
    // developable's `v` is `s`, from `s₀` to `s₁`).
    const vOf = poly ? poly.vOf : (w: number) => w;
    const surf = m.surf!;
    const { O, D } = pc.line!;
    const run = (n: number): Solved | null => {
        const res = poly ? lineRulingRoots(O, D, poly, tol) : lineRailPairRoots(O, D, a, b, n, tol);
        if (res.degenerate) return null;
        const pts: RawPoint[] = [];
        const overlaps: RawOverlap[] = [];
        const along = (u: number) => {
            const A = a(u), B = b(u);
            const dd = D.dot(D);
            const sA = A.sub(O).dot(D) / dd, sB = B.sub(O).dot(D) / dd;
            const s0 = Math.max(0, Math.min(sA, sB)), s1 = Math.min(1, Math.max(sA, sB));
            if (s1 > s0 && !overlaps.some((o) => o.kind === 'ruling' && Math.abs(o.u - u) <= TOLERANCES.curveSurfaceAgreementRel)) {
                overlaps.push({ s0, s1, kind: 'ruling', u });
            }
        };
        for (const mt of res.meets) {
            if (!inUnit(mt.u)) continue;
            const A = a(mt.u), W = b(mt.u).sub(A);
            const rr = A.clone().sub(O);
            const dd = D.dot(D), dw = D.dot(W), ww = W.dot(W);
            const det = dd * ww - dw * dw;
            if (!(det > TOLERANCES.ruledIntersectionParallelSinSq * dd * ww)) {
                // Parallel to the ruling: on it, or nowhere.
                if (rr.clone().cross(D).length() / Math.sqrt(dd) <= tol) along(mt.u);
                continue;
            }
            const s = (ww * D.dot(rr) - dw * W.dot(rr)) / det;
            const v = (dw * D.dot(rr) - dd * W.dot(rr)) / det;
            if (!inUnit(s) || !inUnit(v)) continue;
            const p = polish(pc, surf, Math.min(1, Math.max(0, s)), mt.u, vOf(Math.min(1, Math.max(0, v))), tol, scale);
            if (!p) continue;
            p.touch = mt.touch;
            pts.push(p);
        }
        for (const u of res.alongRuling) along(u);
        // One point per place (a closed band's seam is u = 0 and u = 1).
        const kept: RawPoint[] = [];
        for (const p of pts.sort((x, y) => x.s - y.s)) {
            if (kept.some((k) => k.point.distanceTo(p.point) <= TOLERANCES.curveSurfacePointMergeRel * scale)) continue;
            if (overlaps.some((o) => p.s >= o.s0 - PARAM_SLACK && p.s <= o.s1 + PARAM_SLACK)) continue;
            kept.push(p);
        }
        return {
            points: kept, overlaps, method: 'ruling-equation',
            certified: !('exhausted' in res && res.exhausted),
        };
    };
    // In closed form the roots are all found at once.
    if (poly) return run(0);
    let prev = run(64);
    if (!prev) return null;
    for (const n of [128, 256, 512]) {
        const cur = run(n);
        if (!cur) return null;
        const agree = cur.points.length === prev.points.length && cur.overlaps.length === prev.overlaps.length
            && cur.points.every((p) => prev!.points.some((q) => q.point.distanceTo(p.point) <= TOLERANCES.curveSurfaceAgreementRel * scale));
        prev = cur;
        if (agree) return cur;
    }
    return { ...prev, certified: false };
}

function solveGeneric(pc: PreparedCurve, surf: SurfaceEval, tol: number): Solved {
    const g = genericCurveSurface(pc.eval, surf, tol);
    return {
        points: g.points.map(rawFromSolution),
        overlaps: g.overlaps.map(([s0, s1]) => ({ s0, s1, kind: 'sampled' as const })),
        method: 'subdivision',
        certified: g.certified,
    };
}

// ─── Trim ────────────────────────────────────────────────────────────

/** Is a 3D point (on the surface, at `uv` when known) inside the trimmed face? */
function insideAt(m: FaceModel, p: Vector3, uv: [number, number] | null): boolean {
    if (m.space === 'plane') {
        const q = toFrame(m.plane!, p);
        return regionContains(m.region, q[0], q[1]);
    }
    const w = uv ?? (() => { const pr = projectToSurface(m.surf!, p, undefined); return [pr.u, pr.v] as [number, number]; })();
    return regionContains(m.region, w[0], w[1]);
}

/**
 * Cut `[s0, s1]` at `cuts` (plus sampled changes of `inside` when the cut
 * set is not exact), and classify each piece by its midpoint.
 * @internal
 */
export function splitStretch(
    s0: number, s1: number, cuts: number[] | null, insideOf: (s: number) => boolean,
): Array<{ s0: number; s1: number; inside: boolean }> {
    // Each finer resolution's bisections retrace the coarser one's, so
    // reads are kept by parameter (`insideOf` is a function of `s`).
    const seen = new Map<number, boolean>();
    const inside = (s: number): boolean => {
        let c = seen.get(s);
        if (c === undefined) { c = insideOf(s); seen.set(s, c); }
        return c;
    };
    let pts: number[];
    if (cuts) pts = cuts.filter((c) => c > s0 && c < s1);
    else {
        // Sampled at two agreeing resolutions, each change bisected.
        const run = (n: number) => {
            const out: number[] = [];
            let prev = inside(s0);
            for (let i = 1; i <= n; i++) {
                const s = s0 + ((s1 - s0) * i) / n;
                const c = inside(s);
                if (c !== prev) {
                    let lo = s0 + ((s1 - s0) * (i - 1)) / n, hi = s;
                    for (let k = 0; k < 60; k++) {
                        const mid = (lo + hi) / 2;
                        if (inside(mid) === prev) lo = mid; else hi = mid;
                    }
                    out.push(hi);
                }
                prev = c;
            }
            return out;
        };
        let n = 32;
        pts = run(n);
        for (let k = 0; k < 3; k++) {
            n *= 2;
            const next = run(n);
            const same = next.length === pts.length;
            pts = next;
            if (same) break;
        }
    }
    // A piece is classified by its midpoint, unless the points a quarter
    // of the way in from each end agree with each other and not with it:
    // then the midpoint is where the curve only touches the boundary (a
    // tangency whose two crossings lie closer than any cut or sample can
    // part, OCCT boptuc_simple X8: a box's side tangent to a cylinder to
    // 1e-13, the touch halfway between two crossings of the section).
    const classify = (a: number, b: number): boolean => {
        const mid = inside((a + b) / 2);
        const q1 = inside(a + (b - a) / 4);
        return q1 !== mid && inside(a + (3 * (b - a)) / 4) === q1 ? q1 : mid;
    };
    const ends = [s0, ...pts.sort((x, y) => x - y), s1];
    const out: Array<{ s0: number; s1: number; inside: boolean }> = [];
    for (let i = 0; i + 1 < ends.length; i++) {
        if (!(ends[i + 1] > ends[i])) continue;
        const inn = classify(ends[i], ends[i + 1]);
        const last = out[out.length - 1];
        if (last && last.inside === inn) last.s1 = ends[i + 1];
        else out.push({ s0: ends[i], s1: ends[i + 1], inside: inn });
    }
    return out;
}

function trimOverlap(o: RawOverlap, pc: PreparedCurve, m: FaceModel): Array<{ s0: number; s1: number; inside: boolean }> {
    const curve = pc.eval;
    const inside = (s: number) => insideAt(m, curve.point(s), null);
    if (o.kind === 'plane-line' && m.space === 'plane') {
        const f = m.plane!;
        const p0 = toFrame(f, curve.point(0)), p1 = toFrame(f, curve.point(1));
        const cuts = regionLineCrossings(m.region, p0, [p1[0] - p0[0], p1[1] - p0[1]], o.s0, o.s1);
        return splitStretch(o.s0, o.s1, cuts, inside);
    }
    if (o.kind === 'plane-circle' && m.space === 'plane' && curve.form.kind === 'arc') {
        const f = m.plane!, arc = curve.form.arc;
        const bin = new Vector3().crossVectors(arc.normal, arc.refAxis);
        const pts = regionCircleCrossings(m.region, toFrame(f, arc.center), arc.radius);
        const cuts: number[] = [];
        for (const q of pts) {
            const P = f.origin.clone().addScaledVector(f.e1, q[0]).addScaledVector(f.e2, q[1]).sub(arc.center);
            const t = arcParamOfAngle(arc, Math.atan2(P.dot(bin), P.dot(arc.refAxis)));
            if (t !== null) cuts.push(t);
        }
        return splitStretch(o.s0, o.s1, cuts, inside);
    }
    if (o.kind === 'ruling' && m.space === 'uv') {
        // The stretch is the ruling u = const; its v runs with s.
        const surf = m.surf!;
        const vAt = (s: number) => projectToSurface(surf, curve.point(s), { u: o.u, v: 0.5 }).v;
        const va = vAt(o.s0), vb = vAt(o.s1);
        const lam = regionLineCrossings(m.region, [o.u, va], [0, vb - va], 0, 1);
        const cuts = lam.map((l) => o.s0 + l * (o.s1 - o.s0));
        const insideUV = (s: number) => {
            const v = va + ((s - o.s0) / (o.s1 - o.s0)) * (vb - va);
            return regionContains(m.region, o.u, v);
        };
        return splitStretch(o.s0, o.s1, cuts, insideUV);
    }
    return splitStretch(o.s0, o.s1, null, inside);
}

// ─── The entry point ─────────────────────────────────────────────────

/**
 * Where `curve` meets `face` (ADR-108 K2). See the module doc for the
 * curve and face kinds, the `(u, v)` each face reports, the solvers, the
 * tolerance, and the two refusals. `held`: the face's model, read
 * already by a caller that holds the face still.
 * @internal
 */
export function intersectCurveFace(
    curve: CurveFaceInput, face: Face, opts: IntersectCurveFaceOptions = {}, held?: FaceModel, memo?: CurveSolveMemo,
): CurveFaceIntersection {
    // The face's reading does not depend on the curve: kept per face while
    // the face reads the same (`FaceModelCache.ts`).
    const model = held ?? cachedFaceModel(face, opts, faceModel);
    if (typeof model === 'string') return { kind: 'refused', reason: 'surface-unresolved', message: model };
    const pc = prepareCurve(curve, () => model.bounds);
    if (typeof pc === 'string') return { kind: 'refused', reason: 'degenerate-curve', message: pc };

    const surfScale = model.surf ? model.surf.scale : boxDiag(model.bounds);
    const scale = Math.max(pc.eval.scale, surfScale, TINY);
    const tol = opts.tol ?? INCIDENCE_REL * scale;

    let solved: Solved | null = null;
    if (model.plane) solved = solvePlane(pc, model.plane, tol);
    else if (pc.line && model.quadric) solved = solveQuadric(pc, model, tol, scale);
    if (!solved && pc.line && (model.rails || model.rulings)) solved = solveRulingEquation(pc, model, tol, scale);
    if (!solved) {
        // The same curve, segment and band against the same surface: the same answer (`memo`).
        const kept = memo && model.gridSurf ? memo.get(model.gridSurf) : undefined;
        const start = pc.eval.point(0), end = pc.eval.point(1);
        if (kept && kept.tol === tol && kept.start.equals(start) && kept.end.equals(end)) solved = kept.solved as Solved;
        else {
            solved = solveGeneric(pc, model.surf!, tol);
            if (memo && model.gridSurf) memo.set(model.gridSurf, { tol, start, end, solved });
        }
    }

    // Finish the points: reported t, (u, v), tangency, inside.
    const points: CurveFacePierce[] = [];
    for (const rp of solved.points) {
        // A point inside a stretch of overlap is that stretch's, not a pierce.
        if (solved.overlaps.some((o) => rp.s >= o.s0 - PARAM_SLACK && rp.s <= o.s1 + PARAM_SLACK)) continue;
        const t = rp.t !== undefined ? rp.t : pc.tOf(rp.s);
        const uv = rp.uv ?? model.uvOfPlanePoint!(rp.point);
        let sin: number;
        if (model.plane) {
            const d = pc.ray ? pc.ray.dir : pc.eval.deriv(rp.s);
            sin = Math.abs(d.dot(model.plane.n)) / (d.length() || 1);
        } else {
            sin = crossingSin(pc.eval, model.surf!, rp.s, uv[0], uv[1]);
        }
        points.push({
            point: rp.point.clone(), t, u: uv[0], v: uv[1],
            tangent: rp.touch || sin <= CURVE_SURFACE_TANGENT_SIN,
            inside: insideAt(model, rp.point, model.space === 'uv' ? uv : null),
        });
    }
    points.sort((p, q) => p.t - q.t);

    const overlaps: CurveFaceOverlap[] = [];
    for (const o of solved.overlaps) {
        for (const piece of trimOverlap(o, pc, model)) {
            let t0 = pc.tOf(piece.s0), t1 = pc.tOf(piece.s1);
            // A ray in the plane runs on past the face's box.
            if (pc.ray && model.plane && piece.s1 >= 1) t1 = Infinity;
            if (t1 < t0) [t0, t1] = [t1, t0];
            overlaps.push({ t0, t1, inside: piece.inside });
        }
    }
    overlaps.sort((p, q) => p.t0 - q.t0);
    return {
        kind: 'intersection', points, overlaps, method: solved.method, certified: solved.certified,
        unreadableLoops: model.unreadable,
    };
}
