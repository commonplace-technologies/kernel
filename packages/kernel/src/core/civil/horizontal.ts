/**
 * Horizontal alignment segments from their design parameters
 * (`IfcAlignmentHorizontalSegment`) to curve segments, the way IFC 4.3
 * and IfcOpenShell 0.9 map them, so a file's geometry and its design
 * parameters evaluate the same:
 *
 * | kind          | parent curve(s)                                   |
 * |---------------|---------------------------------------------------|
 * | LINE          | line                                              |
 * | CIRCULARARC   | circle                                            |
 * | CLOTHOID      | clothoid                                          |
 * | CUBIC         | polynomial curve y = A3·x³                        |
 * | HELMERTCURVE  | two second-order polynomial spirals (halves)      |
 * | BLOSSCURVE    | third-order polynomial spiral                     |
 * | COSINECURVE   | cosine spiral                                     |
 * | SINECURVE     | sine spiral                                       |
 * | VIENNESEBEND  | seventh-order polynomial spiral (uses the cant)   |
 *
 * With f = L/R_end − L/R_start (a radius of 0 or absent is infinite), the
 * curvature times L at t = s/L is a0 + f·g(t), g the kind's transition
 * shape; a coefficient a_i of t^i becomes the IFC term
 * A_i = L·|a_i|^(−1/(i+1))·sign(a_i).
 */
import { civilRefusal, finite } from './refusal';
import { say } from '../messages/say';
import { makeParent } from './parent';
import { makeSegment, type CurveSegmentSpec, type Segment } from './segment';
import type { Point2 } from '../analysis/Unfolding';
import * as libm from '../math/fdlibm';

/**
 * The kinds of horizontal curve `IfcAlignmentHorizontalSegment` names.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type HorizontalKind = 'LINE' | 'CIRCULARARC' | 'CLOTHOID' | 'CUBIC' | 'HELMERTCURVE' | 'BLOSSCURVE' | 'COSINECURVE' | 'SINECURVE' | 'VIENNESEBEND';

/**
 * `IfcAlignmentHorizontalSegment`'s design parameters, in meters and radians.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface HorizontalSegment {
    /** The kind of horizontal curve. */
    readonly kind: HorizontalKind;
    /** Where the segment starts, in meters. */
    readonly start: Point2;
    /** Radians, counterclockwise from +x (east). */
    readonly startDirection: number;
    /** Signed, + turning left; 0, null or absent is infinite (a straight). */
    readonly startRadius?: number | null;
    /** The radius at the segment's end, signed as `startRadius`. */
    readonly endRadius?: number | null;
    /** The segment's length, in meters. */
    readonly length: number;
    /** For a Viennese bend, the height of the vehicle's center of gravity above the rails, in meters. Absent or null is 0. */
    readonly gravityCenterLineHeight?: number | null;
}

/**
 * The cant angles (right − left over rail head distance) at a Viennese bend's two ends.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CantAngles {
    /** The cant angle at the bend's start, in radians. */
    readonly start: number;
    /** The cant angle at the bend's end, in radians. */
    readonly end: number;
}

const radius = (r: number | null | undefined, what: string, i: number): number => (r === null || r === undefined ? 0 : finite(r, what, i));
/** The IFC term for coefficient a of t^i: L·|a|^(−1/n)·sign(a), with n = i + 1 (n = 1 for the trigonometric terms); null for 0. */
const A = (L: number, a: number, n: number): number | null => (a === 0 ? null : L * Math.pow(Math.abs(a), -1 / n) * Math.sign(a));

/**
 * The curve segments one design segment maps to (two for a Helmert curve).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function horizontalCurveSegments(h: HorizontalSegment, i: number, cant?: CantAngles): CurveSegmentSpec[] {
    const L = finite(h.length, 'length', i);
    if (!(L >= 0)) throw civilRefusal('bad-input', say('civil.negative-length', { segment: i }), i);
    const r0 = radius(h.startRadius, 'startRadius', i), r1 = radius(h.endRadius, 'endRadius', i);
    const dir = finite(h.startDirection, 'startDirection', i);
    const start: Point2 = [finite(h.start?.[0], 'start[0]', i), finite(h.start?.[1], 'start[1]', i)];
    const placement = { location: start, direction: dir };
    const k0L = r0 === 0 ? 0 : L / r0;
    const f = (r1 === 0 ? 0 : L / r1) - k0L;
    const zero = { kind: 'length' as const, length: 0 };
    // A clothoid or a cubic parabola with one radius at both ends has no
    // transition to make: it is read as the arc (or straight) it must be,
    // and the alignment's ledger says so (`transitionReadAs`).
    const readAs = transitionReadAs(h);
    if (readAs) return horizontalCurveSegments({ ...h, kind: readAs }, i, cant);
    switch (h.kind) {
        case 'LINE':
            return [{ placement, segmentStart: zero, segmentLength: { kind: 'length' as const, length: L }, parentCurve: { kind: 'line', point: [0, 0], direction: [1, 0] } }];
        case 'CIRCULARARC':
            if (r0 === 0) throw civilRefusal('bad-input', say('civil.arc-no-radius', { segment: i }), i);
            return [{ placement, segmentStart: zero, segmentLength: { kind: 'length' as const, length: L * Math.sign(r0) }, parentCurve: { kind: 'circle', radius: Math.abs(r0) } }];
        case 'CLOTHOID': {
            const a = (L / Math.sqrt(Math.abs(f))) * Math.sign(f);
            // The parent's origin is where its curvature is zero; the segment starts where it is 1/R_start.
            let offset: number;
            if ((Math.abs(r0) < Math.abs(r1) && r0 !== 0) || r1 === 0) offset = -L - (r1 !== 0 ? (L * r0) / (r1 - r0) : 0);
            else offset = r0 !== 0 ? (L * r1) / (r0 - r1) : 0;
            return [{ placement, segmentStart: { kind: 'length' as const, length: offset }, segmentLength: { kind: 'length' as const, length: L }, parentCurve: { kind: 'clothoid', clothoidConstant: a } }];
        }
        case 'CUBIC': {
            // The cubic parabola y = A3·x³ (IfcOpenShell 0.9's mapping, its `f` differing from the others').
            let a3 = 0, offset = 0;
            if (r1 !== 0 && r0 !== 0 && r1 !== r0) {
                const g = (r0 - r1) / r1;
                a3 = g / (6 * r0 * L);
                offset = L / g;
            } else if (r1 !== 0) a3 = 1 / (6 * r1 * L);
            else if (r0 !== 0) { a3 = -1 / (6 * r0 * L); offset = -L; }
            return [{ placement, segmentStart: { kind: 'length' as const, length: offset }, segmentLength: { kind: 'length' as const, length: L }, parentCurve: { kind: 'polynomialCurve', coefficientsX: [0, 1], coefficientsY: [0, 0, 0, a3] } }];
        }
        case 'HELMERTCURVE': {
            // Two halves of second-order spirals: κL = a0 + 2f·t² for t ≤ ½, then a0 − f + 4f·t − 2f·t².
            const first = { kind: 'polynomialSpiral' as const, terms: [A(L, k0L, 1), null, A(L, 2 * f, 3)] };
            const second = { kind: 'polynomialSpiral' as const, terms: [A(L, k0L - f, 1), A(L, 4 * f, 2), A(L, -2 * f, 3)] };
            // The second parent is placed so its point at L/2 meets the first's (IfcOpenShell's construction).
            const p1 = makeParent(first, L / 2), p2 = makeParent(second, L / 2);
            const [x1, y1] = p1.point(L / 2), a1 = p1.heading(L / 2);
            const [x2, y2] = p2.point(L / 2), a2 = p2.heading(L / 2);
            const ap = a1 - a2;
            const xp = x1 - x2 * libm.cos(ap) + y2 * libm.sin(ap), yp = y1 - x2 * libm.sin(ap) - y2 * libm.cos(ap);
            const c = libm.cos(dir), s = libm.sin(dir);
            return [
                { placement, segmentStart: zero, segmentLength: { kind: 'length' as const, length: L / 2 }, parentCurve: first },
                {
                    placement: { location: [start[0] + x1 * c - y1 * s, start[1] + x1 * s + y1 * c], direction: dir + a1 },
                    segmentStart: { kind: 'length' as const, length: L / 2 },
                    segmentLength: { kind: 'length' as const, length: L / 2 },
                    parentCurve: { ...second, position: { location: [xp, yp], direction: ap } },
                },
            ];
        }
        case 'BLOSSCURVE':
            // κL = a0 + f·(3t² − 2t³).
            return [{ placement, segmentStart: zero, segmentLength: { kind: 'length' as const, length: L }, parentCurve: { kind: 'polynomialSpiral', terms: [A(L, k0L, 1), null, A(L, 3 * f, 3), A(L, -2 * f, 4)] } }];
        case 'COSINECURVE':
            // κL = a0 + f·(1 − cos πt)/2.
            return [{ placement, segmentStart: zero, segmentLength: { kind: 'length' as const, length: L }, parentCurve: { kind: 'cosineSpiral', constantTerm: A(L, k0L + 0.5 * f, 1), cosineTerm: A(L, -0.5 * f, 1) ?? 0 } }];
        case 'SINECURVE':
            // κL = a0 + f·(t − sin(2πt)/2π).
            return [{ placement, segmentStart: zero, segmentLength: { kind: 'length' as const, length: L }, parentCurve: { kind: 'sineSpiral', constantTerm: A(L, k0L, 1), linearTerm: A(L, f, 2), sineTerm: A(L, -f / (2 * Math.PI), 1) ?? 0 } }];
        case 'VIENNESEBEND': {
            // κL = a0 + f·(35t⁴ − 84t⁵ + 70t⁶ − 20t⁷) + cant term c·(t² − 4t³ + 5t⁴ − 2t⁵),
            // c = −420·(h/L)·(cant angle at end − at start), h the gravity center line height.
            const hg = h.gravityCenterLineHeight === null || h.gravityCenterLineHeight === undefined ? 0 : finite(h.gravityCenterLineHeight, 'gravityCenterLineHeight', i);
            const cf = cant ? -420 * (hg / L) * (cant.end - cant.start) : 0;
            const a = [k0L, 0, cf, -4 * cf, 5 * cf + 35 * f, -2 * cf - 84 * f, 70 * f, -20 * f];
            return [{ placement, segmentStart: zero, segmentLength: { kind: 'length' as const, length: L }, parentCurve: { kind: 'polynomialSpiral', terms: a.map((ai, n) => A(L, ai, n + 1)) } }];
        }
        default:
            throw civilRefusal('unknown-kind', say('civil.unknown-kind', { part: 'horizontal', segment: i, kind: (h as { kind: string }).kind }), i);
    }
}

/**
 * What a transition with one radius at both ends is read as: a clothoid's
 * curvature changes linearly with its length and a cubic parabola's with
 * x, so neither holds one radius over a length. Such a segment is read as
 * a circular arc of that radius, or a straight where both radii are
 * infinite; `null` for any other segment.
 *
 * @internal
 */
export function transitionReadAs(h: HorizontalSegment): 'CIRCULARARC' | 'LINE' | null {
    if (h.kind !== 'CLOTHOID' && h.kind !== 'CUBIC') return null;
    const r0 = h.startRadius ?? 0, r1 = h.endRadius ?? 0;
    if (r0 !== r1) return null;
    return r0 === 0 ? 'LINE' : 'CIRCULARARC';
}

/**
 * The evaluable segments of a horizontal design segment.
 *
 * @internal
 */
export function horizontalSegments(h: HorizontalSegment, i: number, cant?: CantAngles): Segment[] {
    if (h.length === 0) return [];
    return horizontalCurveSegments(h, i, cant).map((spec) => makeSegment(spec, 1, i));
}
