import { Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { normalizeArcBasis } from '../half-edge/EdgeCurve';
import { WELD_REL, relativeCoincidenceTolerance } from './ScaleRelativeTolerance';
import { UNIT_ZERO, UNIT_ZERO_SQ } from './tolerances/basis';
import { ARC_INTERSECTION_REL, ARC_SPAN_ANGLE_SLACK, LINE_CIRCLE_PLANE_REL, LINE_CIRCLE_ROOT_REL, RAY_PLANE_PARALLEL_DOT, ROUNDING_ZERO } from './tolerances/math';
import { boundedSegments } from './curveBudget';
import * as libm from './fdlibm';

export type { ArcCurve };

// ─── Evaluation ──────────────────────────────────────────────────

/**
 * Evaluate arc at parameter t in [0,1]. Returns 3D point.
 *
 * @internal
 */
export function pointOnArc(arc: ArcCurve, t: number): Vector3 {
    const sc = libm.sinCos(arc.startAngle + t * arc.sweepAngle), sn = sc[0], cs = sc[1];
    // The binormal into scratch: one allocation per point, the result.
    return new Vector3()
        .addScaledVector(arc.refAxis, cs)
        .addScaledVector(ARC_BINORMAL.crossVectors(arc.normal, arc.refAxis), sn)
        .multiplyScalar(arc.radius)
        .add(arc.center);
}
const ARC_BINORMAL = new Vector3();

/**
 * Unit tangent vector at parameter t (direction of increasing t).
 *
 * @internal
 */
export function arcTangentAt(arc: ArcCurve, t: number): Vector3 {
    const angle = arc.startAngle + t * arc.sweepAngle;
    const n = arc.normal, r = arc.refAxis;
    const bx = n.y * r.z - n.z * r.y, by = n.z * r.x - n.x * r.z, bz = n.x * r.y - n.y * r.x;
    // refAxis ∥ normal: no plane, so zero as `bezierTangentAt`.
    if (bx * bx + by * by + bz * bz < UNIT_ZERO_SQ) return new Vector3(0, 0, 0);
    const sign = Math.sign(arc.sweepAngle) || 1;
    const sn = -libm.sin(angle), cs = libm.cos(angle);
    const tan = new Vector3(
        (0 + r.x * sn + bx * cs) * sign,
        (0 + r.y * sn + by * cs) * sign,
        (0 + r.z * sn + bz * cs) * sign,
    );
    const len = tan.length();
    return len < UNIT_ZERO ? tan.setScalar(0) : tan.divideScalar(len);
}

/**
 * Total arc length = radius * |sweepAngle|
 *
 * @internal
 */
export function arcLength(arc: ArcCurve): number {
    return arc.radius * Math.abs(arc.sweepAngle);
}

/**
 * Arc length from t=0 to parameter t.
 *
 * @internal
 */
export function arcLengthAtParameter(arc: ArcCurve, t: number): number {
    return arc.radius * Math.abs(arc.sweepAngle * t);
}

/**
 * Inverse: parameter t from arc length measured from t=0.
 *
 * @internal
 */
export function parameterAtArcLength(arc: ArcCurve, length: number): number {
    const total = arcLength(arc);
    // ADR-083: zero sentinel — guards the division below, not a size test.
    if (total < UNIT_ZERO) return 0;
    return Math.max(0, Math.min(1, length / total));
}

// ─── Angle helpers ──────────────────────────────────────────────

/**
 * Convert a 3D point to an angle in the arc's local frame.
 *
 * @internal
 */
export function pointToArcAngle(arc: ArcCurve, point: Vector3): number {
    const n = arc.normal, r = arc.refAxis;
    const vx = point.x - arc.center.x, vy = point.y - arc.center.y, vz = point.z - arc.center.z;
    const bx = n.y * r.z - n.z * r.y, by = n.z * r.x - n.x * r.z, bz = n.x * r.y - n.y * r.x;
    return libm.atan2(vx * bx + vy * by + vz * bz, vx * r.x + vy * r.y + vz * r.z);
}

/**
 * Angular slack (radians) at the two ends of an arc's span, shared by
 * {@link isAngleInArcSpan} and {@link angleToParameter} so both read an
 * angle a hair outside either end as that end.
 */
const SPAN_ANGLE_EPS = ARC_SPAN_ANGLE_SLACK;

/**
 * Check if angle falls within [startAngle, startAngle + sweepAngle].
 *
 * @internal
 */
export function isAngleInArcSpan(
    angle: number,
    startAngle: number,
    sweepAngle: number,
): boolean {
    if (Math.abs(sweepAngle) < UNIT_ZERO) return false;

    // Normalize delta into [0, 2*PI)
    let delta = angle - startAngle;
    const TWO_PI = 2 * Math.PI;
    delta = ((delta % TWO_PI) + TWO_PI) % TWO_PI;

    if (sweepAngle >= 0) {
        // CCW sweep: delta should be in [0, sweepAngle]. An angle a hair
        // before the start wraps to just under 2π; it is the start, as an
        // angle a hair past the end is the end.
        if (delta > TWO_PI - SPAN_ANGLE_EPS) return true;
        return delta <= sweepAngle + SPAN_ANGLE_EPS;
    } else {
        // CW sweep: flip delta to negative range
        if (delta > SPAN_ANGLE_EPS) delta -= TWO_PI;
        return delta >= sweepAngle - SPAN_ANGLE_EPS;
    }
}

/**
 * Convert an angle within the arc span to parameter t in [0,1].
 *
 * @internal
 */
export function angleToParameter(
    angle: number,
    startAngle: number,
    sweepAngle: number,
): number {
    if (Math.abs(sweepAngle) < UNIT_ZERO) return 0;

    const TWO_PI = 2 * Math.PI;
    let delta = angle - startAngle;
    delta = ((delta % TWO_PI) + TWO_PI) % TWO_PI;

    if (sweepAngle < 0) {
        if (delta > SPAN_ANGLE_EPS) delta -= TWO_PI;
    } else if (delta > TWO_PI - SPAN_ANGLE_EPS) {
        // A hair before the start (see `isAngleInArcSpan`): the start.
        delta -= TWO_PI;
    }
    return Math.max(0, Math.min(1, delta / sweepAngle));
}

/**
 * Arc midpoint (at t=0.5).
 *
 * @internal
 */
export function arcMidpoint(arc: ArcCurve): Vector3 {
    return pointOnArc(arc, 0.5);
}

// ─── Nearest Point / Projection ─────────────────────────────────

/**
 * Nearest point on arc to a 3D query point.
 *
 * 1. Project point onto arc plane
 * 2. Get angle from center to projected point
 * 3. If angle is within arc span, nearest is on arc at that angle
 * 4. Otherwise, compare distances to both endpoints, return closer
 * If point is at center, return midpoint.
 * @internal
 */
export function nearestPointOnArc(
    arc: ArcCurve,
    point: Vector3,
): { point: Vector3; t: number; distance: number } {
    // Project point onto arc plane
    const toPoint = new Vector3().subVectors(point, arc.center);
    const normalDist = toPoint.dot(arc.normal);
    const projected = new Vector3().copy(point).addScaledVector(arc.normal, -normalDist);

    // Vector from center to projected point in arc plane
    const inPlane = new Vector3().subVectors(projected, arc.center);
    const inPlaneDist = inPlane.length();

    // If at center, return midpoint. ADR-083 D2: "at the center" is
    // relative to the radius (the old absolute 1e-12 at unit radius).
    if (inPlaneDist < UNIT_ZERO * arc.radius || inPlaneDist === 0) {
        const mid = arcMidpoint(arc);
        return { point: mid, t: 0.5, distance: point.distanceTo(mid) };
    }

    // Get angle of projected point
    const angle = pointToArcAngle(arc, projected);

    if (isAngleInArcSpan(angle, arc.startAngle, arc.sweepAngle)) {
        // Nearest point is on the arc at this angle
        const t = angleToParameter(angle, arc.startAngle, arc.sweepAngle);
        const arcPt = pointOnArc(arc, t);
        return { point: arcPt, t, distance: point.distanceTo(arcPt) };
    }

    // Compare endpoints
    const startPt = pointOnArc(arc, 0);
    const endPt = pointOnArc(arc, 1);
    const dStart = point.distanceTo(startPt);
    const dEnd = point.distanceTo(endPt);

    if (dStart <= dEnd) {
        return { point: startPt, t: 0, distance: dStart };
    } else {
        return { point: endPt, t: 1, distance: dEnd };
    }
}

/**
 * Nearest point on arc to a 3D ray.
 * 1. Intersect ray with arc plane
 * 2. If parallel, find closest approach point on the plane
 * 3. Use nearestPointOnArc on the resulting point
 * @internal
 */
export function nearestPointOnArcToRay(
    arc: ArcCurve,
    rayOrigin: Vector3,
    rayDirection: Vector3,
): { point: Vector3; t: number; distance: number } | null {
    const dir = rayDirection.clone().normalize();
    const denom = dir.dot(arc.normal);

    let planePoint: Vector3;

    if (Math.abs(denom) > RAY_PLANE_PARALLEL_DOT) {
        // Ray intersects arc plane
        const toCenter = new Vector3().subVectors(arc.center, rayOrigin);
        const tRay = toCenter.dot(arc.normal) / denom;
        // Use closest point on ray even if behind origin
        const tClamped = Math.max(0, tRay);
        planePoint = rayOrigin.clone().addScaledVector(dir, tClamped);
    } else {
        // Ray is parallel to arc plane — project ray origin onto plane
        const toOrigin = new Vector3().subVectors(rayOrigin, arc.center);
        const dist = toOrigin.dot(arc.normal);
        planePoint = rayOrigin.clone().addScaledVector(arc.normal, -dist);
    }

    const result = nearestPointOnArc(arc, planePoint);

    // Now find closest point on ray to the arc point
    const toArcPt = new Vector3().subVectors(result.point, rayOrigin);
    const tRayFinal = Math.max(0, toArcPt.dot(dir));
    const rayPt = rayOrigin.clone().addScaledVector(dir, tRayFinal);
    const distance = rayPt.distanceTo(result.point);

    return { point: result.point, t: result.t, distance };
}

// ─── Intersections ──────────────────────────────────────────────

/**
 * The default slack of {@link intersectLineArc} / {@link intersectArcArc}:
 * dimensionless (ADR-083 D1). Parameter and angle tests take it as given,
 * length tests take it times the arc radius (to the power of their
 * dimension), so at unit radius every gate is the absolute `1e-8` it was.
 * @internal
 */
export const ARC_INTERSECT_REL = ARC_INTERSECTION_REL;

/**
 * Line segment <-> arc intersection, in 3D. Returns 0, 1, or 2 hits.
 *
 * Works by projecting the line onto the arc's plane, solving the quadratic
 * for the circle, then keeping a root only where the LINE itself is within
 * `planeTolerance` of the plane there, and within the line's span and the
 * arc's. A line in the arc's plane gets up to two hits; a line crossing the
 * plane gets at most the one where it passes through the circle; a line
 * clear of the plane gets none. (Until 2026-10-03 the plane test compared
 * against the larger end distance and so never rejected: a line 5 units
 * above a circle "hit" it twice.) A line perpendicular to the plane, whose
 * projection is a point, is tested where it crosses the plane.
 *
 * @param tolerance - Root-finding slack, DIMENSIONLESS (ADR-083 D1): the
 *   slack on the segment parameter as given, and, scaled by the arc's
 *   radius `r`, on the discriminant (`· r⁴`, it is a length⁴) and the
 *   tangency test (`· r²`). At unit radius these are the old absolute
 *   `1e-8`s.
 * @param planeTolerance - How far from the arc's plane a hit may lie (a
 *   length). The cutter passes its weld tolerance; the default is
 *   `tolerance · r`.
 * @internal
 */
export function intersectLineArc(
    lineStart: Vector3,
    lineEnd: Vector3,
    arc: ArcCurve,
    tolerance: number = ARC_INTERSECT_REL,
    planeTolerance: number = tolerance * arc.radius,
): { point: Vector3; tLine: number; tArc: number }[] {
    const results: { point: Vector3; tLine: number; tArc: number }[] = [];
    // ADR-083 D2: the [L⁴] discriminant takes the dimensionless slack
    // times the radius to its power.
    const r2 = arc.radius * arc.radius;
    const discSlack = tolerance * r2 * r2;

    // Check if line endpoints are approximately in the arc plane
    const d1 = new Vector3().subVectors(lineStart, arc.center).dot(arc.normal);
    const d2 = new Vector3().subVectors(lineEnd, arc.center).dot(arc.normal);

    // Project line onto arc plane
    const ls2d = new Vector3().copy(lineStart).addScaledVector(arc.normal, -d1);
    const le2d = new Vector3().copy(lineEnd).addScaledVector(arc.normal, -d2);

    // Direction vector of projected line
    const d = new Vector3().subVectors(le2d, ls2d);
    // f = lineStart_projected - center
    const f = new Vector3().subVectors(ls2d, arc.center);

    const a = d.dot(d);
    const b = 2 * f.dot(d);
    const c = f.dot(f) - arc.radius * arc.radius;

    const discriminant = b * b - 4 * a * c;

    // ADR-083 D2: `a` is the projected length² and `d1 − d2` a length,
    // so both zero tests take the radius (the old 1e-15 at unit radius).
    if (a < ROUNDING_ZERO * r2 || a === 0) {
        // The line is perpendicular to the plane (its projection is a
        // point): it meets the circle only where it crosses the plane,
        // and only if that point is on the circle.
        if (Math.abs(d1 - d2) < ROUNDING_ZERO * arc.radius || d1 === d2) return results; // a degenerate line
        const s = d1 / (d1 - d2);
        if (s < -tolerance || s > 1 + tolerance) return results;
        const sClamped = Math.max(0, Math.min(1, s));
        const pt3d = lineStart.clone().lerp(lineEnd, sClamped);
        const radial = new Vector3().subVectors(pt3d, arc.center)
            .addScaledVector(arc.normal, -(d1 + sClamped * (d2 - d1)));
        if (Math.abs(radial.length() - arc.radius) > planeTolerance) return results;
        const angle = pointToArcAngle(arc, pt3d);
        if (!isAngleInArcSpan(angle, arc.startAngle, arc.sweepAngle)) return results;
        results.push({ point: pt3d, tLine: sClamped, tArc: angleToParameter(angle, arc.startAngle, arc.sweepAngle) });
        return results;
    }
    if (discriminant < -discSlack) return results;

    // A tangent contact. `discriminant / 4a` is r² − p², p the center's
    // distance from the line, so the line dips into the circle by about
    // (r² − p²) / 2r. Rounded, a touch gives two roots √ε apart either side
    // of the true point (a circle through a corner, tangent to one of its
    // edges, met the edge a hair off the corner); a dip within the slack
    // times the radius is one root, at the foot of the center.
    const roots = discriminant <= 4 * a * tolerance * r2
        ? [-b / (2 * a)]
        : [(-b - Math.sqrt(discriminant)) / (2 * a), (-b + Math.sqrt(discriminant)) / (2 * a)];

    for (const s of roots) {
        if (s < -tolerance || s > 1 + tolerance) continue;
        const sClamped = Math.max(0, Math.min(1, s));

        // Point on the projected line
        const pt2d = new Vector3().copy(ls2d).addScaledVector(d, sClamped);

        // The line itself must be at the circle here, not only its
        // shadow on the plane: its distance from the plane at this
        // parameter (linear along the line) is the 3D miss distance.
        const planeDist = d1 + sClamped * (d2 - d1);
        if (Math.abs(planeDist) > planeTolerance) continue;

        // Check angle within arc span
        const angle = pointToArcAngle(arc, pt2d);
        if (!isAngleInArcSpan(angle, arc.startAngle, arc.sweepAngle)) continue;

        const tArc = angleToParameter(angle, arc.startAngle, arc.sweepAngle);

        // Actual 3D point on the line
        const lineDir = new Vector3().subVectors(lineEnd, lineStart);
        const pt3d = lineStart.clone().addScaledVector(lineDir, sClamped);

        results.push({ point: pt3d, tLine: sClamped, tArc });
    }

    return results;
}

/**
 * Arc <-> arc intersection. Returns 0, 1, or 2 hits.
 *
 * Closes an earlier bug. The coplanar gate uses `Math.abs(normalDot)` so
 * antiparallel-normal arcs (`rawDot ≈ -1`) correctly route to the
 * coplanar branch. But arc2's parameterization uses
 * `binormal_2 = normal_2 × refAxis_2`, which flips sign relative to arc1
 * when normals are antiparallel. That sign flip propagates into
 * `intersectCoplanarArcs`'s downstream `pointToArcAngle` /
 * `isAngleInArcSpan` checks, which then operate on a frame that is
 * inconsistent with arc1's. The result is that arcs which lie in the
 * same plane but were authored with the opposite-direction normal
 * are evaluated in a non-canonical frame — fragile to small parameter
 * choices and unnecessarily coupled to the opaque-input representation.
 *
 * Fix: when `rawDot < 0`, internally rewrite arc2 with arc1's normal
 * direction AND negate its `startAngle` and `sweepAngle`. This is a
 * representation-preserving canonicalization — the binormal flips, so
 * every angle flips with it (`θ → −θ`), and parameter t maps to the same
 * physical point (negating the sweep alone mirrors the span about the
 * reference axis: a half circle starting at a quarter turn was read as
 * the other half, ABC 00078866), so the traced curve is identical (Hoschek & Lasser,
 * "Fundamentals of CAGD" §3.6 — planar curve intersection factors out
 * orientation and operates on point-set intersections, not on the
 * parameterization). The output hits are unchanged for any case where
 * the original code returned the correct geometric result; the rewrite
 * just ensures the downstream span check operates in a canonical
 * frame regardless of how the caller chose to specify the arc.
 *
 * The standard "reverse one arc's sweep direction" trick for handling
 * opposite-winding planar curves is well-established in CAGD; the
 * comment is kept in code so the next reader doesn't second-guess
 * the seemingly redundant rewrite.
 * @internal
 */
export function intersectArcArc(
    arc1: ArcCurve,
    arc2: ArcCurve,
    tolerance: number = ARC_INTERSECT_REL,
): { point: Vector3; tArc1: number; tArc2: number }[] {
    // ADR-083 D1/D2: `tolerance` is dimensionless. It gates `1 − |n₁·n₂|`
    // and `|n₁ × n₂|` as given; every length test (plane distance, center
    // distance, radii, chord half-height, hit agreement) takes it times
    // the larger radius, the old absolute value at unit radius.
    const lengthTol = tolerance * Math.max(arc1.radius, arc2.radius);
    // Check if arcs are coplanar
    const rawDot = arc1.normal.dot(arc2.normal);
    const normalDot = Math.abs(rawDot);
    const planeDist = Math.abs(
        new Vector3().subVectors(arc2.center, arc1.center).dot(arc1.normal),
    );

    if (normalDot > 1 - tolerance && planeDist < lengthTol) {
        // Coplanar case: standard circle-circle intersection. When the
        // normals are antiparallel, rewrite arc2 with arc1's normal
        // direction (the representation-preserving rewrite documented
        // above) before dispatching, so the coplanar math operates in
        // a single consistent frame.
        if (rawDot < 0) {
            const arc2Canonical: ArcCurve = {
                type: 'arc',
                center: arc2.center,
                normal: arc2.normal.clone().negate(),
                radius: arc2.radius,
                startAngle: -arc2.startAngle,
                sweepAngle: -arc2.sweepAngle,
                refAxis: arc2.refAxis,
            };
            return intersectCoplanarArcs(arc1, arc2Canonical, lengthTol);
        }
        return intersectCoplanarArcs(arc1, arc2, lengthTol);
    }

    // Non-coplanar case: intersect the two planes to get a line,
    // then intersect that line with each arc
    return intersectNonCoplanarArcs(arc1, arc2, tolerance, lengthTol);
}

/** `tolerance` is a length here: {@link intersectArcArc}'s `lengthTol`. */
function intersectCoplanarArcs(
    arc1: ArcCurve,
    arc2: ArcCurve,
    tolerance: number,
): { point: Vector3; tArc1: number; tArc2: number }[] {
    const results: { point: Vector3; tArc1: number; tArc2: number }[] = [];

    const centerDiff = new Vector3().subVectors(arc2.center, arc1.center);
    const d = centerDiff.length();
    const r1 = arc1.radius;
    const r2 = arc2.radius;

    // No intersection cases
    if (d > r1 + r2 + tolerance) return results; // too far
    if (d < Math.abs(r1 - r2) - tolerance) return results; // one inside other
    if (d < tolerance && Math.abs(r1 - r2) < tolerance) return results; // coincident

    // a = distance from center1 along center-center line to radical line
    const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    const hSq = r1 * r1 - a * a;
    const h = hSq > 0 ? Math.sqrt(hSq) : 0;

    // Unit vector from center1 to center2
    const e = centerDiff.clone().normalize();
    // Perpendicular in the arc plane
    const ePerp = new Vector3().crossVectors(arc1.normal, e).normalize();

    // Midpoint on radical line
    const midPt = arc1.center.clone().addScaledVector(e, a);

    const candidates: Vector3[] = [];
    if (h < tolerance) {
        // Tangent (1 intersection)
        candidates.push(midPt);
    } else {
        candidates.push(midPt.clone().addScaledVector(ePerp, h));
        candidates.push(midPt.clone().addScaledVector(ePerp, -h));
    }

    for (const pt of candidates) {
        const angle1 = pointToArcAngle(arc1, pt);
        const angle2 = pointToArcAngle(arc2, pt);

        if (
            isAngleInArcSpan(angle1, arc1.startAngle, arc1.sweepAngle) &&
            isAngleInArcSpan(angle2, arc2.startAngle, arc2.sweepAngle)
        ) {
            const tArc1 = angleToParameter(angle1, arc1.startAngle, arc1.sweepAngle);
            const tArc2 = angleToParameter(angle2, arc2.startAngle, arc2.sweepAngle);
            results.push({ point: pt, tArc1, tArc2 });
        }
    }

    return results;
}

function intersectNonCoplanarArcs(
    arc1: ArcCurve,
    arc2: ArcCurve,
    tolerance: number,
    lengthTol: number,
): { point: Vector3; tArc1: number; tArc2: number }[] {
    const results: { point: Vector3; tArc1: number; tArc2: number }[] = [];

    // Direction of the plane-plane intersection line
    const lineDir = new Vector3().crossVectors(arc1.normal, arc2.normal);
    if (lineDir.length() < tolerance) return results; // parallel planes
    lineDir.normalize();

    // Find a point on the intersection line
    // Plane1: n1 . (P - c1) = 0  =>  n1.P = n1.c1
    // Plane2: n2 . (P - c2) = 0  =>  n2.P = n2.c2
    const d1 = arc1.normal.dot(arc1.center);
    const d2 = arc2.normal.dot(arc2.center);

    // Solve for a point on the line using the pseudo-inverse approach
    // We need a point P such that n1.P = d1 and n2.P = d2
    // P = d1*n1 + d2*n2 + t*(n1 x n2), solve for the right t to satisfy both
    const n1 = arc1.normal;
    const n2 = arc2.normal;
    const n1n1 = n1.dot(n1); // = 1
    const n2n2 = n2.dot(n2); // = 1
    const n1n2 = n1.dot(n2);
    const det = n1n1 * n2n2 - n1n2 * n1n2;
    if (Math.abs(det) < ROUNDING_ZERO) return results;

    const c1 = (d1 * n2n2 - d2 * n1n2) / det;
    const c2 = (d2 * n1n1 - d1 * n1n2) / det;
    const linePoint = new Vector3()
        .addScaledVector(n1, c1)
        .addScaledVector(n2, c2);

    // Now intersect this line with each circle
    // For circle 1: |linePoint + s*lineDir - center1|^2 = r1^2
    const hits1 = lineCircleIntersections(linePoint, lineDir, arc1);
    const hits2 = lineCircleIntersections(linePoint, lineDir, arc2);

    // Find mutual hits
    for (const h1 of hits1) {
        for (const h2 of hits2) {
            if (h1.point.distanceTo(h2.point) < lengthTol) {
                results.push({
                    point: h1.point.clone(),
                    tArc1: h1.tArc,
                    tArc2: h2.tArc,
                });
            }
        }
    }

    return results;
}

/** Intersect an infinite line with a full circle, returning hits that are within the arc span. */
function lineCircleIntersections(
    linePoint: Vector3,
    lineDir: Vector3,
    arc: ArcCurve,
): { point: Vector3; tArc: number }[] {
    const results: { point: Vector3; tArc: number }[] = [];

    const f = new Vector3().subVectors(linePoint, arc.center);
    // Project out the normal component (work in the arc plane)
    const fInPlane = f.clone().addScaledVector(arc.normal, -f.dot(arc.normal));
    const dInPlane = lineDir.clone().addScaledVector(arc.normal, -lineDir.dot(arc.normal));

    const a = dInPlane.dot(dInPlane);
    const b = 2 * fInPlane.dot(dInPlane);
    const c = fInPlane.dot(fInPlane) - arc.radius * arc.radius;

    // ADR-083 D2: with a unit `lineDir`, `disc` is a length² and `√disc` a
    // length, so their slacks scale with the radius (the old absolute
    // values at unit radius); `a` is a sine², dimensionless.
    const r = arc.radius;
    const disc = b * b - 4 * a * c;
    if (disc < -LINE_CIRCLE_ROOT_REL * r * r || a < ROUNDING_ZERO) return results;

    const sqrtDisc = Math.sqrt(Math.max(0, disc));
    const params = [(-b - sqrtDisc) / (2 * a), (-b + sqrtDisc) / (2 * a)];

    // Deduplicate tangent
    if (Math.abs(sqrtDisc) < LINE_CIRCLE_ROOT_REL * r) params.length = 1;

    for (const s of params) {
        const pt = linePoint.clone().addScaledVector(lineDir, s);
        // Verify the point is actually on the arc plane
        const planeDist = Math.abs(
            new Vector3().subVectors(pt, arc.center).dot(arc.normal),
        );
        if (planeDist > LINE_CIRCLE_PLANE_REL * r) continue;

        const angle = pointToArcAngle(arc, pt);
        if (isAngleInArcSpan(angle, arc.startAngle, arc.sweepAngle)) {
            const tArc = angleToParameter(angle, arc.startAngle, arc.sweepAngle);
            results.push({ point: pt, tArc });
        }
    }

    return results;
}

// ─── Splitting ──────────────────────────────────────────────────

/**
 * Split arc at parameter t into two sub-arcs [before, after].
 *
 * @internal
 */
export function splitArcAtParameter(arc: ArcCurve, t: number): [ArcCurve, ArcCurve] {
    const splitAngle = arc.startAngle + t * arc.sweepAngle;
    // Both sub-arcs inherit the parent's `(normal, refAxis)` basis;
    // re-normalize on construction so accumulated drift from a chain
    // of splits / transforms does not propagate.
    const before = normalizeArcBasis({
        type: 'arc',
        center: arc.center.clone(),
        normal: arc.normal.clone(),
        radius: arc.radius,
        startAngle: arc.startAngle,
        sweepAngle: t * arc.sweepAngle,
        refAxis: arc.refAxis.clone(),
    });
    const after = normalizeArcBasis({
        type: 'arc',
        center: arc.center.clone(),
        normal: arc.normal.clone(),
        radius: arc.radius,
        startAngle: splitAngle,
        sweepAngle: (1 - t) * arc.sweepAngle,
        refAxis: arc.refAxis.clone(),
    });
    return [before, after];
}

/**
 * Angular agreement band for the "same underlying circle" test — the
 * dimensionless half of {@link arcsShareCircle}.
 *
 * DIMENSIONAL CLASSIFICATION (ADR-083 D1). The gated quantity is
 * `1 − |n₁ · n₂|` between two **unit** plane normals: a normalized dot, hence
 * **dimensionless**. It therefore stays an ABSOLUTE constant. Multiplying it
 * by an operand length scale would be the exact D1 error the ADR exists to
 * catch (it would make two coplanar millimeter arcs harder to recognize than
 * two coplanar kilometer arcs, which is geometric nonsense — the planes are
 * either parallel or they are not, and that has nothing to do with size).
 *
 * `1e-12`: because `1 − |cos θ| ≈ θ²/2`, this admits `θ ≲ 1.4e-6` rad. The
 * arcs this predicate is built for are sub-arcs from
 * {@link splitArcAtParameter}, whose normals are a `clone()` of the parent's
 * put through the same {@link normalizeArcBasis} Gram–Schmidt chain — so they
 * agree to round-off (`1 − |dot|` of order `1e-31`) and the band has ~19
 * orders of headroom. At the other end, `1.4e-6` rad is roughly three orders
 * below the tightest angular distinction an author can express, so two arcs a
 * user drew on deliberately different planes never collide.
 * @internal
 */
export const ARC_AXIS_PARALLEL_EPS = UNIT_ZERO;

/**
 * Structural "same underlying circle" test: do two arcs lie on ONE circle,
 * with their sweep intervals allowed to differ?
 *
 * Two arcs share a circle when their **centers coincide**, their **radii
 * agree**, and their **plane normals are parallel** (either orientation —
 * a circle is the same circle traversed either way). `startAngle` and
 * `sweepAngle` are deliberately NOT compared: differing intervals on a shared
 * circle is exactly what {@link splitArcAtParameter} produces, and recognizing
 * that relationship is the point of this predicate.
 *
 * WHY THIS EXISTS. `HalfEdgeMesh.findEdgeContaining` documents a
 * pass that prefers half-edges sharing the caller's curve, so a hit that
 * outlived a split can be re-resolved onto the *same* geometry rather than
 * onto any unrelated edge that happens to pass through the point. Object
 * identity cannot express that relationship: `splitEdge` assigns the two
 * halves **freshly-constructed** sub-arc objects, so after a split no
 * half-edge holds the pre-split curve by reference and a
 * `curve === preferredCurve` test can never match. The relationship that
 * *does* survive a split is structural, and this is it.
 *
 * TOLERANCE (ADR-083). Two bands, at two different dimensions:
 *
 *  - **Center distance and radius difference carry [L]** ⇒ scale-relative,
 *    via the existing {@link relativeCoincidenceTolerance} (`WELD_REL · L`).
 *    No new constant is minted: this is a kernel-internal coincidence of two
 *    length measures, precisely the family `WELD_REL` was calibrated for
 *    ("above float noise, below any authorable feature size"). The looser
 *    `LINEAR_REL` (the *user-facing authoring* band) is deliberately NOT used
 *    — the error asymmetry runs the tight way: a false positive here selects
 *    the wrong edge, while a false negative merely falls through to the
 *    caller's existing any-edge pass, which is lossless.
 *  - **Axis agreement is a normalized dot** ⇒ dimensionless, absolute; see
 *    {@link ARC_AXIS_PARALLEL_EPS}.
 *
 * The operand length scale `L` is the arcs' own extent — the larger
 * **diameter**, `2·max(r₁, r₂)`. That is operand-first per ADR-083 D2 and
 * follows the precedent set by an earlier `containmentOperandScale`, which
 * widens a face's corner AABB by `2·radius` per arc boundary precisely because
 * an arc's extent is not readable from a corner set. Degenerate operands
 * (`L ≤ 0` — both radii zero) fall back to exact equality rather than
 * deriving a zero band.
 *
 * @param a - First arc.
 * @param b - Second arc.
 * @param rel - Dimensionless relative constant for the two [L] bands.
 *   Defaults to `WELD_REL`; exposed so a caller with a genuinely different
 *   coincidence contract can say so explicitly rather than silently.
 * @returns `true` when both arcs lie on the same circle.
 * @internal
 */
export function arcsShareCircle(
    a: ArcCurve,
    b: ArcCurve,
    rel: number = WELD_REL,
): boolean {
    // Dimensionless first — cheapest, and the most discriminating for the
    // co-centric / co-radial-but-different-plane case.
    const nA = a.normal;
    const nB = b.normal;
    // `|dot|`: opposite normals describe the same plane (and the same circle).
    if (1 - Math.abs(nA.dot(nB)) > ARC_AXIS_PARALLEL_EPS) return false;

    // [L] band, operand-first: the arcs' own extent is the larger diameter.
    const scale = 2 * Math.max(a.radius, b.radius);
    if (!(scale > 0)) {
        // Degenerate (both radii zero / non-finite): no honest scale to
        // relativize against, so demand exact agreement.
        return a.radius === b.radius && a.center.equals(b.center);
    }
    // `rel · L` — at the default `rel` this is exactly
    // `relativeCoincidenceTolerance(scale)`, the ADR-083 D2 canonical form.
    const band = rel === WELD_REL ? relativeCoincidenceTolerance(scale) : rel * scale;

    if (Math.abs(a.radius - b.radius) > band) return false;
    if (a.center.distanceToSquared(b.center) > band * band) return false;
    return true;
}

// ─── Construction ───────────────────────────────────────────────

/**
 * Construct arc from 3 non-collinear 3D points (start, through, end).
 * The arc goes from start through `through` to end.
 * @internal
 */
export function arcFromThreePoints(
    start: Vector3,
    through: Vector3,
    end: Vector3,
): ArcCurve {
    // Plane normal
    const v1 = new Vector3().subVectors(through, start);
    const v2 = new Vector3().subVectors(end, start);
    const normal = new Vector3().crossVectors(v1, v2);
    // ADR-083 D2: |v1 × v2| is a length², so collinearity is judged
    // against the square of the points' spread (the old 1e-12 at unit
    // spread). The dimensionless bisector test below catches any nearer
    // case first, so this only names the error.
    const spread = Math.max(v1.length(), v2.length());
    if (spread === 0 || normal.length() < UNIT_ZERO * spread * spread) {
        throw new Error('Points are collinear; cannot define an arc');
    }
    normal.normalize();

    // Find circumcenter using perpendicular bisectors in the plane
    // Midpoints
    const m1 = new Vector3().addVectors(start, through).multiplyScalar(0.5);
    const m2 = new Vector3().addVectors(start, end).multiplyScalar(0.5);

    // Perpendicular bisector directions (in the plane)
    const d1 = new Vector3().crossVectors(v1, normal).normalize();
    const d2 = new Vector3().crossVectors(v2, normal).normalize();

    // Find intersection of two lines: m1 + s*d1 = m2 + t*d2
    // Solve for s using cross product method
    const m1m2 = new Vector3().subVectors(m2, m1);
    const d1xd2 = new Vector3().crossVectors(d1, d2);
    const denom = d1xd2.lengthSq();

    if (denom < ROUNDING_ZERO) {
        throw new Error('Degenerate perpendicular bisectors');
    }
    // s = (m1m2 x d2) . (d1 x d2) / |d1 x d2|^2
    const s = new Vector3().crossVectors(m1m2, d2).dot(d1xd2) / denom;

    const center = m1.clone().addScaledVector(d1, s);
    const radius = center.distanceTo(start);

    // refAxis: unit vector from center toward start
    const refAxis = new Vector3().subVectors(start, center).normalize();

    // startAngle is 0 by definition (refAxis points at start)
    const startAngle = 0;

    // Compute angles for through and end
    const binormal = new Vector3().crossVectors(normal, refAxis);

    const throughVec = new Vector3().subVectors(through, center);
    const throughAngle = libm.atan2(throughVec.dot(binormal), throughVec.dot(refAxis));

    const endVec = new Vector3().subVectors(end, center);
    const endAngle = libm.atan2(endVec.dot(binormal), endVec.dot(refAxis));

    // Determine sweep direction: the arc must pass through `through`
    // Normalize angles to [0, 2*PI)
    const TWO_PI = 2 * Math.PI;
    const tNorm = ((throughAngle % TWO_PI) + TWO_PI) % TWO_PI;
    const eNorm = ((endAngle % TWO_PI) + TWO_PI) % TWO_PI;

    let sweepAngle: number;

    // CCW sweep from 0: does it pass through tNorm before eNorm?
    if (tNorm <= eNorm) {
        // CCW works if tNorm is between 0 and eNorm
        sweepAngle = eNorm;
    } else {
        // tNorm > eNorm in CCW direction means we need to go past 2*PI
        // Check: does CW direction (negative sweep) pass through tNorm?
        // CW sweep: angles decrease from 0 (= 2*PI, 2*PI - delta, ...)
        // In CW, tNorm relative to 0 going backwards is (2*PI - tNorm)
        // and eNorm relative to 0 going backwards is (2*PI - eNorm)
        const tCW = TWO_PI - tNorm;
        const eCW = TWO_PI - eNorm;

        if (tCW <= eCW) {
            // CW works
            sweepAngle = -eCW;
        } else {
            // CCW with wrap
            sweepAngle = eNorm > 0 ? eNorm : eNorm + TWO_PI;
            // Verify through point is on this sweep
            if (tNorm > sweepAngle + ARC_SPAN_ANGLE_SLACK) {
                sweepAngle = eNorm + TWO_PI;
            }
        }
    }

    // Verify: through point should be within sweep
    if (!isAngleInArcSpan(throughAngle, startAngle, sweepAngle)) {
        // Flip direction
        if (sweepAngle > 0) {
            sweepAngle = sweepAngle - TWO_PI;
        } else {
            sweepAngle = sweepAngle + TWO_PI;
        }
    }

    // Construction passes through `normalizeArcBasis` so the
    // `(normal, refAxis)` invariant is established at the boundary
    // rather than relying on `arcFromThreePoints` callers to trust the
    // perpendicular-bisector math (which is robust but still
    // floating-point).
    return normalizeArcBasis({
        type: 'arc',
        center: center.clone(),
        normal: normal.clone(),
        radius,
        startAngle,
        sweepAngle,
        refAxis: refAxis.clone(),
    });
}

// ─── Tessellation ───────────────────────────────────────────────

/**
 * Tessellate arc into N evenly-spaced segments. Returns N+1 points.
 *
 * @internal
 */
export function tessellateArc(arc: ArcCurve, segments: number): Vector3[] {
    // 0 gave a NaN point, Infinity an endless loop.
    if (!Number.isInteger(segments) || segments < 1) throw new Error(`tessellateArc: segments must be a positive integer, got ${segments}`);
    const points: Vector3[] = [];
    for (let i = 0; i <= segments; i++) {
        points.push(pointOnArc(arc, i / segments));
    }
    return points;
}

/**
 * Adaptive tessellation: compute segments from max chordal deviation (sag).
 *
 * The sagitta of a chord subtending angle theta on a circle of radius r is:
 *   sag = r * (1 - cos(theta / 2))
 *
 * Solving for theta: theta = 2 * acos(1 - sag / r)
 * Number of segments = ceil(|sweepAngle| / theta)
 * @internal
 */
export function tessellateArcAdaptive(
    arc: ArcCurve,
    maxDeviation: number,
): Vector3[] {
    if (!(maxDeviation > 0)) throw new Error(`tessellateArcAdaptive: maxDeviation must be > 0, got ${maxDeviation}`);
    if (maxDeviation >= arc.radius) {
        // Even a single segment has less deviation
        return tessellateArc(arc, 1);
    }
    const thetaPerSeg = 2 * libm.acos(1 - maxDeviation / arc.radius);
    const segments = boundedSegments(Math.ceil(Math.abs(arc.sweepAngle) / thetaPerSeg));
    return tessellateArc(arc, segments);
}

/**
 * Compute bounding box of arc considering axis-aligned extrema within sweep.
 *
 * The arc can reach extrema along each world axis at specific angles.
 * For each axis, the extremum occurs where the derivative of the
 * projection onto that axis is zero.
 * @internal
 */
export function arcBoundingBox(arc: ArcCurve): { min: Vector3; max: Vector3 } {
    const binormal = new Vector3().crossVectors(arc.normal, arc.refAxis);

    // Start with endpoints
    const p0 = pointOnArc(arc, 0);
    const p1 = pointOnArc(arc, 1);

    const min = new Vector3(
        Math.min(p0.x, p1.x),
        Math.min(p0.y, p1.y),
        Math.min(p0.z, p1.z),
    );
    const max = new Vector3(
        Math.max(p0.x, p1.x),
        Math.max(p0.y, p1.y),
        Math.max(p0.z, p1.z),
    );

    // For each world axis (X=0, Y=1, Z=2), find critical angles
    // P(angle) = center + r * (cos(angle) * refAxis + sin(angle) * binormal)
    // d/d(angle) [P.axis_i] = r * (-sin(angle) * refAxis_i + cos(angle) * binormal_i) = 0
    // => tan(angle) = binormal_i / refAxis_i
    // => angle = atan2(binormal_i, refAxis_i)  (and angle + PI)

    const axes = [
        { ref: arc.refAxis.x, bin: binormal.x, ci: 0 },
        { ref: arc.refAxis.y, bin: binormal.y, ci: 1 },
        { ref: arc.refAxis.z, bin: binormal.z, ci: 2 },
    ];

    for (const ax of axes) {
        // Critical angle where projection on this axis is extremized
        const critAngle = libm.atan2(ax.bin, ax.ref);
        // Two critical angles (max and min of this axis)
        const critAngles = [critAngle, critAngle + Math.PI];

        for (const ca of critAngles) {
            if (isAngleInArcSpan(ca, arc.startAngle, arc.sweepAngle)) {
                // Evaluate the coordinate at this angle
                const cosA = libm.cos(ca);
                const sinA = libm.sin(ca);
                const val =
                    (ax.ci === 0 ? arc.center.x : ax.ci === 1 ? arc.center.y : arc.center.z) +
                    arc.radius * (cosA * ax.ref + sinA * ax.bin);

                if (ax.ci === 0) {
                    min.x = Math.min(min.x, val);
                    max.x = Math.max(max.x, val);
                } else if (ax.ci === 1) {
                    min.y = Math.min(min.y, val);
                    max.y = Math.max(max.y, val);
                } else {
                    min.z = Math.min(min.z, val);
                    max.z = Math.max(max.z, val);
                }
            }
        }
    }

    return { min, max };
}
