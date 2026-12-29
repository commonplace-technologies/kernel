/**
 * ADR-101 Phase 6 — what a face asks of a vertex on it, beyond flat
 * faces with straight edges.
 *
 * The plane-move solve (`PlaneResolve.ts`) keeps each vertex on its
 * incident faces by solving `nᵢ · w = rᵢ`. Two more kinds of face fit
 * that form exactly:
 *
 *  - **A flat face with arc edges.** It is still one plane; its arcs ride
 *    it. One equation, as before.
 *  - **A right circular cylinder or cone** (a ruled face between two
 *    coaxial arcs). Its offset at distance `r` is the coaxial cylinder or
 *    cone with the same rulings, so a vertex stays on it exactly when it
 *    moves `r` along the surface normal `N` there plus any amount along
 *    the ruling through it. That is two equations: `N · w = r` and
 *    `τ · w = 0`, with `τ` the direction round the axis.
 *
 *  - **A cone's tip** (ADR-028 R4 slice 6: a `trimmed-rail` pole face, a
 *    rim arc and the apex on its axis). Away from the apex it is the
 *    cone above. Its apex stays on the axis and moves along it, at the
 *    rate that keeps it the apex of the offset cone: three equations.
 *  - **A piece of a sphere or torus** (ADR-028 R4 slice 6: a
 *    `rational-bezier-bicubic-patch` whose every point is one distance
 *    from a circle, or from a point; what a circle arc profile edge
 *    revolves to). Its offset at `r` is the sphere or torus about the same
 *    circle with its radius changed by `r`, and a point on it reaches
 *    that by moving `r` along its normal and nowhere else: three
 *    equations, `N · w = r` and two tangent directions held. The patch's
 *    net moves linearly with `r` too: each control moves away from the
 *    control of the center circle in its row
 *    ({@link tubeSurfaceAt}).
 *
 *  - **A held elliptic cylinder** (a ruled face between two ellipses,
 *    one the other moved along the rulings: a hole drawn as an ellipse
 *    and pushed). It is read only while it holds still, as it does when a
 *    face beside it moves: a vertex on it stays on its ruling, two
 *    equations `τᵢ · w = 0` with `τᵢ` square to the rulings. Its own
 *    offset is not an elliptic cylinder (the curve parallel to an ellipse
 *    is not one), so it is not moved.
 *
 * Any other curved face has no such form and is refused: a Bézier or
 * ellipse swept round an axis has an offset that is not a patch of its
 * kind.
 *
 * An arc edge whose ends move must stay an arc. It does in two cases,
 * both linear in the gesture parameter: its ends move as one (the arc
 * translates), or they move along its axis and its radii by common
 * amounts (the arc stays coaxial and its radius changes). The second
 * case is also the concentric one, a meridian arc of a sphere or torus
 * whose radius changes about its fixed center.
 */
import { setEdgeCurve } from './RadialRingCore';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { isArc, type ArcCurve, type EllipseCurve } from './EdgeCurve';
import { ellipseOnCone, ellipseOnCylinder, ellipticWallOf } from './PlaneResolveEllipse';
import { selfLoopArcForward, tessellateHalfEdge } from './EdgeTessellation';
import { arcTangentAt, pointOnArc } from '../math/ArcMath';
import { ellipseTangentAt, nearestPointOnEllipse, pointOnEllipse } from '../math/EllipseMath';
import { planarCurvedBoundary } from './OffsetFaceBoundary';
import { TOLERANCES } from '../math/KernelTolerances';
import { patchPoleSide, pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { patchMidNormal, reversePatchU } from './PatchNetOps';
export { reversePatchU };
import { roundedFacePlane } from './FaceFlatness';
import { railIsPoint } from '../math/RailPairSurface';
import type { CornerPath } from './PlaneResolvePaths';
import { arcAnglesFrom } from './PlaneResolveLimits';
import type { FaceSurface, RationalBezierBicubicPatchFaceSurface } from './FaceSurface';
import { poleFaceSurface } from './RevolvePoleFaces';
import { deviationOf } from './RenderDeviation';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { hypot2 } from '../math/hypot';
import { newellVector } from '../math/PlanarPolygon';

/** Two unit directions closer than this (`1 − |cos|`) are one direction. */
const SAME_DIRECTION = TOLERANCES.planeResolveAgreement;
/** Two rates closer than this are the same rate. */
const SAME_RATE = TOLERANCES.planeResolveAgreement;
/** Geometry this far off a circle or an axis, relative to its size, is on it. */
const ON_SURFACE = TOLERANCES.facePlanarity;
/**
 * A patch sample this far (relative to the patch's size) off the sphere or
 * torus it is read as is not on it. A revolved patch is exact to rounding.
 */
const ON_TUBE = TOLERANCES.derivedFollowRel;

/**
 * How a face constrains a vertex on it.
 * @internal
 */
export type FaceFrame =
    | { kind: 'plane'; normal: Vector3 }
    | {
        kind: 'cone';
        /** Unit axis direction. */
        axis: Vector3;
        /** A point on the axis (the center of rail A). */
        base: Vector3;
        /** The radius at `base`. */
        radius: number;
        /** Radius gained per unit traveled along `axis` (0 on a cylinder). */
        slope: number;
        /** +1 when the face's front is the side away from the axis, −1 when it faces the axis. */
        front: 1 | -1;
    }
    | {
        /**
         * A held elliptic cylinder: `rail` moved along `generator` (unit,
         * the rulings' direction) sweeps it. Read only to hold still.
         */
        kind: 'prism';
        generator: Vector3;
        rail: EllipseCurve;
    }
    | {
        /**
         * A piece of a sphere (`ring` 0) or a torus: every point `radius`
         * from the circle of radius `ring` about `axis` through `center`.
         */
        kind: 'tube';
        /** Unit axis direction. */
        axis: Vector3;
        /** The center of the circle of centers (the sphere's center). */
        center: Vector3;
        /** The radius of the circle of centers; 0 for a sphere. */
        ring: number;
        /** The distance of every point from that circle. */
        radius: number;
        /** +1 when the face's front is the side away from the circle of centers. */
        front: 1 | -1;
        /** The patch as read. */
        surface: RationalBezierBicubicPatchFaceSurface;
        /** How each control moves per unit of offset along the front normal. */
        controlRates: readonly Vector3[];
    };

/**
 * One plane through a vertex: its unit normal and how fast it moves along it.
 * @internal
 */
export interface FramePlane {
    normal: Vector3;
    rate: number;
}

const originOf = (he: HalfEdge): Vertex => he.twin!.vertex;

/** Does `he` walk its arc in the direction of increasing parameter? */
function walksArcForward(he: HalfEdge, arc: ArcCurve): boolean {
    const origin = originOf(he);
    if (origin === he.vertex) return selfLoopArcForward(he);
    const p0 = pointOnArc(arc, 0);
    return p0.distanceToSquared(origin.position) <= p0.distanceToSquared(he.vertex.position);
}

/**
 * Plane curves an edge of a flat face may be besides lines and arcs. The
 * face is still its plane; such an edge holds it only while its ends stay
 * put (`planArcs` refuses a move of either end).
 */
const FREE_PLANE_CURVES: ReadonlySet<string> = new Set([
    'ellipse', 'bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general',
    'surface-trim', 'surface-intersection', 'patch-intersection', 'trim-rim',
]);

/**
 * Is `he` a free plane curve ({@link FREE_PLANE_CURVES})?
 * @internal
 */
export function isFreePlaneCurve(he: HalfEdge): boolean {
    return !!he.curve && FREE_PLANE_CURVES.has(he.curve.type);
}

/** The flat-face reading: one plane, edges straight, arcs or free plane curves in it. */
function planeFrame(mesh: HalfEdgeMesh, face: Face): FaceFrame | null {
    if (face.surface.kind !== 'planar' && face.surface.kind !== 'ruled') return null;
    let hasArc = false;
    const free: HalfEdge[] = [];
    for (const he of mesh.getFaceHalfEdges(face, 'all')) {
        if (!he.curve || he.curve.type === 'line') continue;
        // A flat face tagged `ruled` (a pushed box's top) is still its plane: the check below holds the curves to it.
        if (isFreePlaneCurve(he)) { free.push(he); continue; }
        if (!isArc(he.curve)) return null;
        hasArc = true;
    }
    if (free.length > 0) {
        // A flat face whose holes or outline include an ellipse or a
        // Bézier (an imported slot): its plane, every edge checked in it.
        const flat = planarCurvedBoundary(mesh, face, true);
        if (!flat || !(flat.normal.lengthSq() > 0)) return null;
        const normal = flat.normal.clone().normalize();
        const tol = planarityBand(scaleFor(flat.points), getPlanarityRel());
        const ref = flat.points[0];
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (isArc(he.curve) && 1 - Math.abs(he.curve.normal.dot(normal)) > SAME_DIRECTION) return null;
            if (!isFreePlaneCurve(he)) continue;
            for (const p of tessellateHalfEdge(he, deviationOf(he), mesh)) {
                if (Math.abs(p.clone().sub(ref).dot(normal)) > tol) return null;
            }
        }
        return { kind: 'plane', normal };
    }
    if (!hasArc) {
        const outer = mesh.getFaceVertices(face, 'outer');
        if (outer.length < 3) return null;
        if (!mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)) {
            const own = roundedFacePlane(mesh, face); // corners off it by rounding only
            return own && { kind: 'plane', normal: own.n };
        }
        const n = mesh.computePathNormal(outer);
        return n.lengthSq() > 0 ? { kind: 'plane', normal: n.normalize() } : null;
    }
    const flat = planarCurvedBoundary(mesh, face, true);
    if (!flat || !(flat.normal.lengthSq() > 0)) return null;
    const normal = flat.normal.clone().normalize();
    // Arcs on holes and embedded wires are not in the outer boundary: each
    // must lie in the plane too. An arc is exact, so its center is held to
    // the plane as a point on a surface is, not to the sampled outline's
    // planarity band: a short drafted wall between two circles (ABC
    // 00061028: 3e-4 high, radius 0.014) is within that band of a plane.
    const ref = flat.points[0];
    for (const he of mesh.getFaceHalfEdges(face, 'all')) {
        if (!isArc(he.curve)) continue;
        if (1 - Math.abs(he.curve.normal.dot(normal)) > SAME_DIRECTION) return null;
        if (Math.abs(he.curve.center.clone().sub(ref).dot(normal)) > ON_SURFACE * Math.max(he.curve.radius, scaleFor(flat.points))) return null;
    }
    return { kind: 'plane', normal };
}

/**
 * The circle of the round cylinder an ellipse rail `he` lies on, about the
 * line of the face's rulings through the ellipse's center (an ellipse
 * centered on a cylinder's axis is a plane section of it); `null` when the
 * ellipse is not on such a cylinder.
 */
function cylinderCircleOf(mesh: HalfEdgeMesh, face: Face, he: HalfEdge): ArcCurve | null {
    const e = he.curve;
    if (e.type !== 'ellipse') return null;
    const ruling = mesh.getFaceHalfEdges(face, 'all').find((x) => x !== he && x.curve.type === 'line' && originOf(x) !== x.vertex);
    if (!ruling) return null;
    const axis = ruling.vertex.position.clone().sub(originOf(ruling).position);
    if (!(axis.lengthSq() > 0)) return null;
    axis.normalize();
    const d = pointOnEllipse(e, 0).sub(e.center);
    const radius = d.addScaledVector(axis, -d.dot(axis)).length();
    if (!(radius > 0)) return null;
    const circle: ArcCurve = { type: 'arc', center: e.center.clone(), normal: axis, radius, startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: d.normalize() };
    return ellipseOnCylinder(e, circle);
}

/**
 * The direction rail `he` leaves its start in, as the face walks it; `a`
 * is its arc (or, for an ellipse, the circle standing in for it).
 */
function travelAtStart(he: HalfEdge, a: ArcCurve): Vector3 {
    const e = he.curve;
    if (e.type !== 'ellipse') return walksArcForward(he, a) ? arcTangentAt(a, 0) : arcTangentAt(a, 1).negate();
    const origin = originOf(he);
    const p0 = pointOnEllipse(e, 0);
    const forward = origin === he.vertex
        ? selfLoopArcForward(he)
        : p0.distanceToSquared(origin.position) <= p0.distanceToSquared(he.vertex.position);
    return forward ? ellipseTangentAt(e, 0) : ellipseTangentAt(e, 1).negate();
}

/**
 * The two edges `face` is ruled between: its own rails; or, of a wall a
 * Boolean cut out of a turn (`trimmed-rail`), the two arcs of its outline,
 * where they and the circles it lies on are of one cylinder or cone and
 * two straight sides join them. `null` for any other face.
 * @internal
 */
export function railsOf(mesh: HalfEdgeMesh, face: Face): { railA: HalfEdge; railB: HalfEdge } | null {
    const s = face.surface;
    if (s.kind === 'ruled') return s;
    if (s.kind !== 'trimmed-rail') return null;
    const { railA: from, railB: to } = s.rails;
    if (from.type !== 'arc' || to.type !== 'arc') return null;
    const loop = mesh.getFaceHalfEdges(face, 'outer'), rims = loop.filter((h) => isArc(h.curve));
    if (loop.length !== 4 || rims.length !== 2 || rims[0].next === rims[1] || rims[1].next === rims[0]) return null;
    const axis = from.normal.clone().normalize();
    const height = to.center.clone().sub(from.center).dot(axis), size = Math.max(from.radius, to.radius, Math.abs(height));
    if (!(Math.abs(height) > ON_SURFACE * size)) return null;
    const onIt = (c: ArcCurve): boolean => {
        const off = c.center.clone().sub(from.center), z = off.dot(axis);
        return 1 - Math.abs(c.normal.dot(axis)) <= SAME_DIRECTION && off.addScaledVector(axis, -z).length() <= ON_SURFACE * size
            && Math.abs(from.radius + (to.radius - from.radius) * z / height - c.radius) <= ON_SURFACE * size;
    };
    return [to, ...rims.map((h) => h.curve as ArcCurve)].every(onIt) ? { railA: rims[0], railB: rims[1] } : null;
}

/**
 * The surface a cone or cylinder wall held by value (`trimmed-rail`) has
 * once its boundary is moved to `t`: its own at `t = 0`, and where it holds
 * its surface and the arcs stay within the rails; else ruled between the two
 * arcs, or a cone's tip. Asked before the move, while the boundary is on
 * that surface.
 * @internal
 */
export function movedWallSurface(mesh: HalfEdgeMesh, face: Face, held: boolean): (t: number) => FaceSurface {
    const original = face.surface, rails = railsOf(mesh, face);
    if (!rails) return (t) => (t === 0 ? original : poleFaceSurface(mesh, face) ?? original);
    const within = (h: HalfEdge): boolean => {
        if (original.kind !== 'trimmed-rail' || h.curve.type !== 'arc') return false;
        const from = (original.rails.railA as ArcCurve).center, along = (original.rails.railB as ArcCurve).center.clone().sub(from);
        const at = h.curve.center.clone().sub(from).dot(along) / along.lengthSq();
        return at >= 0 && at <= 1;
    };
    return (t) => (t === 0 || (held && within(rails.railA) && within(rails.railB)) ? original : { kind: 'ruled', railA: rails.railA, railB: rails.railB });
}

/** The right cylinder / cone reading: a ruled quad between two coaxial arcs. */
function coneFrame(mesh: HalfEdgeMesh, face: Face): FaceFrame | null {
    if (face.innerLoops.length > 0) return null;
    const rails = railsOf(mesh, face);
    if (!rails) return null;
    // A cylinder cut slant at one end has an ellipse for that rail (ABC
    // 00067046): read the arc as rail A, the ellipse checked on its cylinder.
    const [railA, railB] = rails.railA.curve.type === 'ellipse' ? [rails.railB, rails.railA] : [rails.railA, rails.railB];
    if (railA.face !== face || railB.face !== face || !railA.twin || !railB.twin) return null;
    // Both rails ellipses (a hole square through a tilted plate): rail A
    // stands in as the circle of the cylinder its rulings run along.
    const a = railA.curve.type === 'ellipse' ? cylinderCircleOf(mesh, face, railA) : railA.curve;
    if (!a) return null;
    const b = railB.curve.type === 'ellipse' ? ellipseOnCylinder(railB.curve, a) ?? ellipseOnCone(railB.curve, a, railB.vertex.position) : railB.curve;
    if (!isArc(a) || !b || !isArc(b)) return null;
    const loop = mesh.getFaceHalfEdges(face, 'all');
    if (loop.length !== 4) return null;
    const rulings = loop.filter((he) => he !== railA && he !== railB);
    if (rulings.length !== 2 || rulings.some((he) => !he.twin || (he.curve && he.curve.type !== 'line'))) return null;

    if (1 - Math.abs(a.normal.dot(b.normal)) > SAME_DIRECTION) return null;
    const axis = a.normal.clone().normalize();
    const between = b.center.clone().sub(a.center);
    const height = between.dot(axis);
    const size = Math.max(a.radius, b.radius, Math.abs(height));
    if (between.addScaledVector(axis, -height).length() > ON_SURFACE * size) return null;
    // Two arcs in one plane bound a flat ring, not a cylinder or cone.
    if (!(Math.abs(height) > ON_SURFACE * size)) return null;
    // Radii apart by rounding alone (an imported cylinder's rims, each built from its own numbers) are one radius.
    const slope = Math.abs(b.radius - a.radius) <= UNIT_ZERO * size ? 0 : (b.radius - a.radius) / height;

    const radial = (p: Vector3, center: Vector3): Vector3 | null => {
        const d = p.clone().sub(center);
        d.addScaledVector(axis, -d.dot(axis));
        return d.lengthSq() > 0 ? d.normalize() : null;
    };
    // Each ruling lies in a plane through the axis (else the face twists).
    for (const he of rulings) {
        const ends = [originOf(he), he.vertex];
        const onA = ends.find((v) => v === railA.vertex || v === originOf(railA));
        const onB = ends.find((v) => v !== onA);
        if (!onA || !onB) return null;
        const ra = radial(onA.position, a.center);
        const rb = radial(onB.position, b.center);
        if (!ra || !rb || 1 - ra.dot(rb) > SAME_DIRECTION) return null;
    }

    // Which side is the front: along rail A as the face walks it, the
    // face lies to the left, toward rail B.
    const start = originOf(railA).position;
    const r0 = radial(start, a.center);
    if (!r0) return null;
    const travel = travelAtStart(railA, a);
    const towardB = axis.clone().addScaledVector(r0, slope).multiplyScalar(Math.sign(height));
    const frontNormal = new Vector3().crossVectors(travel, towardB);
    const outward = r0.clone().addScaledVector(axis, -slope);
    const side = frontNormal.dot(outward);
    if (side === 0) return null;
    return { kind: 'cone', axis, base: a.center.clone(), radius: a.radius, slope, front: side > 0 ? 1 : -1 };
}

/** The held elliptic cylinder reading ({@link ellipticWallOf}). */
function prismFrame(mesh: HalfEdgeMesh, face: Face): FaceFrame | null {
    const wall = ellipticWallOf(mesh, face);
    return wall ? { kind: 'prism', generator: wall.generator, rail: wall.rail } : null;
}

/**
 * How `face` constrains its vertices, or `null` when it is neither flat
 * (edges straight or arcs) nor a right circular cylinder or cone.
 * @internal
 */
export function faceFrame(mesh: HalfEdgeMesh, face: Face): FaceFrame | null {
    return planeFrame(mesh, face) ?? coneFrame(mesh, face) ?? coneTipFrame(mesh, face) ?? tubeFrame(mesh, face) ?? prismFrame(mesh, face);
}

/**
 * The Newell normal of a face's outer loop, its curved edges sampled: the
 * way the face looks (unnormalized).
 */
function loopNormal(mesh: HalfEdgeMesh, face: Face): Vector3 {
    const pts: Vector3[] = [];
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        const run = tessellateHalfEdge(he, deviationOf(he), mesh);
        // Each run ends at `he.vertex`; the next starts there.
        for (let k = 1; k < run.length; k++) pts.push(run[k]);
    }
    return newellVector(pts);
}

/**
 * ADR-028 R4 slice 6 — the cone reading of a cone's tip: a `trimmed-rail`
 * pole face (one rail a point), bounded by one arc and two straight sides
 * that meet at the apex, which lies on the arc's axis.
 */
function coneTipFrame(mesh: HalfEdgeMesh, face: Face): FaceFrame | null {
    const s = face.surface;
    if (s.kind !== 'trimmed-rail' || face.innerLoops.length > 0) return null;
    if (!railIsPoint(s.rails.railA) && !railIsPoint(s.rails.railB)) return null;
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (loop.length !== 3) return null;
    const rims = loop.filter((he) => isArc(he.curve));
    if (rims.length !== 1 || loop.some((he) => !he.twin || (!isArc(he.curve) && he.curve.type !== 'line'))) return null;
    const rim = rims[0];
    const a = rim.curve as ArcCurve;
    const apex = rim.next!.vertex.position;
    const axis = a.normal.clone().normalize();
    const between = apex.clone().sub(a.center);
    const height = between.dot(axis);
    const size = Math.max(a.radius, Math.abs(height));
    if (between.addScaledVector(axis, -height).length() > ON_SURFACE * size) return null;
    if (!(Math.abs(height) > ON_SURFACE * size)) return null; // a flat sector
    const slope = -a.radius / height;
    const mid = pointOnArc(a, 0.5).sub(a.center);
    mid.addScaledVector(axis, -mid.dot(axis));
    if (!(mid.lengthSq() > 0)) return null;
    const outward = mid.normalize().addScaledVector(axis, -slope);
    const side = loopNormal(mesh, face).dot(outward);
    if (side === 0) return null;
    return { kind: 'cone', axis, base: a.center.clone(), radius: a.radius, slope, front: side > 0 ? 1 : -1 };
}

/** The center, unit normal and radius of the circle through three points; `null` when they are on a line. */
function circleThrough(a: Vector3, b: Vector3, c: Vector3): { center: Vector3; normal: Vector3; radius: number } | null {
    const ab = b.clone().sub(a);
    const ac = c.clone().sub(a);
    const n = new Vector3().crossVectors(ab, ac);
    const nn = n.lengthSq();
    if (!(nn > 0)) return null;
    // a + (|ac|² (n × ab) + |ab|² (ac × n)) / (2 |n|²)
    const center = a.clone()
        .addScaledVector(new Vector3().crossVectors(n, ab), ac.lengthSq() / (2 * nn))
        .addScaledVector(new Vector3().crossVectors(ac, n), ab.lengthSq() / (2 * nn));
    return { center, normal: n.normalize(), radius: center.distanceTo(a) };
}

/** The point of the circle of centers nearest `p`; `null` on the axis of a torus. */
function nearestCenter(frame: Extract<FaceFrame, { kind: 'tube' }>, p: Vector3): Vector3 | null {
    if (frame.ring === 0) return frame.center.clone();
    const d = p.clone().sub(frame.center);
    d.addScaledVector(frame.axis, -d.dot(frame.axis));
    if (!(d.lengthSq() > 0)) return null;
    return frame.center.clone().addScaledVector(d.normalize(), frame.ring);
}

/** Parameters the tube reading is checked at. */
const TUBE_CHECK = [0, 0.21, 0.5, 0.79, 1];

/**
 * ADR-028 R4 slice 6 — the sphere or torus reading of a patch: every
 * sample of it the same distance from one circle (or point), and its net
 * a row-wise affine image of one circle arc's, as a circle arc revolved
 * about an axis gives (`revolvedProfilePatch`): then each control row
 * `i` has its own image `Aᵢ` of the arc's center, and the net of the
 * offset at `r` is `Pᵢⱼ + r · front · (Pᵢⱼ − Aᵢ) / radius`, every point
 * moved `r` along its normal. Both are checked on samples; a patch that
 * fails either is not read (a Bézier or ellipse swept round an axis, a
 * spindle torus's pole).
 */
function tubeFrame(mesh: HalfEdgeMesh, face: Face): FaceFrame | null {
    const s = face.surface;
    if (s.kind !== 'rational-bezier-bicubic-patch') return null;
    const patch = { type: 'rational-bezier-bicubic' as const, controls: s.controls, weights: s.weights };
    const at = (u: number, v: number) => pointOnRationalBezierBicubic(patch, u, v);
    // The meridian (u = 0) and a circle round the axis (v = ½).
    const meridian = circleThrough(at(0, 0), at(0, 0.5), at(0, 1));
    const round = circleThrough(at(0, 0.5), at(0.5, 0.5), at(1, 0.5));
    if (!meridian || !round) return null;
    const radius = meridian.radius;
    let size = radius;
    for (const p of s.controls) size = Math.max(size, p.distanceTo(meridian.center));
    const tol = ON_TUBE * size;
    const axis = round.normal;
    const foot = round.center.clone().addScaledVector(axis, meridian.center.clone().sub(round.center).dot(axis));
    const ring = foot.distanceTo(meridian.center) <= tol ? 0 : foot.distanceTo(meridian.center);
    const frame0 = { kind: 'tube' as const, axis, center: ring === 0 ? meridian.center.clone() : foot, ring, radius, front: 1 as const };
    const nearest = (p: Vector3) => nearestCenter({ ...frame0, surface: s, controlRates: [] }, p);
    for (const u of TUBE_CHECK) {
        for (const v of TUBE_CHECK) {
            const p = at(u, v);
            const c = nearest(p);
            if (!c || Math.abs(p.distanceTo(c) - radius) > tol) return null;
        }
    }
    // Aᵢ: the center of the arc row 0 traces (u = 0, the meridian), as an
    // affine combination of row 0's controls, applied to every row.
    const row = (i: number) => [0, 1, 2, 3].map((j) => s.controls[i * 4 + j]);
    const r0 = row(0);
    let best: [number, number, number] | null = null;
    let bestArea = 0;
    for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) for (let c = b + 1; c < 4; c++) {
        const area = r0[b].clone().sub(r0[a]).cross(r0[c].clone().sub(r0[a])).length();
        if (area > bestArea) { bestArea = area; best = [a, b, c]; }
    }
    if (!best || !(bestArea > 0)) return null;
    const lambda = barycentric(meridian.center, r0[best[0]], r0[best[1]], r0[best[2]]);
    const centers: Vector3[] = [];
    for (let i = 0; i < 4; i++) {
        const ri = row(i);
        centers.push(ring === 0
            ? frame0.center.clone()
            : new Vector3().addScaledVector(ri[best[0]], lambda[0]).addScaledVector(ri[best[1]], lambda[1]).addScaledVector(ri[best[2]], lambda[2]));
    }
    // Front: the way the face's loop looks, against the way out of the tube.
    const mid = at(0.5, 0.5);
    const cm = nearest(mid);
    if (!cm) return null;
    const side = loopNormal(mesh, face).dot(mid.clone().sub(cm));
    if (side === 0) return null;
    const front: 1 | -1 = side > 0 ? 1 : -1;
    const controlRates = s.controls.map((p, k) => p.clone().sub(centers[Math.floor(k / 4)]).multiplyScalar(front / radius));
    // A pole row must stay one point.
    const pole = patchPoleSide(s.controls);
    if (pole) {
        const j = pole.v === 0 ? 0 : 3;
        const w = controlRates[j];
        for (let i = 1; i < 4; i++) if (controlRates[i * 4 + j].distanceTo(w) > ON_TUBE) return null;
    }
    const frame: FaceFrame = { ...frame0, front, surface: s, controlRates };
    // The offset net is the offset surface, point for point: checked at
    // one distance, since both sides are linear in it.
    const r = 0.5 * radius;
    const moved = tubeSurfaceAt(frame, r, false);
    const movedPatch = { type: 'rational-bezier-bicubic' as const, controls: moved.controls, weights: moved.weights };
    for (const u of TUBE_CHECK) {
        for (const v of TUBE_CHECK) {
            const p = at(u, v);
            const c = nearest(p)!;
            const want = p.clone().addScaledVector(p.clone().sub(c).normalize(), front * r);
            if (pointOnRationalBezierBicubic(movedPatch, u, v).distanceTo(want) > tol) return null;
        }
    }
    return frame;
}

/** The weights of `p` in the triangle `a b c` (summing to 1). */
function barycentric(p: Vector3, a: Vector3, b: Vector3, c: Vector3): [number, number, number] {
    const v0 = b.clone().sub(a), v1 = c.clone().sub(a), v2 = p.clone().sub(a);
    const d00 = v0.dot(v0), d01 = v0.dot(v1), d11 = v1.dot(v1), d20 = v2.dot(v0), d21 = v2.dot(v1);
    const den = d00 * d11 - d01 * d01;
    const y = (d11 * d20 - d01 * d21) / den;
    const z = (d00 * d21 - d01 * d20) / den;
    return [1 - y - z, y, z];
}

/**
 * ADR-028 R4 slice 6 — the patch of a sphere or torus piece offset by `r`
 * along its front normal: the same weights, each control moved by its
 * rate. A pole row is written as one value. `reversed` turns it to face
 * the other way (`u` reversed). At `r = 0`, unreversed, the patch as read.
 * @internal
 */
export function tubeSurfaceAt(frame: FaceFrame, r: number, reversed: boolean): RationalBezierBicubicPatchFaceSurface {
    if (frame.kind !== 'tube') throw new Error('tubeSurfaceAt: not a sphere or torus piece');
    if (r === 0 && !reversed) return frame.surface;
    const controls = frame.surface.controls.map((p, k) => p.clone().addScaledVector(frame.controlRates[k], r));
    const pole = patchPoleSide(frame.surface.controls);
    if (pole) {
        const j = pole.v === 0 ? 0 : 3;
        for (let i = 1; i < 4; i++) controls[i * 4 + j] = controls[j].clone();
    }
    const out: RationalBezierBicubicPatchFaceSurface = { kind: 'rational-bezier-bicubic-patch', controls, weights: [...frame.surface.weights] };
    return reversed ? reversePatchU(out) : out;
}

/**
 * Does the patch `s` face the way `face`'s loop does? (A revolve builds
 * its patches so; a winding turned over later turns the loop alone.)
 * @internal
 */
export function patchFacesLoop(mesh: HalfEdgeMesh, face: Face, s: RationalBezierBicubicPatchFaceSurface): boolean {
    return patchMidNormal(s).dot(loopNormal(mesh, face)) >= 0;
}

/**
 * The planes that keep `v` on a face moving at `rate` along its own
 * normal: one for a flat face; two for a cylinder or cone (the tangent
 * plane at `v`, and the plane through the axis and `v`, held). `null` at
 * a cone's apex, where it has no tangent plane.
 * @internal
 */
export function framePlanesAt(frame: FaceFrame, v: Vector3, rate: number): FramePlane[] | null {
    if (frame.kind === 'plane') return [{ normal: frame.normal, rate }];
    if (frame.kind === 'prism') {
        // Held: the point stays on its ruling. Moved: not an elliptic cylinder.
        if (rate !== 0) return null;
        const [t1, t2] = squareTo(frame.generator);
        return [{ normal: t1, rate: 0 }, { normal: t2, rate: 0 }];
    }
    if (frame.kind === 'tube') {
        // The point moves along its normal and nowhere else.
        const c = nearestCenter(frame, v);
        if (!c) return null;
        const n = v.clone().sub(c);
        if (!(n.lengthSq() > 0)) return null;
        n.normalize().multiplyScalar(frame.front);
        const [t1, t2] = squareTo(n);
        return [{ normal: n, rate }, { normal: t1, rate: 0 }, { normal: t2, rate: 0 }];
    }
    const d = v.clone().sub(frame.base);
    const along = d.dot(frame.axis);
    d.addScaledVector(frame.axis, -along);
    if (frame.slope !== 0 && d.length() <= ON_SURFACE * Math.max(frame.radius, Math.abs(along))
        && Math.abs(frame.radius + frame.slope * along) <= ON_SURFACE * Math.max(frame.radius, Math.abs(along))) {
        // ADR-028 R4 slice 6 — the apex of a cone's tip: it stays on the
        // axis, and moves along it to the apex of the offset cone.
        const s = frame.slope;
        const [t1, t2] = squareTo(frame.axis);
        return [
            { normal: frame.axis, rate: (-frame.front * Math.sqrt(1 + s * s) / s) * rate },
            { normal: t1, rate: 0 },
            { normal: t2, rate: 0 },
        ];
    }
    if (!(d.lengthSq() > 0)) return null;
    const radial = d.normalize();
    const normal = radial.clone().addScaledVector(frame.axis, -frame.slope).normalize().multiplyScalar(frame.front);
    const around = new Vector3().crossVectors(frame.axis, radial);
    return [{ normal, rate }, { normal: around, rate: 0 }];
}

/** Two unit directions square to unit `n` and to each other. */
function squareTo(n: Vector3): [Vector3, Vector3] {
    const seed = Math.abs(n.x) < 0.6 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const t1 = seed.addScaledVector(n, -seed.dot(n)).normalize();
    return [t1, new Vector3().crossVectors(n, t1)];
}

/**
 * The front normal of a cylinder or cone face at `v` (unit).
 * @internal
 */
export function frameNormalAt(frame: FaceFrame, v: Vector3): Vector3 | null {
    if (frame.kind === 'prism') return null;
    return framePlanesAt(frame, v, 0)?.[0].normal ?? null;
}

/**
 * How far `p` is from the face's surface (the whole plane, cylinder or
 * cone it lies on), measured square to it.
 * @internal
 */
export function frameDistance(frame: FaceFrame, onFace: Vector3, p: Vector3): number {
    if (frame.kind === 'plane') return Math.abs(frame.normal.dot(p) - frame.normal.dot(onFace));
    if (frame.kind === 'tube') {
        const c = nearestCenter(frame, p);
        return c ? Math.abs(p.distanceTo(c) - frame.radius) : frame.radius;
    }
    if (frame.kind === 'prism') {
        // Along the rulings into the rail's plane, then off the rail there.
        const n = new Vector3().crossVectors(frame.rail.axisU, frame.rail.axisV).normalize();
        const q = p.clone().addScaledVector(frame.generator, frame.rail.center.clone().sub(p).dot(n) / frame.generator.dot(n));
        return nearestPointOnEllipse(frame.rail, q).distance * Math.abs(frame.generator.dot(n));
    }
    const d = p.clone().sub(frame.base);
    const along = d.dot(frame.axis);
    const out = d.addScaledVector(frame.axis, -along).length();
    return Math.abs(out - (frame.radius + frame.slope * along)) / hypot2(1, frame.slope);
}

/**
 * An arc edge under a move: its curve as planned, and how its center and
 * radius change per unit of the gesture parameter.
 * @internal
 */
export interface PlaneMoveArc {
    /** One half-edge of the pair (both carry the curve). */
    halfEdge: HalfEdge;
    /** The curve at `t = 0`. */
    curve: ArcCurve;
    centerRate: Vector3;
    radiusRate: number;
    /**
     * Where its parameter-0 and parameter-1 ends are at `t`, for an arc
     * with an end on a curved path: its angles are re-read from them.
     */
    endsAt?: (t: number) => readonly [Vector3, Vector3];
}

/**
 * How an arc edge moves when its ends move at `from` and `to` per unit
 * `t`: `'still'` when neither moves, `null` when it would stop being an
 * arc.
 * @internal
 */
export function arcMoveRates(
    he: HalfEdge,
    arc: ArcCurve,
    from: Vector3 | undefined,
    to: Vector3 | undefined,
    paths: readonly [CornerPath | undefined, CornerPath | undefined] = [undefined, undefined],
): { centerRate: Vector3; radiusRate: number } | 'still' | null {
    const zero = new Vector3();
    const wo = from ?? zero;
    const wd = to ?? zero;
    if (wo.lengthSq() === 0 && wd.lengthSq() === 0) return 'still';
    const n = arc.normal;
    const tol = SAME_RATE * Math.max(1, wo.length(), wd.length());
    const parts = (p: Vector3, w: Vector3): { along: number; out: number; round: number } | null => {
        const r = p.clone().sub(arc.center);
        r.addScaledVector(n, -r.dot(n));
        if (!(r.lengthSq() > 0)) return null;
        r.normalize();
        return { along: w.dot(n), out: w.dot(r), round: w.dot(new Vector3().crossVectors(n, r)) };
    };
    const o = parts(originOf(he).position, wo);
    const d = parts(he.vertex.position, wd);
    // An end on a curved path moves round the axis too (its rate is its
    // velocity at zero); it keeps the arc an arc when the arc is a circle
    // of the path's own cylinder or cone.
    const onPath = (path: CornerPath | undefined): boolean => {
        if (!path) return false;
        const axis = path.frame.axis;
        const off = arc.center.clone().sub(path.frame.base);
        off.addScaledVector(axis, -off.dot(axis));
        return 1 - Math.abs(n.dot(axis)) <= SAME_DIRECTION && off.length() <= ON_SURFACE * arc.radius;
    };
    if ((paths[0] && !onPath(paths[0])) || (paths[1] && !onPath(paths[1]))) return null;
    // A whole circle has one corner, so its two ends always agree and say nothing about a shift: it moves about its
    // axis, as far as the wall's axis runs through its center (read off triangles, only nearly), or not at all.
    const whole = originOf(he) === he.vertex;
    const round = whole ? ON_SURFACE : tol;
    // Coaxial: the ends move along the axis and the radii by common amounts.
    if (
        o && d
        && (Math.abs(o.round) <= round || !!paths[0]) && (Math.abs(d.round) <= round || !!paths[1])
        && Math.abs(o.along - d.along) <= tol && Math.abs(o.out - d.out) <= tol
    ) {
        return { centerRate: n.clone().multiplyScalar(o.along), radiusRate: o.out };
    }
    // Rigid: both ends move as one.
    if (!whole && !paths[0] && !paths[1] && wo.distanceTo(wd) <= tol) return { centerRate: wo.clone(), radiusRate: 0 };
    return null;
}

/**
 * The curve of a planned arc at parameter `t` (the planned curve itself
 * at zero).
 * @internal
 */
export function arcAt(arc: PlaneMoveArc, t: number): ArcCurve {
    if (t === 0) return arc.curve;
    const curve: ArcCurve = {
        type: 'arc',
        center: arc.curve.center.clone().addScaledVector(arc.centerRate, t),
        normal: arc.curve.normal.clone(),
        radius: arc.curve.radius + t * arc.radiusRate,
        startAngle: arc.curve.startAngle,
        sweepAngle: arc.curve.sweepAngle,
        refAxis: arc.curve.refAxis.clone(),
    };
    if (!arc.endsAt) return curve;
    const [start, end] = arc.endsAt(t);
    return { ...curve, ...arcAnglesFrom(curve, start, end) };
}

/**
 * Give both halves of a planned arc edge its curve at `t`.
 * @internal
 */
export function setArcAt(arc: PlaneMoveArc, t: number): void {
    const curve = arcAt(arc, t);
    setEdgeCurve(arc.halfEdge, curve);
}

/**
 * Points along a planned arc at `t`, as consecutive pairs (for previews).
 * @internal
 */
export function arcSegmentsAt(arc: PlaneMoveArc, t: number): Vector3[] {
    const curve = arcAt(arc, t);
    const steps = Math.max(4, Math.ceil(Math.abs(curve.sweepAngle) / (Math.PI / 24)));
    const pairs: Vector3[] = [];
    let previous = pointOnArc(curve, 0);
    for (let i = 1; i <= steps; i++) {
        const next = pointOnArc(curve, i / steps);
        pairs.push(previous, next);
        previous = next;
    }
    return pairs;
}
