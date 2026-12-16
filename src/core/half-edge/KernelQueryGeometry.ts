/**
 * The exact-geometry reads behind {@link KernelQuery}: an edge's curve and
 * a face's surface as plain definitions, where two edges cross, where an
 * edge meets a face, and a face's tangent plane at a point.
 *
 * A host that snaps to a circle's center, an ellipse's foci or the point
 * where an edge pierces a wall, or shows an arc's radius, reads them here
 * rather than importing the kernel's curve classes and solvers: the
 * definitions are plain numbers, and the intersections are the kernel's
 * own solvers (ADR-108 K1 and K2), so a host snaps where the kernel would
 * cut. Nothing here hands out a curve or surface object.
 *
 * **Orientation.** A {@link CurveDef} runs the way its edge's record does:
 * parameter 0 at `EdgeRecord.start`, 1 at `end`, the parameter
 * {@link KernelQuery.edgePointAt} takes. The kernel stores one curve for
 * both halves of an edge and walks it either way; this module turns the
 * stored curve to the record's direction, so a host never has to.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { ArcCurve, EdgeCurve, EllipseCurve } from './EdgeCurve';
import { conicWalksForward, sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { ellipsePrincipalForm } from '../math/EllipseMath';
import { intersectCurves } from '../math/CurveIntersection';
import { curveInputOfHalfEdge, intersectCurveFace, type FaceModel } from '../math/CurveSurfaceIntersection';
import type { RailCurveValue } from '../math/RailPairEval';
import { circularRailPair } from '../math/RailPairCircular';
import { sphereTorusOf } from '../math/SphereTorusForm';
import type { GridSurfaceValue } from '../math/GridSurface';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import type { Point3 } from './KernelQuery';
import { toDegrees, withDeprecatedNames, withEarlierValues } from '../deprecatedNames';

/** The rounding band `RailPairCircular` recognizes a cylinder or cone to, relative to its size. */
const CIRCULAR_MATCH = 1024 * FLOAT64_EPSILON;

/**
 * An edge's curve, as plain values, in the direction of its record: the
 * curve's parameter 0 is at `EdgeRecord.start` and 1 at `end`, as
 * `edgePointAt` reads it.
 *
 * - `line`: the segment from `start` to `end`.
 * - `arc`: a circular arc, `P(θ) = center + radius·(cos θ·refAxis + sin θ·(normal × refAxis))`,
 *   `θ = startDegrees + t·sweepDegrees` (degrees; `|sweepDegrees| = 360` is a full circle).
 * - `ellipse`: an elliptical arc, `P(θ) = center + cos θ·axisU + sin θ·axisV`
 *   with `θ` as for an arc. `axisU` and `axisV` are the conjugate
 *   semi-diameters the curve is stored with (not necessarily
 *   perpendicular); `major` and `minor` are its principal semi-axes
 *   (perpendicular, `|major| ≥ |minor|`), and `phase` is `θ` less the
 *   principal angle: `P = center + cos(θ − phase)·major + sin(θ − phase)·minor`.
 * - `bezier`: a Bézier curve of degree `controls.length − 1` on
 *   `t ∈ [0, 1]`; `weights` (one per control) when it is rational.
 * - `on-surface`: a curve the kernel holds on a surface (a trim, the
 *   intersection of two surfaces, a row of an offset wall). It is exact,
 *   but has no closed form to hand out: read it with `edgePointAt`.
 *   `curve` is the kernel's curve kind.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CurveDef =
    | {
        /** A straight segment. */
        readonly kind: 'line';
        /** Where the segment starts. */
        readonly start: Point3;
        /** Where the segment ends. */
        readonly end: Point3;
    }
    | {
        /** A circular arc. */
        kind: 'arc';
        /** The circle's center. */
        readonly center: Point3;
        /** Unit normal of the arc's plane; the sweep turns about it. */
        readonly normal: Point3;
        /** The circle's radius. */
        readonly radius: number;
        /** Unit, from the center toward `θ = 0`. */
        readonly refAxis: Point3;
        /** The angle at `t = 0`, in degrees. */
        readonly startDegrees: number;
        /** The angle swept from `t = 0` to `t = 1`, in degrees, signed about `normal`. */
        readonly sweepDegrees: number;
        /** The earlier name of `startDegrees`, in radians, kept until 0.2.0. @deprecated Use `startDegrees`. */
        readonly startAngle: number;
        /** The earlier name of `sweepDegrees`, in radians, kept until 0.2.0. @deprecated Use `sweepDegrees`. */
        readonly sweepAngle: number;
    }
    | {
        /** An elliptical arc. */
        kind: 'ellipse';
        /** The ellipse's center. */
        center: Point3;
        /** The conjugate semi-diameter at `θ = 0`. */
        readonly axisU: Point3;
        /** The conjugate semi-diameter at `θ = π/2`. */
        readonly axisV: Point3;
        /** The angle at `t = 0`, in degrees. */
        readonly startDegrees: number;
        /** The angle swept from `t = 0` to `t = 1`, in degrees. */
        readonly sweepDegrees: number;
        /** The earlier name of `startDegrees`, in radians, kept until 0.2.0. @deprecated Use `startDegrees`. */
        readonly startAngle: number;
        /** The earlier name of `sweepDegrees`, in radians, kept until 0.2.0. @deprecated Use `sweepDegrees`. */
        readonly sweepAngle: number;
        /** Unit normal of the ellipse's plane, `axisU × axisV` normalized. */
        normal: Point3;
        /** The principal semi-major axis (length = semi-major radius). */
        readonly major: Point3;
        /** The principal semi-minor axis (length = semi-minor radius). */
        readonly minor: Point3;
        /** `θ` less the principal angle, in radians: how far `axisU` is turned from `major`. */
        readonly phase: number;
    }
    | {
        /** A Bézier curve. */
        kind: 'bezier';
        /** The control points, in order; the degree is one less than their count. */
        readonly controls: readonly Point3[];
        /** One weight per control point, when the curve is rational. */
        readonly weights?: readonly number[];
    }
    | {
        /** A curve held on a surface, with no closed form here. */
        kind: 'on-surface';
        /** The kernel's kind for the curve. */
        readonly curve: string;
    };

/**
 * A face's surface, as plain values: what the face lies on, untrimmed.
 *
 * - `plane`: through `origin` with unit `normal` on the face's front
 *   side. `uAxis`, `vAxis` are the frame `facePointAt` reads a face
 *   stored as a plane in (`origin + u·uAxis + v·vAxis`, `faceDomain`'s
 *   `space: 'plane'`). A flat face stored on rails (`space: 'uv'`: a
 *   ruled face or a trimmed region whose rails lie in one plane) keeps
 *   its rails' `(u, v)`; its points lie on this plane.
 * - `cylinder`: the right circular cylinder of `radius` about the line
 *   through `origin` along unit `axis`.
 * - `cone`: the right circular cone with its apex at `apex`, opening
 *   along unit `axis` with half-angle `halfAngleDegrees`.
 * - `sphere`, `torus`: a piece of one; a torus turns about unit `axis`
 *   through `center`, its tube's center circle of `majorRadius`, the
 *   tube of `minorRadius`.
 * - `ruled`: `S(u, v) = (1 − v)·A(u) + v·B(u)` over `[0, 1]²`, the rails
 *   `A` (`railA`) and `B` (`railB`) on their own parameter, a ruling the
 *   segment from `A(u)` to `B(u)`. The face's `(u, v)` (`faceDomain`,
 *   `facePointAt`) is this one.
 * - `nurbs`: a NURBS surface, its `uCount × vCount` control net
 *   row-major (`controls[i * vCount + j]`, `i` along `u`), with weights and
 *   clamped knot vectors. The face's `(u, v)` is the knots' parameter.
 * - `other`: a surface the kernel evaluates exactly but has no
 *   definition here to hand out (a tangent developable, a wall's offset
 *   that is no rail pair, a ruled surface on rails that are curves on
 *   other surfaces). Read it with `facePointAt` and `faceNormalAt`.
 *   `surface` is the face's surface kind.
 *
 * A face that is a plane, cylinder, cone, sphere or torus is reported as
 * one whatever the kernel stores it as (a cylinder wall is stored as two
 * circular rails), recognized to rounding, never approximated.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type SurfaceDef =
    | {
        /** A plane. */
        readonly kind: 'plane';
        /** A point on the plane: where `(u, v)` is `(0, 0)`. */
        readonly origin: Point3;
        /** The unit normal, on the face's front side. */
        readonly normal: Point3;
        /** The unit direction `u` runs along. */
        readonly uAxis: Point3;
        /** The unit direction `v` runs along. */
        readonly vAxis: Point3;
    }
    | {
        /** A right circular cylinder. */
        kind: 'cylinder';
        /** A point on the cylinder's axis. */
        origin: Point3;
        /** The unit direction of the axis. */
        readonly axis: Point3;
        /** The cylinder's radius. */
        readonly radius: number;
    }
    | {
        /** A right circular cone. */
        kind: 'cone';
        /** The cone's apex. */
        readonly apex: Point3;
        /** The unit direction the cone opens along. */
        axis: Point3;
        /** The angle between the axis and the cone's side, in degrees. */
        readonly halfAngleDegrees: number;
        /** The earlier name of `halfAngleDegrees`, in radians, kept until 0.2.0. @deprecated Use `halfAngleDegrees`. */
        readonly halfAngle: number;
    }
    | {
        /** A sphere. */
        kind: 'sphere';
        /** The sphere's center. */
        readonly center: Point3;
        /** The sphere's radius. */
        radius: number;
    }
    | {
        /** A torus. */
        kind: 'torus';
        /** The torus's center. */
        center: Point3;
        /** The unit axis the torus turns about. */
        axis: Point3;
        /** The radius of the circle the tube's center follows. */
        readonly majorRadius: number;
        /** The radius of the tube. */
        readonly minorRadius: number;
    }
    | {
        /** A ruled surface between two rails. */
        kind: 'ruled';
        /** The rail at `v = 0`. */
        readonly railA: CurveDef;
        /** The rail at `v = 1`. */
        readonly railB: CurveDef;
    }
    | {
        /** A NURBS surface. */
        kind: 'nurbs';
        /** The degree along `u`. */
        readonly degreeU: number;
        /** The degree along `v`. */
        readonly degreeV: number;
        /** Number of control points along `u`. */
        readonly uCount: number;
        /** Number of control points along `v`. */
        readonly vCount: number;
        /** The earlier name of `uCount`, kept until 0.2.0. @deprecated Use `uCount`. */
        readonly countU: number;
        /** The earlier name of `vCount`, kept until 0.2.0. @deprecated Use `vCount`. */
        readonly countV: number;
        /** The control net, row-major: `controls[i * countV + j]`, `i` along `u`. */
        readonly controls: readonly Point3[];
        /** One weight per control point, in the same order. */
        readonly weights: readonly number[];
        /** The clamped knot vector along `u`. */
        readonly knotsU: readonly number[];
        /** The clamped knot vector along `v`. */
        readonly knotsV: readonly number[];
    }
    | {
        /** A surface evaluated exactly, with no definition here. */
        kind: 'other';
        /** The face's surface kind. */
        readonly surface: string;
    };

/**
 * One place where two edges meet ({@link KernelQuery.intersectEdges}).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface EdgeCrossing {
    /** The point, on the first edge. */
    readonly point: Point3;
    /** The parameter on the first edge, as `edgePointAt` takes it. */
    readonly firstParameter: number;
    /** The parameter on the second edge. */
    readonly secondParameter: number;
    /** The earlier name of `firstParameter`, kept until 0.2.0. @deprecated Use `firstParameter`. */
    readonly tA: number;
    /** The earlier name of `secondParameter`, kept until 0.2.0. @deprecated Use `secondParameter`. */
    readonly tB: number;
    /** The edges touch here with parallel tangents rather than cross at an angle. */
    readonly tangent: boolean;
}

/**
 * Where two edges meet: isolated crossings, and stretches where one lies
 * along the other.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface EdgeIntersection {
    /** Ordered along the first edge. */
    readonly crossings: readonly EdgeCrossing[];
    /** Each stretch's ends on the first edge (`firstParameter`, ascending) and the second (`secondParameter`, either order). */
    readonly overlaps: ReadonlyArray<{
        /** The stretch's ends on the first edge, ascending. */
        readonly firstParameter: readonly [number, number];
        /** The stretch's ends on the second edge, in either order. */
        readonly secondParameter: readonly [number, number];
        /** The earlier name of `firstParameter`, kept until 0.2.0. @deprecated Use `firstParameter`. */
        readonly tA: readonly [number, number];
        /** The earlier name of `secondParameter`, kept until 0.2.0. @deprecated Use `secondParameter`. */
        readonly tB: readonly [number, number];
    }>;
}

/**
 * One point where an edge meets a face's surface
 * ({@link KernelQuery.intersectEdgeFace}).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface EdgeFacePoint {
    /** The point, on the edge. */
    readonly point: Point3;
    /** The parameter on the edge, as `edgePointAt` takes it. */
    readonly t: number;
    /** The edge touches the surface here rather than crossing it. */
    readonly tangent: boolean;
    /** The point is on the face itself, inside its trim (outline less holes). */
    readonly inside: boolean;
}

/**
 * Where an edge meets a face's surface: isolated points, and stretches
 * of the edge lying in the surface.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface EdgeFaceIntersection {
    /** Ordered along the edge. */
    readonly points: readonly EdgeFacePoint[];
    /** Each stretch's `t` range on the edge, ascending, and whether it is inside the face's trim. */
    readonly overlaps: ReadonlyArray<{
        /** The stretch's ends on the edge, ascending. */
        readonly t: readonly [number, number];
        /** Whether the stretch is inside the face's trim. */
        readonly inside: boolean;
    }>;
}

/**
 * A face's tangent plane at the point of its surface nearest a given one
 * ({@link KernelQuery.tangentPlane}).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface TangentPlane {
    /** The point of the (untrimmed) surface nearest the one asked about. */
    readonly point: Point3;
    /** The surface's unit normal there, on the face's front side. */
    readonly normal: Point3;
    /** Its `u` in the face's domain. */
    readonly u: number;
    /** Its `v` in the face's domain. */
    readonly v: number;
    /** How far the point asked about is from the surface. */
    readonly distance: number;
}

// `+ 0` turns a negative zero into zero, so a record reads the same after a JSON round trip.
const tuple = (v: { x: number; y: number; z: number }): Point3 => [v.x + 0, v.y + 0, v.z + 0];

/** The origin of a half-edge, or `null` for a dangling half. */
function originOf(h: HalfEdge): Vector3 | null {
    return h.twin?.vertex.position ?? h.prev?.vertex.position ?? null;
}

/** The curve kinds with a definition of their own (a conic or a Bézier): the ones {@link walksForward} reads. */
function ownDefinition(c: EdgeCurve): boolean {
    switch (c.type) {
        case 'arc': case 'ellipse': case 'bezier-cubic': case 'bezier-general':
        case 'rational-bezier-cubic': case 'rational-bezier-general': return true;
        default: return false;
    }
}

/**
 * Whether `h` walks its conic or Bézier from the curve's own `t = 0` end:
 * the kernel's own rule for each (`EdgeTessellation`).
 */
function walksForward(h: HalfEdge, origin: Vector3): boolean {
    const c = h.curve;
    if (c.type === 'arc' || c.type === 'ellipse') return conicWalksForward(h, c, origin, h.vertex.position);
    if (c.type === 'bezier-cubic' || c.type === 'bezier-general' || c.type === 'rational-bezier-cubic' || c.type === 'rational-bezier-general') {
        const p0 = c.controls[0];
        return p0.distanceToSquared(origin) <= p0.distanceToSquared(h.vertex.position);
    }
    return true;
}

function arcDef(c: ArcCurve, forward: boolean): CurveDef {
    const a = swept(c, forward);
    return withEarlierValues({
        kind: 'arc' as const,
        center: tuple(c.center),
        normal: tuple(c.normal),
        radius: c.radius,
        refAxis: tuple(c.refAxis),
        startDegrees: toDegrees(a.start),
        sweepDegrees: toDegrees(a.sweep),
    }, { startAngle: a.start, sweepAngle: a.sweep });
}

/** An arc's or ellipse's start and sweep, in radians, in this direction. */
function swept(c: { readonly startAngle: number; readonly sweepAngle: number }, forward: boolean): { start: number; sweep: number } {
    return forward ? { start: c.startAngle, sweep: c.sweepAngle } : { start: c.startAngle + c.sweepAngle, sweep: -c.sweepAngle };
}

function ellipseDef(c: EllipseCurve, forward: boolean): CurveDef {
    const pf = ellipsePrincipalForm(c);
    const n = new Vector3().crossVectors(c.axisU, c.axisV);
    if (n.lengthSq() > 0) n.normalize();
    const a = swept(c, forward);
    return withEarlierValues({
        kind: 'ellipse' as const,
        center: tuple(c.center),
        axisU: tuple(c.axisU),
        axisV: tuple(c.axisV),
        startDegrees: toDegrees(a.start),
        sweepDegrees: toDegrees(a.sweep),
        normal: tuple(n),
        major: tuple(pf.major),
        minor: tuple(pf.minor),
        phase: pf.phi,
    }, { startAngle: a.start, sweepAngle: a.sweep });
}

function bezierDef(controls: readonly Vector3[], weights: readonly number[] | null, forward: boolean): CurveDef {
    const pts = controls.map(tuple);
    const w = weights ? [...weights] : null;
    if (!forward) {
        pts.reverse();
        w?.reverse();
    }
    return w ? { kind: 'bezier', controls: pts, weights: w } : { kind: 'bezier', controls: pts };
}

/** A stored curve (or a rail) as a definition on its own parameter, turned over when `forward` is false. */
function defOfCurve(c: EdgeCurve | RailCurveValue, forward: boolean, line: () => CurveDef | null): CurveDef | null {
    switch (c.type) {
        case 'line': return line();
        case 'segment': return forward
            ? { kind: 'line', start: tuple(c.a), end: tuple(c.b) }
            : { kind: 'line', start: tuple(c.b), end: tuple(c.a) };
        case 'arc': return arcDef(c, forward);
        case 'ellipse': return ellipseDef(c, forward);
        case 'bezier-cubic':
        case 'bezier-general': return bezierDef(c.controls, null, forward);
        case 'rational-bezier-cubic':
        case 'rational-bezier-general': return bezierDef(c.controls, c.weights, forward);
        default: return null;
    }
}

/**
 * The definition of the curve the half-edge `h` carries, from its origin
 * (0) to its destination (1); `null` for a dangling half.
 * @internal
 */
export function curveDefOf(h: HalfEdge): CurveDef | null {
    const origin = originOf(h);
    if (!origin) return null;
    const def = defOfCurve(h.curve, walksForward(h, origin), () => ({
        kind: 'line', start: tuple(origin), end: tuple(h.vertex.position),
    }));
    return def ?? { kind: 'on-surface', curve: h.curve.type };
}

/**
 * The parameter along `h` (origin 0, destination 1) of a point the
 * solvers report at `t` on the stored curve's own parameter: `t`, or
 * `1 − t` where `h` walks the curve backwards. A line's parameter already
 * runs from `h`'s origin; a conic's or a Bézier's way is the kernel's
 * rule; a curve on a surface is read by which way puts the point nearer
 * `p`.
 */
function edgeParam(h: HalfEdge, t: number, p: Vector3): number {
    const origin = originOf(h);
    if (h.curve.type === 'line' || !origin) return t;
    if (ownDefinition(h.curve)) return walksForward(h, origin) ? t : 1 - t;
    const [a, b] = sampleHalfEdgeAtParameters(h, [t, 1 - t]);
    return a.distanceToSquared(p) <= b.distanceToSquared(p) ? t : 1 - t;
}

const PARAMETER_NAMES = { tA: 'firstParameter', tB: 'secondParameter' } as const;

/**
 * Where the edges `a` and `b` (half-edges of one mesh) meet, on the
 * kernel's K1 solver and its tolerance; `null` when the solver has no
 * answer (a trim whose host is gone, an evaluator still loading, two
 * curves no two resolutions agree on).
 * @internal
 */
export function intersectEdgePair(mesh: HalfEdgeMesh, a: HalfEdge, b: HalfEdge): EdgeIntersection | null {
    const oa = originOf(a), ob = originOf(b);
    if (!oa || !ob) return null;
    const res = intersectCurves(
        { curve: a.curve, start: oa, end: a.vertex.position },
        { curve: b.curve, start: ob, end: b.vertex.position },
        { hostOf: (id) => mesh.faces.get(id) ?? null },
    );
    if (res.kind !== 'ok') return null;
    const crossings = res.crossings.map((c) => withDeprecatedNames({
        point: tuple(c.point), firstParameter: edgeParam(a, c.tA, c.point), secondParameter: edgeParam(b, c.tB, c.point), tangent: c.tangent,
    } as EdgeCrossing, PARAMETER_NAMES)).sort((x, y) => x.firstParameter - y.firstParameter);
    const overlaps = res.overlaps.map((o) => {
        const a0 = edgeParam(a, o.a[0], o.points[0]), a1 = edgeParam(a, o.a[1], o.points[1]);
        const b0 = edgeParam(b, o.b[0], o.points[0]), b1 = edgeParam(b, o.b[1], o.points[1]);
        const o2 = a0 <= a1
            ? { firstParameter: [a0, a1] as const, secondParameter: [b0, b1] as const }
            : { firstParameter: [a1, a0] as const, secondParameter: [b1, b0] as const };
        return withDeprecatedNames(o2 as EdgeIntersection['overlaps'][number], PARAMETER_NAMES);
    }).sort((x, y) => x.firstParameter[0] - y.firstParameter[0]);
    return { crossings, overlaps };
}

/**
 * Where the edge `h` meets `face`'s surface, on the kernel's K2 solver;
 * `null` for an edge that is a curve on a surface (K2 reads only curves
 * with their own definition) or a face the solver cannot read.
 * @internal
 */
export function intersectEdgeWithFace(mesh: HalfEdgeMesh, h: HalfEdge, face: Face): EdgeFaceIntersection | null {
    const input = curveInputOfHalfEdge(h);
    if (!input) return null;
    const res = intersectCurveFace(input, face, { faces: mesh.faces });
    if (res.kind !== 'intersection') return null;
    const points = res.points.map((p) => ({
        point: tuple(p.point), t: edgeParam(h, p.t, p.point), tangent: p.tangent, inside: p.inside,
    })).sort((x, y) => x.t - y.t);
    // K2 reads only lines and curves with their own definition: their way is known.
    const origin = originOf(h);
    const forward = h.curve.type === 'line' || !origin || walksForward(h, origin);
    const overlaps = res.overlaps.map((o) => ({
        t: (forward ? [o.t0, o.t1] : [1 - o.t1, 1 - o.t0]) as [number, number], inside: o.inside,
    })).sort((x, y) => x.t[0] - y.t[0]);
    return { points, overlaps };
}

/**
 * The definition of the surface a face's model reads (`faceModel`):
 * `front` is the face's front-side normal (its outline's), to orient a
 * plane's.
 * @internal
 */
export function surfaceDefOf(face: Face, model: FaceModel, flat: boolean, front: Vector3 | null): SurfaceDef {
    const other: SurfaceDef = { kind: 'other', surface: face.surface?.kind ?? 'planar' };
    if (model.plane && (flat || model.space === 'plane')) {
        const f = model.plane;
        const n = f.n.clone();
        if (front && front.lengthSq() > 0 && n.dot(front) < 0) n.negate();
        return { kind: 'plane', origin: tuple(f.origin), normal: tuple(n), uAxis: tuple(f.e1), vAxis: tuple(f.e2) };
    }
    if (model.railValue) {
        const c = circularRailPair(model.railValue);
        if (c) return circularDef(c);
        const railA = defOfCurve(model.railValue.railA, true, () => null);
        const railB = defOfCurve(model.railValue.railB, true, () => null);
        return railA && railB ? { kind: 'ruled', railA, railB } : other;
    }
    if (model.grid) {
        const surf = model.gridSurf ?? model.surf;
        const st = surf ? sphereTorusOf(surf, model.grid) : null;
        if (st?.kind === 'sphere') return { kind: 'sphere', center: tuple(st.center), radius: st.radius };
        if (st?.kind === 'torus') {
            return { kind: 'torus', center: tuple(st.center), axis: tuple(st.axis), majorRadius: st.ring, minorRadius: st.radius };
        }
        return nurbsDef(model.grid) ?? other;
    }
    return other;
}

function circularDef(c: NonNullable<ReturnType<typeof circularRailPair>>): SurfaceDef {
    const o = new Vector3(c.ox, c.oy, c.oz);
    const n = new Vector3(c.nx, c.ny, c.nz);
    const dr = c.rB - c.rA, dz = c.zB - c.zA;
    // Radii equal to rounding: a cylinder (`RailPairCircular`'s own band).
    if (Math.abs(dr) <= CIRCULAR_MATCH * (c.rA + c.rB + Math.abs(dz))) {
        return { kind: 'cylinder', origin: tuple(o), axis: tuple(n), radius: (c.rA + c.rB) / 2 };
    }
    // r(z) = rA + (z − zA)·dr/dz is 0 at the apex; the cone opens toward growing r.
    const zApex = c.zA - c.rA * dz / dr;
    const apex = o.clone().addScaledVector(n, zApex);
    const axis = Math.sign(dr * dz) < 0 ? n.clone().negate() : n.clone();
    const half = Math.atan2(Math.abs(dr), Math.abs(dz));
    return withEarlierValues({ kind: 'cone' as const, apex: tuple(apex), axis: tuple(axis), halfAngleDegrees: toDegrees(half) }, { halfAngle: half });
}

function nurbsDef(g: GridSurfaceValue): SurfaceDef | null {
    if (g.kind === 'rational-bezier-bicubic-patch') {
        return nurbsWithEarlierNames({
            kind: 'nurbs', degreeU: 3, degreeV: 3, uCount: 4, vCount: 4,
            controls: g.controls.map(tuple), weights: [...g.weights],
            knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
        });
    }
    if (g.kind === 'nurbs-surface-bicubic' || g.kind === 'nurbs-surface') {
        const s = g.surface;
        return nurbsWithEarlierNames({
            kind: 'nurbs', degreeU: s.degreeU, degreeV: s.degreeV, uCount: s.uCount, vCount: s.vCount,
            controls: s.controls.map(tuple), weights: [...s.weights], knotsU: [...s.knotsU], knotsV: [...s.knotsV],
        });
    }
    return null;
}

type NurbsDef = Extract<SurfaceDef, { kind: 'nurbs' }>;

/** A `nurbs` definition that still answers to `countU` / `countV` (until 0.2.0), not listed among its keys. */
function nurbsWithEarlierNames(def: Omit<NurbsDef, 'countU' | 'countV'>): NurbsDef {
    return withDeprecatedNames(def as NurbsDef, { countU: 'uCount', countV: 'vCount' });
}
