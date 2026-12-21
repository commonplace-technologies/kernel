/**
 * Comprehensive tests for the analytic arc geometry library.
 * All functions use closed-form math — no iteration, no tolerances in the math itself.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import {
    pointOnArc,
    arcTangentAt,
    arcLength,
    arcLengthAtParameter,
    parameterAtArcLength,
    isAngleInArcSpan,
    angleToParameter,
    arcMidpoint,
    nearestPointOnArc,
    nearestPointOnArcToRay,
    intersectLineArc,
    intersectArcArc,
    splitArcAtParameter,
    arcFromThreePoints,
    tessellateArc,
    tessellateArcAdaptive,
    arcBoundingBox,
    arcsShareCircle,
    ARC_AXIS_PARALLEL_EPS,
} from './ArcMath';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { normalizeArcBasis } from '../half-edge/EdgeCurve';

// ─── Helper: create standard test arcs ──────────────────────────

/** CCW semicircle in XY plane, from (1,0,0) to (-1,0,0) through (0,1,0) */
function makeXYSemicircle(): ArcCurve {
    return {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: 0,
        sweepAngle: Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
}

/** CCW quarter-circle in XY plane, from (1,0,0) to (0,1,0) */
function makeXYQuarterArc(): ArcCurve {
    return {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: 0,
        sweepAngle: Math.PI / 2,
        refAxis: new Vector3(1, 0, 0),
    };
}

/** CW quarter-circle in XY plane, from (1,0,0) to (0,-1,0) */
function makeCWQuarterArc(): ArcCurve {
    return {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: 0,
        sweepAngle: -Math.PI / 2,
        refAxis: new Vector3(1, 0, 0),
    };
}

/** Arc in a tilted plane: normal = (1,1,1)/sqrt(3) */
function makeTiltedArc(): ArcCurve {
    const normal = new Vector3(1, 1, 1).normalize();
    // refAxis perpendicular to normal, in the plane
    const refAxis = new Vector3(1, -1, 0).normalize();
    return {
        type: 'arc',
        center: new Vector3(5, 5, 5),
        normal,
        radius: 3,
        startAngle: 0,
        sweepAngle: Math.PI / 2,
        refAxis,
    };
}

const EPSILON = 1e-8;

function expectVec3Close(actual: Vector3, expected: Vector3, _tol = 1e-6) {
    expect(actual.x).toBeCloseTo(expected.x, 5);
    expect(actual.y).toBeCloseTo(expected.y, 5);
    expect(actual.z).toBeCloseTo(expected.z, 5);
}

// ─── pointOnArc ─────────────────────────────────────────────────

describe('pointOnArc', () => {
    it('t=0 returns start point', () => {
        const arc = makeXYSemicircle();
        expectVec3Close(pointOnArc(arc, 0), new Vector3(1, 0, 0));
    });

    it('t=1 returns end point', () => {
        const arc = makeXYSemicircle();
        expectVec3Close(pointOnArc(arc, 1), new Vector3(-1, 0, 0));
    });

    it('t=0.5 returns midpoint of semicircle', () => {
        const arc = makeXYSemicircle();
        expectVec3Close(pointOnArc(arc, 0.5), new Vector3(0, 1, 0));
    });

    it('quarter arc t=1 is (0,1,0)', () => {
        const arc = makeXYQuarterArc();
        expectVec3Close(pointOnArc(arc, 1), new Vector3(0, 1, 0));
    });

    it('CW arc t=1 is (0,-1,0)', () => {
        const arc = makeCWQuarterArc();
        expectVec3Close(pointOnArc(arc, 1), new Vector3(0, -1, 0));
    });

    it('all points on arc have correct radius', () => {
        const arc = makeXYSemicircle();
        for (let t = 0; t <= 1; t += 0.1) {
            const p = pointOnArc(arc, t);
            expect(p.distanceTo(arc.center)).toBeCloseTo(arc.radius, 8);
        }
    });

    it('works on a tilted plane', () => {
        const arc = makeTiltedArc();
        const p0 = pointOnArc(arc, 0);
        expect(p0.distanceTo(arc.center)).toBeCloseTo(3, 6);
        const p1 = pointOnArc(arc, 1);
        expect(p1.distanceTo(arc.center)).toBeCloseTo(3, 6);
    });
});

// ─── arcTangentAt ───────────────────────────────────────────────

describe('arcTangentAt', () => {
    it('tangent is perpendicular to radius at t=0', () => {
        const arc = makeXYSemicircle();
        const tang = arcTangentAt(arc, 0);
        const radial = new Vector3().subVectors(pointOnArc(arc, 0), arc.center).normalize();
        expect(Math.abs(tang.dot(radial))).toBeLessThan(1e-10);
    });

    it('tangent is perpendicular to radius at t=0.5', () => {
        const arc = makeXYQuarterArc();
        const tang = arcTangentAt(arc, 0.5);
        const radial = new Vector3().subVectors(pointOnArc(arc, 0.5), arc.center).normalize();
        expect(Math.abs(tang.dot(radial))).toBeLessThan(1e-10);
    });

    it('tangent at t=0 of CCW quarter arc points in +Y', () => {
        const arc = makeXYQuarterArc();
        const tang = arcTangentAt(arc, 0);
        expect(tang.y).toBeGreaterThan(0.9);
    });

    it('tangent at t=0 of CW quarter arc points in -Y', () => {
        const arc = makeCWQuarterArc();
        const tang = arcTangentAt(arc, 0);
        expect(tang.y).toBeLessThan(-0.9);
    });

    it('tangent is unit length', () => {
        const arc = makeXYSemicircle();
        for (let t = 0; t <= 1; t += 0.25) {
            expect(arcTangentAt(arc, t).length()).toBeCloseTo(1, 8);
        }
    });
});

// ─── arcLength / arcLengthAtParameter / parameterAtArcLength ────

describe('arcLength', () => {
    it('semicircle length = PI * r', () => {
        expect(arcLength(makeXYSemicircle())).toBeCloseTo(Math.PI, 10);
    });

    it('quarter arc length = PI/2', () => {
        expect(arcLength(makeXYQuarterArc())).toBeCloseTo(Math.PI / 2, 10);
    });

    it('CW arc has same length as CCW (absolute)', () => {
        expect(arcLength(makeCWQuarterArc())).toBeCloseTo(Math.PI / 2, 10);
    });

    it('arcLengthAtParameter(0.5) = half total', () => {
        const arc = makeXYSemicircle();
        expect(arcLengthAtParameter(arc, 0.5)).toBeCloseTo(Math.PI / 2, 10);
    });

    it('parameterAtArcLength inverts arcLengthAtParameter', () => {
        const arc = makeXYSemicircle();
        const len = arcLengthAtParameter(arc, 0.3);
        expect(parameterAtArcLength(arc, len)).toBeCloseTo(0.3, 10);
    });
});

// ─── isAngleInArcSpan / angleToParameter ────────────────────────

describe('isAngleInArcSpan', () => {
    it('angle at start is in span', () => {
        expect(isAngleInArcSpan(0, 0, Math.PI)).toBe(true);
    });

    it('angle at end is in span', () => {
        expect(isAngleInArcSpan(Math.PI, 0, Math.PI)).toBe(true);
    });

    it('angle outside CCW span rejected', () => {
        // Span is [0, PI]. Angle 3PI/2 is outside.
        expect(isAngleInArcSpan(3 * Math.PI / 2, 0, Math.PI)).toBe(false);
    });

    it('CW span: angle in range accepted', () => {
        // CW from 0, sweep = -PI/2. Valid range: [0, -PI/2] i.e. 0 to 3PI/2 in positive terms
        expect(isAngleInArcSpan(-Math.PI / 4, 0, -Math.PI / 2)).toBe(true);
    });

    it('CW span: angle outside range rejected', () => {
        expect(isAngleInArcSpan(Math.PI / 4, 0, -Math.PI / 2)).toBe(false);
    });

    // A hair outside either end is that end, on both senses (until
    // 2026-10-15 a hair BEFORE a counter-clockwise start wrapped to just
    // under 2π and was rejected, so a line through an arc's start missed
    // it in a tilted frame).
    it('a hair outside either end is in span, CCW and CW', () => {
        const h = 1e-13;
        for (const start of [0, 1.3, -2.9]) {
            expect(isAngleInArcSpan(start - h, start, Math.PI)).toBe(true);
            expect(isAngleInArcSpan(start + Math.PI + h, start, Math.PI)).toBe(true);
            expect(isAngleInArcSpan(start + h, start, -Math.PI)).toBe(true);
            expect(isAngleInArcSpan(start - Math.PI - h, start, -Math.PI)).toBe(true);
            expect(isAngleInArcSpan(start - 1e-3, start, Math.PI)).toBe(false);
        }
    });
});

describe('angleToParameter', () => {
    it('startAngle maps to t=0', () => {
        expect(angleToParameter(0, 0, Math.PI)).toBeCloseTo(0, 10);
    });

    it('endAngle maps to t=1', () => {
        expect(angleToParameter(Math.PI, 0, Math.PI)).toBeCloseTo(1, 10);
    });

    it('midAngle maps to t=0.5', () => {
        expect(angleToParameter(Math.PI / 2, 0, Math.PI)).toBeCloseTo(0.5, 10);
    });

    it('a hair before a CCW start maps to t=0, not t=1', () => {
        for (const start of [0, 1.3, -2.9]) {
            expect(angleToParameter(start - 1e-13, start, Math.PI)).toBeCloseTo(0, 10);
            expect(angleToParameter(start + 1e-13, start, -Math.PI)).toBeCloseTo(0, 10);
        }
    });
});

// ─── arcMidpoint ────────────────────────────────────────────────

describe('arcMidpoint', () => {
    it('midpoint of semicircle is (0,1,0)', () => {
        expectVec3Close(arcMidpoint(makeXYSemicircle()), new Vector3(0, 1, 0));
    });

    it('midpoint of quarter arc is at 45°', () => {
        const mid = arcMidpoint(makeXYQuarterArc());
        const expected = new Vector3(Math.cos(Math.PI / 4), Math.sin(Math.PI / 4), 0);
        expectVec3Close(mid, expected);
    });
});

// ─── nearestPointOnArc ──────────────────────────────────────────

describe('nearestPointOnArc', () => {
    it('point on arc returns itself (distance ~0)', () => {
        const arc = makeXYSemicircle();
        const onArc = pointOnArc(arc, 0.3);
        const result = nearestPointOnArc(arc, onArc);
        expect(result.distance).toBeLessThan(1e-10);
        expect(result.t).toBeCloseTo(0.3, 5);
    });

    it('point at center projects to nearest arc point', () => {
        const arc = makeXYSemicircle();
        const result = nearestPointOnArc(arc, new Vector3(0, 0, 0));
        // Should return midpoint (nearest) or an endpoint
        expect(result.distance).toBeCloseTo(1, 6); // radius distance from center
    });

    it('point outside arc span clamps to nearest endpoint', () => {
        const arc = makeXYQuarterArc(); // 0 to PI/2
        // Point at angle -PI/4 (below X axis) should clamp to t=0 endpoint (1,0,0)
        const queryPoint = new Vector3(2, -2, 0);
        const result = nearestPointOnArc(arc, queryPoint);
        // Nearest should be the start endpoint
        expect(result.t).toBeLessThan(0.1);
    });

    it('3D offset point: nearest is projection onto arc', () => {
        const arc = makeXYSemicircle();
        // Point directly above midpoint of arc
        const result = nearestPointOnArc(arc, new Vector3(0, 1, 5));
        expectVec3Close(result.point, new Vector3(0, 1, 0));
    });
});

// ─── nearestPointOnArcToRay ─────────────────────────────────────

describe('nearestPointOnArcToRay', () => {
    it('ray through arc point finds it', () => {
        const arc = makeXYSemicircle();
        // Ray from above pointing down, through (0,1,0)
        const result = nearestPointOnArcToRay(
            arc,
            new Vector3(0, 1, 10),
            new Vector3(0, 0, -1),
        );
        expect(result).not.toBeNull();
        expectVec3Close(result!.point, new Vector3(0, 1, 0));
    });

    it('ray parallel to arc plane still finds nearest', () => {
        const arc = makeXYSemicircle();
        const result = nearestPointOnArcToRay(
            arc,
            new Vector3(-5, 1, 0),
            new Vector3(1, 0, 0),
        );
        expect(result).not.toBeNull();
    });
});

// ─── intersectLineArc ───────────────────────────────────────────

describe('intersectLineArc', () => {
    it('line through center hits semicircle at 2 points', () => {
        const arc = makeXYSemicircle();
        const hits = intersectLineArc(
            new Vector3(-2, 0.5, 0),
            new Vector3(2, 0.5, 0),
            arc,
        );
        expect(hits.length).toBe(2);
    });

    it('tangent line hits at 1 point', () => {
        const arc = makeXYSemicircle();
        // Horizontal line at y=1 is tangent to unit circle at (0,1,0)
        const hits = intersectLineArc(
            new Vector3(-2, 1, 0),
            new Vector3(2, 1, 0),
            arc,
        );
        expect(hits.length).toBe(1);
        expectVec3Close(hits[0].point, new Vector3(0, 1, 0));
    });

    it('line missing arc returns empty', () => {
        const arc = makeXYSemicircle();
        const hits = intersectLineArc(
            new Vector3(-2, 2, 0),
            new Vector3(2, 2, 0),
            arc,
        );
        expect(hits.length).toBe(0);
    });

    it('line hitting circle but outside arc span returns empty', () => {
        const arc = makeXYQuarterArc(); // 0 to PI/2 (first quadrant only)
        // Line at y=-0.5 intersects full circle but not the quarter arc
        const hits = intersectLineArc(
            new Vector3(-2, -0.5, 0),
            new Vector3(2, -0.5, 0),
            arc,
        );
        expect(hits.length).toBe(0);
    });

    it('tLine and tArc are in [0,1]', () => {
        const arc = makeXYSemicircle();
        const hits = intersectLineArc(
            new Vector3(-2, 0.5, 0),
            new Vector3(2, 0.5, 0),
            arc,
        );
        for (const h of hits) {
            expect(h.tLine).toBeGreaterThanOrEqual(-EPSILON);
            expect(h.tLine).toBeLessThanOrEqual(1 + EPSILON);
            expect(h.tArc).toBeGreaterThanOrEqual(-EPSILON);
            expect(h.tArc).toBeLessThanOrEqual(1 + EPSILON);
        }
    });

    it('intersection point lies on both line and arc', () => {
        const arc = makeXYSemicircle();
        const ls = new Vector3(-2, 0.5, 0);
        const le = new Vector3(2, 0.5, 0);
        const hits = intersectLineArc(ls, le, arc);
        for (const h of hits) {
            // On circle?
            expect(h.point.distanceTo(arc.center)).toBeCloseTo(arc.radius, 4);
            // On line?
            const lineDir = new Vector3().subVectors(le, ls);
            const expectedPt = ls.clone().addScaledVector(lineDir, h.tLine);
            expect(h.point.distanceTo(expectedPt)).toBeLessThan(1e-4);
        }
    });
});

// ─── intersectArcArc ────────────────────────────────────────────

describe('intersectArcArc', () => {
    it('two overlapping full circles intersect at 2 points', () => {
        // Full circle 1: center (0,0,0), r=1
        const arc1: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: 2 * Math.PI - 0.001, // nearly full circle
            refAxis: new Vector3(1, 0, 0),
        };
        // Full circle 2: center (0.5,0,0), r=1
        const arc2: ArcCurve = {
            type: 'arc',
            center: new Vector3(0.5, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: 2 * Math.PI - 0.001,
            refAxis: new Vector3(1, 0, 0),
        };
        const hits = intersectArcArc(arc1, arc2);
        expect(hits.length).toBe(2);
    });

    it('disjoint arcs return empty', () => {
        const arc1 = makeXYQuarterArc();
        const arc2: ArcCurve = {
            type: 'arc',
            center: new Vector3(10, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        expect(intersectArcArc(arc1, arc2).length).toBe(0);
    });

    it('concentric arcs with different radii return empty', () => {
        const arc1 = makeXYSemicircle();
        const arc2: ArcCurve = { ...arc1, radius: 2, center: arc1.center.clone(), normal: arc1.normal.clone(), refAxis: arc1.refAxis.clone() };
        expect(intersectArcArc(arc1, arc2).length).toBe(0);
    });

    it('tangent arcs return 1 point', () => {
        const arc1 = makeXYSemicircle(); // center (0,0,0), r=1
        // Arc with center (2,0,0), r=1, touching at (1,0,0)
        const arc2: ArcCurve = {
            type: 'arc',
            center: new Vector3(2, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: Math.PI / 2,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        const hits = intersectArcArc(arc1, arc2);
        expect(hits.length).toBe(1);
        expectVec3Close(hits[0].point, new Vector3(1, 0, 0));
    });

    it('intersection points lie on both arcs', () => {
        const arc1 = makeXYSemicircle();
        const arc2: ArcCurve = {
            type: 'arc',
            center: new Vector3(0.5, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        const hits = intersectArcArc(arc1, arc2);
        for (const h of hits) {
            expect(h.point.distanceTo(arc1.center)).toBeCloseTo(arc1.radius, 4);
            expect(h.point.distanceTo(arc2.center)).toBeCloseTo(arc2.radius, 4);
        }
    });
});

// ─── splitArcAtParameter ────────────────────────────────────────

describe('splitArcAtParameter', () => {
    it('split at 0.5 produces two equal sub-arcs', () => {
        const arc = makeXYSemicircle();
        const [a, b] = splitArcAtParameter(arc, 0.5);
        expect(a.sweepAngle).toBeCloseTo(Math.PI / 2, 10);
        expect(b.sweepAngle).toBeCloseTo(Math.PI / 2, 10);
    });

    it('sub-arc endpoints match', () => {
        const arc = makeXYSemicircle();
        const [a, b] = splitArcAtParameter(arc, 0.3);

        // a starts at arc start
        expectVec3Close(pointOnArc(a, 0), pointOnArc(arc, 0));
        // a ends at split point
        expectVec3Close(pointOnArc(a, 1), pointOnArc(arc, 0.3));
        // b starts at split point
        expectVec3Close(pointOnArc(b, 0), pointOnArc(arc, 0.3));
        // b ends at arc end
        expectVec3Close(pointOnArc(b, 1), pointOnArc(arc, 1));
    });

    it('sub-arcs share center, normal, radius', () => {
        const arc = makeXYSemicircle();
        const [a, b] = splitArcAtParameter(arc, 0.5);
        expectVec3Close(a.center, arc.center);
        expectVec3Close(b.center, arc.center);
        expect(a.radius).toBe(arc.radius);
        expect(b.radius).toBe(arc.radius);
    });

    it('total sweep is preserved', () => {
        const arc = makeXYSemicircle();
        const [a, b] = splitArcAtParameter(arc, 0.7);
        expect(a.sweepAngle + b.sweepAngle).toBeCloseTo(arc.sweepAngle, 10);
    });
});

// ─── arcFromThreePoints ─────────────────────────────────────────

describe('arcFromThreePoints', () => {
    it('3 points on unit circle produce correct arc', () => {
        const start = new Vector3(1, 0, 0);
        const through = new Vector3(0, 1, 0);
        const end = new Vector3(-1, 0, 0);

        const arc = arcFromThreePoints(start, through, end);

        expect(arc.radius).toBeCloseTo(1, 5);
        expectVec3Close(arc.center, new Vector3(0, 0, 0));

        // Verify start and end are on the arc
        expectVec3Close(pointOnArc(arc, 0), start);
        expectVec3Close(pointOnArc(arc, 1), end);
    });

    it('through point is on the arc', () => {
        const start = new Vector3(1, 0, 0);
        const through = new Vector3(0, 1, 0);
        const end = new Vector3(-1, 0, 0);

        const arc = arcFromThreePoints(start, through, end);
        // through should be at t≈0.5
        const mid = pointOnArc(arc, 0.5);
        expectVec3Close(mid, through);
    });

    it('works with non-unit radius', () => {
        const start = new Vector3(5, 0, 0);
        const through = new Vector3(0, 5, 0);
        const end = new Vector3(-5, 0, 0);

        const arc = arcFromThreePoints(start, through, end);
        expect(arc.radius).toBeCloseTo(5, 5);
    });

    it('works with 3D points not in XY plane', () => {
        const start = new Vector3(1, 0, 1);
        const through = new Vector3(0, 1, 1);
        const end = new Vector3(-1, 0, 1);

        const arc = arcFromThreePoints(start, through, end);
        expect(arc.radius).toBeCloseTo(1, 5);
        expectVec3Close(pointOnArc(arc, 0), start);
        expectVec3Close(pointOnArc(arc, 1), end);
    });
});

// ─── tessellateArc ──────────────────────────────────────────────

describe('tessellateArc', () => {
    it('returns N+1 points for N segments', () => {
        const pts = tessellateArc(makeXYSemicircle(), 10);
        expect(pts.length).toBe(11);
    });

    it('first and last points match arc endpoints', () => {
        const arc = makeXYSemicircle();
        const pts = tessellateArc(arc, 20);
        expectVec3Close(pts[0], pointOnArc(arc, 0));
        expectVec3Close(pts[pts.length - 1], pointOnArc(arc, 1));
    });

    it('all points lie on the circle', () => {
        const arc = makeXYSemicircle();
        const pts = tessellateArc(arc, 16);
        for (const p of pts) {
            expect(p.distanceTo(arc.center)).toBeCloseTo(arc.radius, 8);
        }
    });
});

describe('tessellateArcAdaptive', () => {
    it('smaller max deviation produces more segments', () => {
        const arc = makeXYSemicircle();
        const coarse = tessellateArcAdaptive(arc, 0.1);
        const fine = tessellateArcAdaptive(arc, 0.001);
        expect(fine.length).toBeGreaterThan(coarse.length);
    });

    it('result has at least 2 points', () => {
        const arc = makeXYQuarterArc();
        const pts = tessellateArcAdaptive(arc, 10); // very coarse
        expect(pts.length).toBeGreaterThanOrEqual(2);
    });
});

// ─── arcBoundingBox ─────────────────────────────────────────────

describe('arcBoundingBox', () => {
    it('semicircle bbox covers full extent', () => {
        const bb = arcBoundingBox(makeXYSemicircle());
        expect(bb.min.x).toBeLessThanOrEqual(-1 + 1e-6);
        expect(bb.max.x).toBeGreaterThanOrEqual(1 - 1e-6);
        expect(bb.max.y).toBeGreaterThanOrEqual(1 - 1e-6);
        expect(bb.min.y).toBeLessThanOrEqual(0 + 1e-6); // semicircle doesn't go below y=0
    });

    it('quarter arc bbox is tight', () => {
        const bb = arcBoundingBox(makeXYQuarterArc());
        expect(bb.min.x).toBeCloseTo(0, 1); // doesn't extend past x=0
        expect(bb.max.x).toBeCloseTo(1, 1);
        expect(bb.min.y).toBeCloseTo(0, 1);
        expect(bb.max.y).toBeCloseTo(1, 1);
    });

    it('bbox z extent is zero for XY plane arc', () => {
        const bb = arcBoundingBox(makeXYSemicircle());
        expect(Math.abs(bb.max.z - bb.min.z)).toBeLessThan(1e-6);
    });
});

// ─── 3D tilted plane ────────────────────────────────────────────

describe('3D tilted plane arcs', () => {
    it('all points at correct radius from center', () => {
        const arc = makeTiltedArc();
        for (let t = 0; t <= 1; t += 0.1) {
            expect(pointOnArc(arc, t).distanceTo(arc.center)).toBeCloseTo(3, 6);
        }
    });

    it('all points lie in the arc plane', () => {
        const arc = makeTiltedArc();
        for (let t = 0; t <= 1; t += 0.1) {
            const p = pointOnArc(arc, t);
            const toCenter = new Vector3().subVectors(p, arc.center);
            expect(Math.abs(toCenter.dot(arc.normal))).toBeLessThan(1e-10);
        }
    });

    it('split and rejoin preserves geometry', () => {
        const arc = makeTiltedArc();
        const [a, b] = splitArcAtParameter(arc, 0.4);
        expectVec3Close(pointOnArc(a, 1), pointOnArc(b, 0));
        expectVec3Close(pointOnArc(a, 0), pointOnArc(arc, 0));
        expectVec3Close(pointOnArc(b, 1), pointOnArc(arc, 1));
    });

    it('tessellation all on circle', () => {
        const arc = makeTiltedArc();
        const pts = tessellateArc(arc, 16);
        for (const p of pts) {
            expect(p.distanceTo(arc.center)).toBeCloseTo(3, 6);
        }
    });
});

// ─── arcsShareCircle ──────────────────────────────

describe('arcsShareCircle', () => {
    /** A circle of radius `r` at `center`, in the plane whose normal is `n`. */
    function circleArc(
        center: Vector3,
        r: number,
        n: Vector3,
        startAngle = 0,
        sweepAngle = 2 * Math.PI,
    ): ArcCurve {
        const up = Math.abs(n.clone().normalize().z) > 0.9
            ? new Vector3(0, 1, 0)
            : new Vector3(0, 0, 1);
        const refAxis = new Vector3().crossVectors(up, n).normalize();
        return normalizeArcBasis({
            type: 'arc',
            center: center.clone(),
            normal: n.clone().normalize(),
            radius: r,
            startAngle,
            sweepAngle,
            refAxis,
        });
    }

    it('accepts the two halves splitArcAtParameter produces', () => {
        const full = circleArc(new Vector3(1, 2, 3), 2.5, new Vector3(0, 0, 1));
        const [a, b] = splitArcAtParameter(full, 0.37);
        expect(a).not.toBe(b);
        expect(a.sweepAngle).not.toBeCloseTo(b.sweepAngle, 6);
        expect(arcsShareCircle(a, b)).toBe(true);
        expect(arcsShareCircle(a, full)).toBe(true);
        expect(arcsShareCircle(b, full)).toBe(true);
    });

    it('ignores the sweep interval entirely', () => {
        const c = new Vector3(0, 0, 0);
        const n = new Vector3(0, 0, 1);
        const quarter = circleArc(c, 1, n, 0, Math.PI / 2);
        const backwards = circleArc(c, 1, n, 3, -1.2);
        expect(arcsShareCircle(quarter, backwards)).toBe(true);
    });

    it('accepts opposite plane normals (a circle is the same circle either way)', () => {
        const up = circleArc(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        const down = circleArc(new Vector3(0, 0, 0), 1, new Vector3(0, 0, -1));
        expect(arcsShareCircle(up, down)).toBe(true);
    });

    it('rejects a different radius, a different center, and a tilted plane', () => {
        const base = circleArc(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        expect(arcsShareCircle(base, circleArc(new Vector3(0, 0, 0), 1.001, new Vector3(0, 0, 1)))).toBe(false);
        expect(arcsShareCircle(base, circleArc(new Vector3(0, 0, 0.001), 1, new Vector3(0, 0, 1)))).toBe(false);
        expect(arcsShareCircle(base, circleArc(new Vector3(0, 0, 0), 1, new Vector3(0, 0.01, 1)))).toBe(false);
    });

    it('is a concentric-but-different-radius rejector (the pass-1 case that must not collide)', () => {
        const inner = circleArc(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        const outer = circleArc(new Vector3(0, 0, 0), 2, new Vector3(0, 0, 1));
        expect(arcsShareCircle(inner, outer)).toBe(false);
    });

    // ── ADR-083 D1: the [L] bands are scale-relative … ──────────
    it('judges a PROPORTIONAL radius/center mismatch identically at watch and site scale', () => {
        // band = WELD_REL · 2·max(r) = 2e-9·R. Probe at half a band (accept)
        // and at twice a band (reject), at radii six orders apart.
        for (const R of [1e-3, 1e3]) {
            const n = new Vector3(0, 0, 1);
            const base = circleArc(new Vector3(0, 0, 0), R, n);

            const inBand = circleArc(new Vector3(0, 0, 0), R * (1 + 1e-9), n);
            expect(arcsShareCircle(base, inBand)).toBe(true);

            const outOfBand = circleArc(new Vector3(0, 0, 0), R * (1 + 4e-9), n);
            expect(arcsShareCircle(base, outOfBand)).toBe(false);

            const nudgedIn = circleArc(new Vector3(R * 1e-9, 0, 0), R, n);
            expect(arcsShareCircle(base, nudgedIn)).toBe(true);

            const nudgedOut = circleArc(new Vector3(R * 4e-9, 0, 0), R, n);
            expect(arcsShareCircle(base, nudgedOut)).toBe(false);
        }
    });

    it('an ABSOLUTE band could not do that (the same mismatch is 6 orders apart in world units)', () => {
        // The rejected mismatch is 4e-12 world units at R=1e-3 and 4e-6 at
        // R=1e3. No single absolute epsilon rejects both while accepting the
        // in-band pair at each scale — which is why the [L] bands are relative.
        const small = 1e-3 * 4e-9;
        const large = 1e3 * 4e-9;
        expect(large / small).toBeCloseTo(1e6, 0);
    });

    // ── … and the dimensionless band is NOT (ADR-083 D1 trap) ───
    it('judges a fixed angular tilt identically at every radius (axis test is dimensionless)', () => {
        // 1 − |cos θ| ≈ θ²/2, so θ = 1e-3 rad is ~5e-7 (rejected) and
        // θ = 1e-8 rad is ~5e-17 (accepted) — at BOTH radii, unchanged.
        for (const R of [1e-3, 1e3]) {
            const base = circleArc(new Vector3(0, 0, 0), R, new Vector3(0, 0, 1));
            const tilted = circleArc(new Vector3(0, 0, 0), R, new Vector3(1e-3, 0, 1));
            expect(arcsShareCircle(base, tilted)).toBe(false);
            const barelyTilted = circleArc(new Vector3(0, 0, 0), R, new Vector3(1e-8, 0, 1));
            expect(arcsShareCircle(base, barelyTilted)).toBe(true);
        }
    });

    it('ARC_AXIS_PARALLEL_EPS is an absolute dimensionless constant', () => {
        expect(ARC_AXIS_PARALLEL_EPS).toBe(1e-12);
        // A normalized dot cannot exceed 1, so the band is meaningful only as
        // a pure number — relativizing it by a length would be the D1 error.
        expect(ARC_AXIS_PARALLEL_EPS).toBeLessThan(1);
    });

    it('falls back to exact equality for a degenerate (zero-radius) operand', () => {
        const n = new Vector3(0, 0, 1);
        const a = circleArc(new Vector3(0, 0, 0), 0, n);
        const b = circleArc(new Vector3(0, 0, 0), 0, n);
        const c = circleArc(new Vector3(1e-30, 0, 0), 0, n);
        expect(arcsShareCircle(a, b)).toBe(true);
        expect(arcsShareCircle(a, c)).toBe(false);
    });

    it('honors an explicit relative constant', () => {
        const base = circleArc(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        const off = circleArc(new Vector3(0, 0, 0), 1 + 1e-7, new Vector3(0, 0, 1));
        expect(arcsShareCircle(base, off)).toBe(false);
        expect(arcsShareCircle(base, off, 1e-6)).toBe(true);
    });
});
