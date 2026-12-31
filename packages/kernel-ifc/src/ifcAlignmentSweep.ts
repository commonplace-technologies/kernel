/**
 * Area sweeps along an alignment curve: an
 * `IfcFixedReferenceSweptAreaSolid` or
 * `IfcDirectrixDerivedReferenceSweptAreaSolid` whose directrix is an
 * `IfcGradientCurve`, an `IfcSegmentedReferenceCurve` or a composite curve
 * of `IfcCurveSegment`s (the curves `IfcAlignmentCurves` reads).
 *
 * The profile stands square to the directrix's tangent wherever it is.
 * Its `x` is the fixed reference made square to the tangent, and its `y`
 * the tangent × `x`. A directrix-derived reference is the same, then
 * turned about the tangent as far as the directrix's tangent plane has
 * turned since the directrix's start (its cant's roll), as IFC 4.3
 * defines it. (IfcOpenShell 0.9 takes the directrix's own left as `x`
 * instead, whatever the reference; we follow the standard.) `StartParam` and `EndParam` are
 * distances along the directrix (along its plan, for a gradient or
 * segmented reference curve), its whole length where absent.
 *
 * Each profile corner runs along a rail, built as in a sectioned solid:
 * cubic Hermite spans within the file's precision, the faces between two
 * rails ruled exactly (each section is the profile, moved rigidly) and
 * the ends flat. A profile with curved edges is refused.
 */

import type { ImportShell } from '@commonplace-technologies/kernel/step-support';
import type { StepEntity } from '@commonplace-technologies/kernel/step-support';
import { IfcAlignmentCurves, type AlignmentFrame } from './ifcAlignmentCurve';
import { apply, cross, det3, dot, IfcUnsupported, listOf, mul, num, unit, type IfcModel, type Mat4, type V3 } from './ifcModel';
import type { IfcProfiles, P2 } from './ifcProfile';
import { railShells } from './ifcSectioned';
import { RESOLUTION_REL, say, sentences } from '@commonplace-technologies/kernel/step-support';
import { hypot2, hypot3 } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/**
 * Whether `e` (an area sweep) runs along a curve read as an alignment
 * curve rather than as lines and arcs: a gradient or segmented reference
 * curve, a curve segment, or a composite curve of curve segments.
 * @internal
 */
export function sweepsAlongAlignment(g: IfcModel, e: StepEntity): boolean {
    if (e.type !== 'IFCFIXEDREFERENCESWEPTAREASOLID' && e.type !== 'IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID') return false;
    const d = g.maybe(e.args[2]) ? g.entity(e.args[2], e.type) : null;
    if (!d || !IfcAlignmentCurves.reads(d)) return false;
    if (d.type !== 'IFCCOMPOSITECURVE') return true;
    return listOf(d.args[0]).some((s) => g.entity(s, d.type).type === 'IFCCURVESEGMENT');
}

/**
 * The shells of an area sweep along an alignment curve (one per piece
 * of a composite profile), and how many rail spans were fitted.
 * @internal
 */
export function alignmentSweepShells(g: IfcModel, profiles: IfcProfiles, curves: IfcAlignmentCurves, e: StepEntity, m: Mat4, tolerance: number): { shells: ImportShell[]; fitted: number } {
    // (SweptArea, Position, Directrix, StartParam, EndParam, FixedReference)
    const a = e.args;
    const placed = g.maybe(a[1]) ? mul(m, g.axis2(a[1])) : m;
    const curve = curves.curve(g.entity(a[2], e.type));
    const slack = Math.max(RESOLUTION_REL * Math.max(1, Math.abs(curve.end)), g.eps);
    const param = (v: (typeof a)[number], fallback: number) => {
        const x = num(v);
        return x === null ? fallback : x * g.scale;
    };
    let start = param(a[3], curve.start), end = param(a[4], curve.end);
    if (start < curve.start - slack || end > curve.end + slack) throw new IfcUnsupported(e.type, sentences(say('ifc-why.startparam-endparam-past-end-directrix')));
    start = Math.max(start, curve.start);
    end = Math.min(end, curve.end);
    if (!(end - start > slack)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.startparam-not-before-endparam')));

    const fixed = unit(g.direction(a[5]), e.type);
    // A directrix-derived reference also turns with the directrix's tangent plane: by its cant's roll since its start.
    const derived = e.type === 'IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID';
    const roll0 = derived ? rollOf(curve.frame(curve.start)) : 0;
    /** The profile's frame at `u`: its origin, `x` and `y`. */
    const frame = (u: number, after?: boolean): { p: V3; x: V3; y: V3 } => {
        const f: AlignmentFrame = curve.frame(u, after);
        const along = dot(fixed, f.t);
        const square: V3 = [fixed[0] - along * f.t[0], fixed[1] - along * f.t[1], fixed[2] - along * f.t[2]];
        if (!(hypot3(square[0], square[1], square[2]) > RESOLUTION_REL)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.fixed-reference-along-directrix')));
        let x = unit(square, e.type);
        if (derived) {
            const r = rollOf(f) - roll0, w = cross(f.t, x), c = libm.cos(r), s = libm.sin(r);
            x = [x[0] * c + w[0] * s, x[1] * c + w[1] * s, x[2] * c + w[2] * s];
        }
        return { p: f.p, x, y: cross(f.t, x) };
    };

    // A mirroring map turns the faces inside out: run each loop the other way to keep them outward.
    const mirrored = det3(placed) < 0;
    const shells: ImportShell[] = [];
    let fitted = 0;
    // A joint within the file's precision of an end is that end: the frame may turn at a joint, and a span must not cross one.
    const near = (u: number) => curve.breaks.find((b) => Math.abs(b - u) <= slack) ?? u;
    const stops = [near(start), ...curve.breaks.filter((b) => b > start + slack && b < end - slack), near(end)];
    for (const profile of profiles.pieces(g.entity(a[0], e.type))) {
        const loops = [profile.outer, ...profile.holes];
        if (loops.some((l) => l.some((s) => s.arc || s.bez))) throw new IfcUnsupported(e.type, sentences(say('ifc-why.curved-profile-edge-swept-along')));
        const points: P2[][] = loops.map((l) => (mirrored ? [...l].reverse() : l).map((s) => s.p));
        const rail = (k: number, i: number, u: number, after?: boolean): V3 => {
            const [px, py] = points[k][i];
            const f = frame(u, after);
            return apply(placed, [0, 1, 2].map((c) => f.p[c] + px * f.x[c] + py * f.y[c]));
        };
        const built = railShells(rail, points.map((l) => l.length), stops, tolerance, true, e.type);
        pushAll(shells, built.shells);
        fitted += built.fitted;
    }
    return { shells, fitted };
}

/** How far a frame's left is turned up about its tangent from level (its cant's roll; 0 without one). */
function rollOf(f: AlignmentFrame): number {
    const h = hypot2(f.t[0], f.t[1]);
    if (!(h > RESOLUTION_REL)) return 0;
    const level: V3 = [-f.t[1] / h, f.t[0] / h, 0];
    const up = cross(f.t, level);
    return libm.atan2(dot(f.left, up), dot(f.left, level));
}
