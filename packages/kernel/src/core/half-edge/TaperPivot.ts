/**
 * The pivot a tapered extrude scales about.
 *
 * `extrudeFace`'s taper (`scale !== 1`) and apex collapse (`scale === 0`)
 * place every top point at `pivot + offset + scale·(p − pivot)`, so every
 * ruling passes through one apex on the line through the pivot along the
 * extrude normal. A circular wall is a RIGHT cone exactly when that line
 * is the circle's axis, i.e. when the pivot is the arc's center.
 *
 * The pivot used to be the average of the loop's VERTICES. That is the
 * arc center only by accident (a half-disk digon's two chord ends). A
 * monogon disc has one vertex, on the rim, so its "centroid" was the rim
 * point and the taper built an oblique cone (ADR-026 Phase 4c errata). A circle split into unequal arcs was off-axis the
 * same way, by a smaller amount.
 *
 * {@link taperPivot} picks, in order:
 *   1. **The shared conic center**, when every arc and every ellipse
 *      (ADR-107) on the loop has one center (a monogon, a digon, a circle
 *      split into any number of arcs, a half-disk, a sector; the same
 *      shapes stretched into ellipses). Every circular wall is then a
 *      right cone, and every elliptic wall a cone whose apex is on the
 *      line through the ellipse's center along the extrude normal (an
 *      elliptic frustum: each section is the base ellipse scaled about
 *      its center).
 *   2. **The area centroid** ({@link loopAreaCentroid}), with curved
 *      edges taken as curves, when there is no arc or the arcs have
 *      different centers (a stadium, a Bézier-bounded face, a polygon).
 *      No pivot makes two circles with different centers both right, so
 *      the region's own center is the neutral choice. For a triangle,
 *      parallelogram or regular polygon it equals the vertex average.
 *   3. **The vertex average**, only when the loop encloses no measurable
 *      area.
 *
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge, Vertex } from './HalfEdgeMesh';
import type { ArcCurve, BezierCurve, EllipseCurve } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { ellipseMajorRadius, ellipseNormal, ellipseSectorCentroid, pointOnEllipse } from '../math/EllipseMath';
import { selfLoopArcForward, tessellateHalfEdge } from './EdgeTessellation';
import {
    containmentChordDeviation,
    degenerateAreaFloorSq,
    relativeCoincidenceTolerance,
} from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import * as libm from '../math/fdlibm';

/** 5-point Gauss–Legendre on [0, 1]: exact for polynomials of degree ≤ 9. */
const GL5_X = [-0.906179845938664, -0.5384693101056831, 0, 0.5384693101056831, 0.906179845938664];
const GL5_W = [0.23692688505618908, 0.47862867049936647, 128 / 225, 0.47862867049936647, 0.23692688505618908];
const GL5_NODES = GL5_X.map((x) => (x + 1) / 2);
const GL5_WEIGHTS = GL5_W.map((w) => w / 2);

/**
 * Is `arc` in the plane whose unit normal is `n`? Returns the signed
 * alignment (`±1` up to noise) when it is, `0` when it is not. A
 * coplanarity verdict, so it uses `TOLERANCES.normalParallelism`.
 */
function arcAlignment(arc: ArcCurve, n: Vector3): number {
    const len = arc.normal.length();
    if (len < TOLERANCES.zeroVectorLength) return 0;
    const align = arc.normal.dot(n) / len;
    return 1 - Math.abs(align) <= TOLERANCES.normalParallelism ? align : 0;
}

/**
 * {@link arcAlignment} for an ellipse: its plane normal is `U × V`
 * (ADR-107 D1). `0` for a collapsed ellipse.
 */
function ellipseAlignment(e: EllipseCurve, n: Vector3): number {
    const en = ellipseNormal(e);
    if (!en) return 0;
    const align = en.dot(n);
    return 1 - Math.abs(align) <= TOLERANCES.normalParallelism ? align : 0;
}

/** `normal`, normalized, or `null` when it has no direction. */
function unitNormal(normal: Vector3): Vector3 | null {
    const len = normal.length();
    return len < TOLERANCES.zeroVectorLength ? null : normal.clone().divideScalar(len);
}

/**
 * Does the arc half-edge walk its `ArcCurve` at `t = 0 → 1`? The rule
 * `EdgeTessellation`'s samplers apply, inlined so this first-paint module
 * does not import the lazily loaded `DevelopedArcTrim` (which exports the
 * same rule as `arcHalfEdgeWalksForward`).
 */
function arcWalksForward(he: HalfEdge, arc: ArcCurve | EllipseCurve, origin: Vector3): boolean {
    if (he.twin?.vertex === he.vertex) return selfLoopArcForward(he);
    const p0 = arc.type === 'arc' ? pointOnArc(arc, 0) : pointOnEllipse(arc, 0);
    return p0.distanceToSquared(origin) <= p0.distanceToSquared(he.vertex.position);
}

function originOf(he: HalfEdge): Vector3 | null {
    return he.twin?.vertex.position ?? he.prev?.vertex.position ?? null;
}

function bezierPoint(c: readonly Vector3[], t: number, out: Vector3): Vector3 {
    const s = 1 - t;
    return out.set(0, 0, 0)
        .addScaledVector(c[0], s * s * s)
        .addScaledVector(c[1], 3 * s * s * t)
        .addScaledVector(c[2], 3 * s * t * t)
        .addScaledVector(c[3], t * t * t);
}

function bezierDerivative(c: readonly Vector3[], t: number, out: Vector3): Vector3 {
    const s = 1 - t;
    const d = new Vector3();
    out.set(0, 0, 0);
    out.addScaledVector(d.subVectors(c[1], c[0]), 3 * s * s);
    out.addScaledVector(d.subVectors(c[2], c[1]), 6 * s * t);
    out.addScaledVector(d.subVectors(c[3], c[2]), 3 * t * t);
    return out;
}

/**
 * The area centroid of the planar region bounded by `edges` (one closed
 * loop, in walk order), or `null` when the loop encloses no area, a
 * half-edge has no origin, or an arc does not lie in the loop's plane.
 * `normal` is the loop's plane normal; its sign does not matter.
 *
 * Exact per edge kind. The region is a fan from a reference point `O`
 * (the loop's first origin), with each edge contributing its signed
 * sliver:
 *   - line: the triangle `(O, P₀, P₁)`.
 *   - arc: the triangles `(O, P₀, c)` and `(O, c, P₁)` plus the signed
 *     circular sector at the arc's center `c`. The sector's area is
 *     `½r²φ` and its centroid is `4r·sin(|φ|/2) / (3|φ|)` from `c` along
 *     the arc's midpoint direction; a full circle's is `c`.
 *   - ellipse (ADR-107): the same two triangles plus the elliptic sector
 *     at its center, `½·|U × V|·φ` (the circle's sector times the
 *     stretch), whose centroid is the image of the circle sector's
 *     (`ellipseSectorCentroid`: affine maps keep centroids).
 *   - cubic Bézier: `∮ ½((p − O) × p′)·n̂` and the matching moment are
 *     polynomials in `t` of degree ≤ 8, so 5-point Gauss–Legendre is
 *     exact.
 *   - anything else (rational / general Bézier, surface trims): the
 *     edge's dense tessellation, fanned as triangles.
 *
 * @internal
 */
export function loopAreaCentroid(edges: readonly HalfEdge[], normal: Vector3): Vector3 | null {
    if (edges.length === 0) return null;
    const n = unitNormal(normal);
    if (!n) return null;

    const O = originOf(edges[0]);
    if (!O) return null;

    let extent = 0;
    for (const he of edges) extent = Math.max(extent, he.vertex.position.distanceTo(O));

    let area = 0;
    const moment = new Vector3();
    const a = new Vector3();
    const b = new Vector3();
    const cross = new Vector3();

    /** Signed triangle `(O, p, q)`. */
    const addTriangle = (p: Vector3, q: Vector3): void => {
        a.subVectors(p, O);
        b.subVectors(q, O);
        const t = 0.5 * cross.crossVectors(a, b).dot(n);
        if (t === 0) return;
        area += t;
        moment.addScaledVector(O, t / 3).addScaledVector(p, t / 3).addScaledVector(q, t / 3);
    };

    const addArc = (he: HalfEdge, arc: ArcCurve, p0: Vector3, p1: Vector3): boolean => {
        const align = arcAlignment(arc, n);
        if (align === 0) return false;
        extent = Math.max(extent, arc.center.distanceTo(O) + arc.radius);
        const walk = arcWalksForward(he, arc, p0) ? 1 : -1;
        // `pointOnArc` turns counter-clockwise about `arc.normal` as the
        // angle grows, so the sector's signed sweep about `n` is:
        const phi = arc.sweepAngle * Math.sign(align) * walk;
        addTriangle(p0, arc.center);
        addTriangle(arc.center, p1);
        const absPhi = Math.abs(phi);
        if (absPhi === 0) return true;
        const sectorArea = 0.5 * arc.radius * arc.radius * phi;
        const toMid = pointOnArc(arc, 0.5).sub(arc.center);
        const len = toMid.length();
        const d = (4 * arc.radius * libm.sin(absPhi / 2)) / (3 * absPhi);
        const sectorCentroid = arc.center.clone();
        if (len > 0) sectorCentroid.addScaledVector(toMid, d / len);
        area += sectorArea;
        moment.addScaledVector(sectorCentroid, sectorArea);
        return true;
    };

    const addEllipse = (he: HalfEdge, e: EllipseCurve, p0: Vector3, p1: Vector3): boolean => {
        const align = ellipseAlignment(e, n);
        if (align === 0) return false;
        extent = Math.max(extent, e.center.distanceTo(O) + ellipseMajorRadius(e));
        const walk = arcWalksForward(he, e, p0) ? 1 : -1;
        addTriangle(p0, e.center);
        addTriangle(e.center, p1);
        // `θ` turns counter-clockwise about `U × V` as it grows.
        const sectorArea = 0.5 * new Vector3().crossVectors(e.axisU, e.axisV).length()
            * e.sweepAngle * Math.sign(align) * walk;
        if (sectorArea === 0) return true;
        area += sectorArea;
        moment.addScaledVector(ellipseSectorCentroid(e), sectorArea);
        return true;
    };

    const addBezier = (bez: BezierCurve, p0: Vector3, p1: Vector3): void => {
        const c = bez.controls;
        const forward = c[0].distanceToSquared(p0) <= c[0].distanceToSquared(p1);
        for (const ctl of c) extent = Math.max(extent, ctl.distanceTo(O));
        const p = new Vector3();
        const dp = new Vector3();
        for (let k = 0; k < GL5_NODES.length; k++) {
            const t = forward ? GL5_NODES[k] : 1 - GL5_NODES[k];
            bezierPoint(c, t, p);
            bezierDerivative(c, t, dp);
            if (!forward) dp.negate();
            // The fan's infinitesimal triangle (O, p, p + dp): area
            // ½((p − O) × dp)·n, centroid (O + 2p)/3.
            const da = 0.5 * cross.crossVectors(a.subVectors(p, O), dp).dot(n) * GL5_WEIGHTS[k];
            area += da;
            moment.addScaledVector(O, da / 3).addScaledVector(p, (2 * da) / 3);
        }
    };

    const addPolyline = (he: HalfEdge): void => {
        // `extent > 0` here: a zero budget would subdivide without bound.
        const pts = tessellateHalfEdge(he, containmentChordDeviation(extent));
        for (let i = 0; i + 1 < pts.length; i++) addTriangle(pts[i], pts[i + 1]);
    };

    for (const he of edges) {
        const p0 = originOf(he);
        if (!p0) return null;
        const p1 = he.vertex.position;
        const curve = he.curve;
        if (curve.type !== 'line' && curve.type !== 'arc' && curve.type !== 'ellipse'
            && curve.type !== 'bezier-cubic' && !(extent > 0)) return null;
        if (curve.type === 'line') {
            addTriangle(p0, p1);
        } else if (curve.type === 'arc') {
            if (!addArc(he, curve, p0, p1)) return null;
        } else if (curve.type === 'ellipse') {
            if (!addEllipse(he, curve, p0, p1)) return null;
        } else if (curve.type === 'bezier-cubic') {
            addBezier(curve, p0, p1);
        } else {
            addPolyline(he);
        }
    }

    // Same area floor `detectFace` applies (|N| = 2A against AREA_REL·L²).
    if (area === 0 || (2 * area) ** 2 < degenerateAreaFloorSq(extent)) return null;
    const centroid = moment.divideScalar(area);
    return Number.isFinite(centroid.x + centroid.y + centroid.z) ? centroid : null;
}

/**
 * The one center every arc and ellipse (ADR-107) on the loop shares, or
 * `null` when the loop has neither, one does not lie in the loop's plane,
 * or two centers differ by more than the weld tolerance of the loop's
 * extent.
 *
 * @internal
 */
export function sharedArcCenter(edges: readonly HalfEdge[], normal: Vector3): Vector3 | null {
    const n = unitNormal(normal);
    if (!n) return null;
    let center: Vector3 | null = null;
    let extent = 0;
    const arcs: Array<ArcCurve | EllipseCurve> = [];
    for (const he of edges) {
        if (he.curve.type === 'arc') {
            const arc = he.curve;
            if (arcAlignment(arc, n) === 0) return null;
            arcs.push(arc);
            extent = Math.max(extent, 2 * arc.radius);
        } else if (he.curve.type === 'ellipse') {
            const e = he.curve;
            if (ellipseAlignment(e, n) === 0) return null;
            arcs.push(e);
            extent = Math.max(extent, 2 * ellipseMajorRadius(e));
        }
    }
    if (arcs.length === 0) return null;
    for (const he of edges) {
        const o = originOf(he);
        if (o) extent = Math.max(extent, o.distanceTo(arcs[0].center));
    }
    const tol = relativeCoincidenceTolerance(extent);
    for (const arc of arcs) {
        if (!center) center = arc.center.clone();
        else if (center.distanceTo(arc.center) > tol) return null;
    }
    return center;
}

/**
 * The point a tapered extrude or apex collapse of the loop scales about:
 * the shared arc or ellipse center, else the area centroid, else the vertex average
 * (see the module doc).
 *
 * @internal
 */
export function taperPivot(verts: readonly Vertex[], edges: readonly HalfEdge[], normal: Vector3): Vector3 {
    const pivot = sharedArcCenter(edges, normal) ?? loopAreaCentroid(edges, normal);
    if (pivot) return pivot;
    const avg = new Vector3();
    for (const v of verts) avg.add(v.position);
    return avg.divideScalar(Math.max(verts.length, 1));
}
