/**
 * The vertical alignment (profile) from `IfcAlignmentVerticalSegment`
 * design parameters: heights over the horizontal alignment's distance
 * along, in closed form.
 *
 * | kind             | height h(x), x from the segment's start                 |
 * |------------------|---------------------------------------------------------|
 * | CONSTANTGRADIENT | h0 + g0·x                                               |
 * | PARABOLICARC     | h0 + g0·x + (g1 − g0)·x²/(2L)                           |
 * | CIRCULARARC      | h0 + R·(cos α0 − cos α), sin α = sin α0 + x/R, α0 = atan g0, R = L/(sin α1 − sin α0) |
 * | CLOTHOID         | not evaluated: IFC 4.3 gives one radius, too few to fix a clothoid, and neither IfcOpenShell 0.9 nor the buildingSMART test files evaluate it |
 *
 * Grades are rises over runs (0.02 = 2%); curvature is signed, + for a sag
 * (concave up).
 */
import { civilRefusal, finite } from './refusal';
import { say } from '../messages/say';
import * as libm from '../math/fdlibm';

/**
 * The kinds of profile curve `IfcAlignmentVerticalSegment` names.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type VerticalKind = 'CONSTANTGRADIENT' | 'PARABOLICARC' | 'CIRCULARARC' | 'CLOTHOID';

/**
 * `IfcAlignmentVerticalSegment`'s design parameters, in meters.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VerticalSegment {
    /** The kind of profile curve. */
    readonly kind: VerticalKind;
    /** Where the segment starts, in meters along the alignment. */
    readonly startDistAlong: number;
    /** The segment's length measured along the horizontal layout, in meters. */
    readonly horizontalLength: number;
    /** The height at the segment's start, in meters. */
    readonly startHeight: number;
    /** The grade at the segment's start, as rise over run. */
    readonly startGradient: number;
    /** The grade at the segment's end, as rise over run. */
    readonly endGradient: number;
    /** As stated in the file; the arc's radius is computed from the grades and length, and this is not needed. */
    readonly radiusOfCurvature?: number | null;
}

/**
 * A height on the profile: the height, its grade (rise over run) and the profile's signed curvature (+ sag).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ProfilePoint {
    /** The height, in meters. */
    readonly height: number;
    /** The grade, as rise over run. */
    readonly grade: number;
    /** The profile's signed curvature, in 1/meters, positive in a sag. */
    readonly curvature: number;
}

/**
 * @internal
 */
export interface ProfilePiece { from: number; length: number; at(x: number): ProfilePoint }

/**
 * @internal
 */
export function verticalPiece(v: VerticalSegment, i: number): ProfilePiece {
    const from = finite(v.startDistAlong, 'startDistAlong', i);
    const L = finite(v.horizontalLength, 'horizontalLength', i);
    if (!(L >= 0)) throw civilRefusal('bad-input', say('civil.negative-length#horizontal', { segment: i }), i);
    const h0 = finite(v.startHeight, 'startHeight', i), g0 = finite(v.startGradient, 'startGradient', i);
    switch (v.kind) {
        case 'CONSTANTGRADIENT':
            return { from, length: L, at: (x) => ({ height: h0 + g0 * x, grade: g0, curvature: 0 }) };
        case 'PARABOLICARC': {
            const g1 = finite(v.endGradient, 'endGradient', i);
            const c = L > 0 ? (g1 - g0) / L : 0;
            return {
                from, length: L,
                at: (x) => { const g = g0 + c * x; return { height: h0 + g0 * x + (c * x * x) / 2, grade: g, curvature: c / Math.pow(1 + g * g, 1.5) }; },
            };
        }
        case 'CIRCULARARC': {
            const g1 = finite(v.endGradient, 'endGradient', i);
            const a0 = libm.atan(g0), a1 = libm.atan(g1);
            const ds = libm.sin(a1) - libm.sin(a0);
            if (ds === 0) return { from, length: L, at: (x) => ({ height: h0 + g0 * x, grade: g0, curvature: 0 }) };
            const R = L / ds, s0 = libm.sin(a0), c0 = libm.cos(a0);
            return {
                from, length: L,
                at: (x) => {
                    const s = s0 + x / R, c = Math.sqrt(Math.max(0, 1 - s * s));
                    return { height: h0 + R * (c0 - c), grade: s / c, curvature: 1 / R };
                },
            };
        }
        case 'CLOTHOID':
            throw civilRefusal('not-yet', say('civil.vertical-clothoid', { segment: i }), i);
        default:
            throw civilRefusal('unknown-kind', say('civil.unknown-kind', { part: 'vertical', segment: i, kind: (v as { kind: string }).kind }), i);
    }
}
