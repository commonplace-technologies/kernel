/**
 * `IfcCurveSegment` in the plane: a piece cut from a parent curve, from
 * `SegmentStart` for `SegmentLength` (negative runs the parent backward),
 * moved rigidly so the parent's point at the start lands on the
 * placement's location and its tangent there (in the running sense) on
 * the placement's direction.
 */
import { toDegrees, withEarlierValues } from '../deprecatedNames';
import { finite } from './refusal';
import { makeParent, type Parent, type ParentSpec, type Placement2 } from './parent';
import type { Point2 } from '../analysis/Unfolding';

/**
 * A length or a parameter value, as `IfcCurveMeasureSelect` allows; `kind`
 * says which. A measure the kernel gives out always has `kind`; one passed
 * in may leave it out until 0.2.0, which requires it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Measure =
    | {
        /** Which measure this is. */
        readonly kind?: 'length';
        /** An arc length, in meters. */
        readonly length: number;
    }
    | {
        /** Which measure this is. */
        readonly kind?: 'parameter';
        /** A parameter value, as IFC defines the parameter for the parent curve's kind. */
        readonly parameter: number;
    };

/**
 * An `IfcCurveSegment` in the plane: a piece cut from a parent curve and placed.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CurveSegmentSpec {
    /** Where the segment's start lands, and the direction it runs there. */
    readonly placement: Placement2;
    /** Where on the parent curve the segment starts. */
    readonly segmentStart: Measure;
    /** How far along the parent curve the segment runs. Negative runs the parent backward. */
    readonly segmentLength: Measure;
    /** The curve the segment is cut from. */
    readonly parentCurve: ParentSpec;
}

/**
 * A point on a plane curve: where, which way it runs, and its signed curvature (+ turning left).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PlanePoint {
    /** Where the point is. */
    readonly point: Point2;
    /** The direction the curve runs there, in degrees counterclockwise from +x. */
    readonly headingDegrees: number;
    /** The earlier name of `headingDegrees`, in radians, kept until 0.2.0. @deprecated Use `headingDegrees`. */
    readonly heading: number;
    /** The signed curvature there, in 1/meters, positive turning left. */
    readonly curvature: number;
}

/**
 * A segment ready to evaluate at a distance `d` from its start, 0 ≤ d ≤ length.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Segment {
    /** The segment's length, in meters. */
    readonly length: number;
    /** The kind of curve the segment is cut from. */
    readonly parentKind: ParentSpec['kind'];
    /** The point at distance `d` from the segment's start. */
    at(d: number): PlanePoint;
}

/** The arc length a measure names on `parent`, given the segment length for spirals scaled by it. */
function arcLength(m: Measure, parent: Parent, what: string, index?: number): number {
    if ('length' in m) return finite(m.length, what, index);
    return parent.lengthAtParameter(finite(m.parameter, what, index));
}

/**
 * Builds a segment. `radiansPerUnit` converts a circle's parameter values to
 * radians (1 when the file's plane angle unit is the radian).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function makeSegment(spec: CurveSegmentSpec, radiansPerUnit = 1, index?: number): Segment {
    // The cosine and sine spirals are scaled by the segment's length, which
    // for them is an arc length either way (their parameter is arc length).
    const rawLength = 'length' in spec.segmentLength ? spec.segmentLength.length : spec.segmentLength.parameter;
    const parent = makeParent(spec.parentCurve, Math.abs(finite(rawLength, 'SegmentLength', index)), radiansPerUnit);
    const s0 = arcLength(spec.segmentStart, parent, 'SegmentStart', index);
    let s1: number;
    if ('length' in spec.segmentLength) s1 = s0 + spec.segmentLength.length;
    else {
        // A parameter-value length runs the parameter: the end is at parameter start + length.
        const u0 = 'parameter' in spec.segmentStart ? spec.segmentStart.parameter : parent.parameterAtLength(s0);
        s1 = parent.lengthAtParameter(u0 + finite(spec.segmentLength.parameter, 'SegmentLength', index));
    }
    const sense = s1 < s0 ? -1 : 1;
    const length = Math.abs(s1 - s0);
    const flip = sense < 0 ? Math.PI : 0;
    const turn = finite(spec.placement.direction, 'placement direction', index) - (parent.heading(s0) + flip);
    const c = Math.cos(turn), sn = Math.sin(turn);
    const [ox, oy] = spec.placement.location;
    return {
        length,
        parentKind: spec.parentCurve.kind,
        at(d) {
            const s = s0 + sense * d;
            const [dx, dy] = parent.span(s0, s);
            const heading = parent.heading(s) + flip + turn;
            return withEarlierValues({
                point: [ox + dx * c - dy * sn, oy + dx * sn + dy * c] as const,
                headingDegrees: toDegrees(heading),
                curvature: sense * parent.curvature(s),
            }, { heading });
        },
    };
}
