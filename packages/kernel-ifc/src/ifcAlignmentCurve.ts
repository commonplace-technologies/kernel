/**
 * IFC 4.3 alignment curves, evaluated by distance along: a composite curve
 * of `IfcCurveSegment`s (the horizontal alignment), a gradient curve over
 * one (the vertical alignment, heights in the plane of distance along and
 * height) and a segmented reference curve over that (the cant: a
 * deviating elevation and a roll about the tangent).
 *
 * Each segment is cut from its parent curve and set in place by
 * kernel-civil's `makeSegment` (`packages/kernel/src/core/civil`), which takes a segment's
 * start and length as lengths or as parameter values and evaluates every
 * parent kind IFC 4.3 names: the line, the circle, the clothoid, the
 * second-, third- and seventh-order polynomial spirals, the cosine and sine
 * spirals and the polynomial curve. Spirals are integrated by
 * Gauss–Legendre quadrature of their Fresnel-type integrals, to the
 * precision of a double; a height on a gradient segment at a distance along
 * is found by Newton–Raphson iteration.
 *
 * A cant segment's parent is read as IfcOpenShell 0.9 reads it: the
 * deviating elevation is the segment's length times the parent's
 * curvature, and the roll turns from the segment's own Axis to the next
 * segment's (or the curve's end point's) in step with it.
 * @internal
 */
import { CivilRefusal, headingRadians, say, sentences } from '@commonplace-technologies/kernel/step-support';
import { makeSegment, type Measure, type Segment } from '@commonplace-technologies/kernel/step-support';
import { makeParent, type ParentSpec, type Placement2 } from '@commonplace-technologies/kernel/step-support';
import { CENTRAL_DIFFERENCE_STEP, RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { hypot2 } from '@commonplace-technologies/kernel/step-support';
import type { StepEntity, StepValue } from '@commonplace-technologies/kernel/step-support';
import { cross, IfcUnsupported, len, listOf, num, unit, type IfcModel, type V3 } from './ifcModel';
import type { PathPiece3 } from './ifcSweptDisk';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { maxOf, minOf } from '@commonplace-technologies/kernel/step-support';

/**
 * A frame on an alignment curve: the point, the unit tangent (with the
 * grade), and left and up square to it, turned about it by the cant.
 * Without a cant, left is level and up lies in the upright plane through
 * the tangent.
 * @internal
 */
export interface AlignmentFrame { p: V3; t: V3; left: V3; up: V3 }

/**
 * A horizontal piece of an alignment curve: from `from` along the curve
 * for `length`, its parent's kind, and its point, heading and curvature
 * `d` along it, in the plane.
 * @internal
 */
export interface PlanPiece { from: number; length: number; segment: Segment }

/**
 * An alignment curve read: its horizontal length, its frame at a distance
 * along the horizontal curve, the distances where any of its pieces meet
 * (from its start to its end), and the range `[start, end]` its frame is
 * defined over (a profile or cant may cover less than the plan).
 * @internal
 */
export interface AlignmentCurve {
    readonly what: string;
    readonly plan: readonly PlanPiece[];
    /** Whether it has a profile (heights other than 0); a flat curve lies in z = 0. */
    readonly graded: boolean;
    readonly start: number;
    readonly end: number;
    readonly breaks: readonly number[];
    /** A curve read as lines and arcs (not an alignment curve): those pieces, in the frame of the file. */
    readonly path?: readonly PathPiece3[];
    /** The frame at `u`; at a joint, of the piece that ends there, or (`after`) of the one that starts there. */
    frame(u: number, after?: boolean): AlignmentFrame;
}

/** A profile or cant piece: from `from` (distance along the plan) for `span`, its value, slope (per unit along) and roll there. */
interface ProfilePiece { from: number; span: number; at(u: number): { z: number; slope: number; roll: number } }

const turn = (a: V3, b: V3, c: number, s: number): V3 => [a[0] * c + b[0] * s, a[1] * c + b[1] * s, a[2] * c + b[2] * s];

/**
 * Reads alignment curves for one file, each once.
 * @internal
 */
export class IfcAlignmentCurves {
    private readonly g: IfcModel;
    private readonly known = new Map<number, AlignmentCurve>();
    /** Segment starts the file leaves out, worked out from the curvature the segment before it ends with (see `segment`). */
    inferredStarts = 0;
    private readonly other: ((e: StepEntity) => PathPiece3[]) | null;
    /** `other` reads any other curve as lines and arcs (`IfcDirectrix.pieces`), evaluated by length along it. */
    constructor(g: IfcModel, other: ((e: StepEntity) => PathPiece3[]) | null = null) {
        this.g = g;
        this.other = other;
    }

    /** Whether `e` is a curve this reads. */
    static reads(e: StepEntity): boolean {
        return e.type === 'IFCCOMPOSITECURVE' || e.type === 'IFCGRADIENTCURVE' || e.type === 'IFCSEGMENTEDREFERENCECURVE' || e.type === 'IFCCURVESEGMENT';
    }

    /** The alignment curve `e` (a composite, gradient or segmented reference curve of curve segments, or one curve segment). */
    curve(e: StepEntity): AlignmentCurve {
        const known = this.known.get(e.id);
        if (known) return known;
        let out: AlignmentCurve;
        try {
            out = this.read(e);
        } catch (err) {
            if (err instanceof CivilRefusal) throw new IfcUnsupported(e.type, err.message);
            throw err;
        }
        this.known.set(e.id, out);
        return out;
    }

    private read(e: StepEntity): AlignmentCurve {
        switch (e.type) {
            case 'IFCCURVESEGMENT':
            case 'IFCCOMPOSITECURVE': {
                // A composite curve of IfcCompositeCurveSegments (IFC4's kind) is a curve of lines and arcs.
                if (e.type === 'IFCCOMPOSITECURVE' && this.other && listOf(e.args[0]).some((v) => this.g.maybe(v)?.type !== 'IFCCURVESEGMENT')) return pathCurve(e.type, this.other(e));
                const plan = e.type === 'IFCCURVESEGMENT' ? [{ from: 0, length: 0, segment: this.segment(e) }].map((p) => ({ ...p, length: p.segment.length })) : this.plan(e);
                return flatCurve(e.type, plan);
            }
            case 'IFCGRADIENTCURVE': {
                // (Segments, SelfIntersect, BaseCurve, EndPoint)
                const base = this.curve(this.g.entity(e.args[2], e.type));
                if (base.graded) throw new IfcUnsupported(e.type, sentences(say('ifc-why.gradient-curve-over-graded-curve')));
                return withProfile(e.type, base, this.gradient(e), null);
            }
            case 'IFCSEGMENTEDREFERENCECURVE': {
                // (Segments, SelfIntersect, BaseCurve, EndPoint)
                const base = this.g.entity(e.args[2], e.type);
                if (base.type !== 'IFCGRADIENTCURVE') throw new IfcUnsupported(e.type, sentences(say('ifc-why.segmented-reference-curve-not-over')));
                const plan = this.curve(this.g.entity(base.args[2], base.type));
                return withProfile(e.type, plan, this.gradient(base), this.cant(e));
            }
            default:
                if (this.other && !(e.type === 'IFCCOMPOSITECURVE')) return pathCurve(e.type, this.other(e));
                throw new IfcUnsupported(e.type, sentences(say('ifc-why.curve-kind-not-read')));
        }
    }

    /** A composite curve's segments end to end. */
    private plan(e: StepEntity): PlanPiece[] {
        const out: PlanPiece[] = [];
        let from = 0, prevTransition = '';
        for (const v of listOf(e.args[0])) {
            const s = this.g.entity(v, e.type);
            if (s.type !== 'IFCCURVESEGMENT') throw new IfcUnsupported(s.type, sentences(say('ifc-why.expected-curve-segment')));
            const before = out.length ? { segment: out[out.length - 1].segment, transition: prevTransition } : undefined;
            const segment = this.segment(s, before);
            prevTransition = s.args[0]?.k === 'enum' ? s.args[0].v : '';
            out.push({ from, length: segment.length, segment });
            from += segment.length;
        }
        if (!out.length) throw new IfcUnsupported(e.type, sentences(say('ifc-why.alignment-curve-no-segments')));
        return out;
    }

    /** A gradient curve's segments, each a height over its run of distance along. */
    private gradient(e: StepEntity): ProfilePiece[] {
        const out: ProfilePiece[] = [];
        for (const v of listOf(e.args[0])) {
            const s = this.g.entity(v, e.type);
            if (s.type !== 'IFCCURVESEGMENT') throw new IfcUnsupported(s.type, sentences(say('ifc-why.expected-curve-segment')));
            const seg = this.segment(s);
            const a = seg.at(0), b = seg.at(seg.length);
            if (!forwardThroughout(seg)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.gradient-segment-runs-backward-straight')));
            const u0 = a.point[0], span = b.point[0] - u0;
            out.push({
                from: u0, span,
                at: (u) => {
                    // The length along the segment at which it reaches distance `u`: Newton–Raphson iteration (x′ = cos heading > 0).
                    let d = Math.min(Math.max(0, (u - u0) / libm.cos(headingRadians(a))), seg.length);
                    for (let i = 0; i < 50; i++) {
                        const w = seg.at(d);
                        const step = (w.point[0] - u) / libm.cos(headingRadians(w));
                        d -= step;
                        if (Math.abs(step) <= RESOLUTION_REL * Math.max(1, Math.abs(d))) break;
                    }
                    const w = seg.at(d);
                    return { z: w.point[1], slope: libm.tan(headingRadians(w)), roll: 0 };
                },
            });
        }
        if (!out.length) throw new IfcUnsupported(e.type, sentences(say('ifc-why.gradient-curve-no-segments')));
        return out;
    }

    /**
     * A segmented reference curve's segments: each a deviating elevation
     * over its run and a roll about the tangent, read as IfcOpenShell 0.9
     * reads them (see the module comment).
     */
    private cant(e: StepEntity): ProfilePiece[] {
        const segs = listOf(e.args[0]).map((v) => this.g.entity(v, e.type));
        const placements = segs.map((s) => {
            if (s.type !== 'IFCCURVESEGMENT') throw new IfcUnsupported(s.type, sentences(say('ifc-why.expected-curve-segment')));
            return this.cantPlacement(this.g.entity(s.args[1], s.type));
        });
        const endPoint = this.g.maybe(e.args[3]);
        const out: ProfilePiece[] = [];
        segs.forEach((s, k) => {
            const p = placements[k];
            const next = k + 1 < segs.length ? placements[k + 1] : endPoint ? this.cantPlacement(endPoint) : p;
            const seg = this.segment(s);
            const length = seg.length;
            const kappa = (d: number) => seg.at(Math.min(Math.max(0, d), length)).curvature;
            // The cant function c(d) = L·κ(d): the deviating elevation, unless the segment's two ends stand at one elevation.
            const c0 = length * kappa(0), c1 = length * kappa(length);
            const level = Math.abs(next.y - p.y) <= RESOLUTION_REL * Math.max(1, Math.abs(p.y));
            const dc = c1 - c0;
            out.push({
                from: p.x, span: length,
                at: (u) => {
                    const d = Math.min(Math.max(0, u - p.x), length);
                    const c = length * kappa(d);
                    const f = Math.abs(dc) > RESOLUTION_REL ? (c - c0) / dc : length > 0 ? d / length : 0;
                    // The slope of the cant function by a central difference: κ is smooth along a segment.
                    const h = Math.max(1, length) * CENTRAL_DIFFERENCE_STEP;
                    const slope = level ? 0 : (length * (kappa(Math.min(length, d + h)) - kappa(Math.max(0, d - h)))) / (Math.min(length, d + h) - Math.max(0, d - h));
                    return { z: level ? p.y : p.y + c - c0, slope, roll: p.roll + (next.roll - p.roll) * f };
                },
            });
        });
        if (!out.length) throw new IfcUnsupported(e.type, sentences(say('ifc-why.segmented-reference-curve-no-segments')));
        return out;
    }

    /** A cant segment's placement: where it starts along, its elevation there, and its roll from level (+ the left side up). */
    private cantPlacement(pl: StepEntity): { x: number; y: number; roll: number } {
        const o = this.g.point(pl.args[0]);
        // Placed in 2D: its location only, level (a 2D placement carries no roll).
        if (pl.type === 'IFCAXIS2PLACEMENT2D') return { x: o[0], y: o[1], roll: 0 };
        if (pl.type !== 'IFCAXIS2PLACEMENT3D') throw new IfcUnsupported(pl.type, sentences(say('ifc-why.expected-axis-placement')));
        const axis = this.g.maybe(pl.args[1]) ? unit(this.g.direction(pl.args[1]), pl.type) : [0, 0, 1];
        // IfcOpenShell: the cross slope angle from the horizontal to the left is atan2(Axis.z, Axis.y), π/2 when level.
        return { x: o[0], y: o[1], roll: libm.atan2(axis[2], axis[1]) - Math.PI / 2 };
    }

    /**
     * `IfcCurveSegment(Transition, Placement, SegmentStart, SegmentLength, ParentCurve)` set in place.
     * A SegmentStart the file leaves out (it is required) is worked out where
     * the segment `before` it declares it continues with the same curvature
     * (`CONTSAMEGRADIENTSAMECURVATURE`): the start on the parent curve where
     * its curvature, along the segment's run, is the one `before` ends with,
     * found by Newton–Raphson iteration. Counted in `inferredStarts`.
     */
    private segment(e: StepEntity, before?: { segment: Segment; transition: string }): Segment {
        const g = this.g;
        const spec = this.parentSpec(g.entity(e.args[4], e.type));
        const pl = g.entity(e.args[1], e.type);
        const o = g.point(pl.args[0]);
        const k = pl.type === 'IFCAXIS2PLACEMENT3D' ? 2 : 1;
        if (pl.type !== 'IFCAXIS2PLACEMENT2D' && pl.type !== 'IFCAXIS2PLACEMENT3D') throw new IfcUnsupported(pl.type, sentences(say('ifc-why.expected-axis-placement')));
        const x = g.maybe(pl.args[k]) ? g.direction(pl.args[k]) : [1, 0, 0];
        if (!(hypot2(x[0], x[1]) > RESOLUTION_REL)) throw new IfcUnsupported(pl.type, sentences(say('ifc-why.segment-direction-no-length-plane')));
        const placement: Placement2 = { location: [o[0], o[1]], direction: libm.atan2(x[1], x[0]) };
        const segmentLength = this.measure(e.args[3], spec, e.type);
        const segmentStart = num(e.args[2]) === null && before?.transition === 'CONTSAMEGRADIENTSAMECURVATURE' ? this.startFrom(before.segment, spec, segmentLength, e.type) : this.measure(e.args[2], spec, e.type);
        return makeSegment({ placement, segmentStart, segmentLength, parentCurve: spec }, g.radians);
    }

    /** The start on `spec` where its curvature along the segment's run is the curvature `before` ends with. */
    private startFrom(before: Segment, spec: ParentSpec, segmentLength: Measure, what: string): Measure {
        const raw = 'length' in segmentLength ? segmentLength.length : segmentLength.parameter;
        if (!('length' in segmentLength) || !(Math.abs(raw) > 0)) throw new IfcUnsupported(what, sentences(say('ifc-why.segment-without-start-length-given')));
        const parent = makeParent(spec, Math.abs(raw), this.g.radians);
        const sense = raw < 0 ? -1 : 1;
        const want = before.at(before.length).curvature;
        const scale = Math.max(1, Math.abs(raw));
        const h = scale * CENTRAL_DIFFERENCE_STEP;
        let s = 0;
        // A line or circle is the same curve from any start: its start is 0.
        const steady = Math.abs(parent.curvature(h) - parent.curvature(-h)) <= RESOLUTION_REL * Math.max(1 / scale, Math.abs(parent.curvature(0)));
        if (!steady) {
            for (let i = 0; i < 50; i++) {
                const slope = (sense * (parent.curvature(s + h) - parent.curvature(s - h))) / (2 * h);
                if (!(Math.abs(slope) > 0)) break;
                const step = (sense * parent.curvature(s) - want) / slope;
                s -= step;
                if (Math.abs(step) <= RESOLUTION_REL * Math.max(scale, Math.abs(s))) break;
            }
            // Matched within the resolution: the turn the miss would make over the segment's length.
            if (!(Math.abs(sense * parent.curvature(s) - want) * scale <= RESOLUTION_REL * Math.max(1, Math.abs(want) * scale))) throw new IfcUnsupported(what, sentences(say('ifc-why.segment-without-start-whose-curvature')));
        }
        this.inferredStarts++;
        return { kind: 'length', length: s };
    }

    /** A segment's start or length: a length (in the IR's units) or a parameter value (a spiral's is its arc length, so scaled too). */
    private measure(v: StepValue | undefined, spec: ParentSpec, what: string): Measure {
        const x = num(v);
        if (x === null) throw new IfcUnsupported(what, sentences(say('ifc-why.segment-without-start-length')));
        if (v?.k === 'typed' && v.type === 'IFCPARAMETERVALUE') {
            const arcParam = spec.kind !== 'line' && spec.kind !== 'circle' && spec.kind !== 'polynomialCurve';
            return { kind: 'parameter', parameter: arcParam ? x * this.g.scale : x };
        }
        return { kind: 'length', length: x * this.g.scale };
    }

    /** A parent curve as kernel-civil takes it, lengths in the IR's units. */
    private parentSpec(e: StepEntity): ParentSpec {
        const g = this.g, a = e.args, sc = g.scale;
        const position = (v: StepValue | undefined): Placement2 | undefined => {
            const pos = g.maybe(v);
            if (!pos) return undefined;
            if (pos.type === 'IFCAXIS2PLACEMENT3D') {
                const z = g.maybe(pos.args[1]) ? unit(g.direction(pos.args[1]), pos.type) : [0, 0, 1];
                if (Math.abs(z[2] - 1) > RESOLUTION_REL) throw new IfcUnsupported(pos.type, sentences(say('ifc-why.parent-curve-placed-out-plane')));
            }
            const o = g.point(pos.args[0]);
            const xr = g.maybe(pos.args[pos.type === 'IFCAXIS2PLACEMENT3D' ? 2 : 1]) ? g.direction(pos.args[pos.type === 'IFCAXIS2PLACEMENT3D' ? 2 : 1]) : [1, 0, 0];
            return { location: [o[0], o[1]], direction: libm.atan2(xr[1], xr[0]) };
        };
        const len = (v: StepValue | undefined): number | null => { const x = num(v); return x === null ? null : x * sc; };
        switch (e.type) {
            case 'IFCLINE': {
                // (Pnt, Dir: IfcVector(Orientation, Magnitude))
                const p = g.point(a[0]);
                const vec = g.entity(a[1], e.type);
                const d = unit(g.direction(vec.args[0]), vec.type);
                const m = (num(vec.args[1]) ?? NaN) * sc;
                return { kind: 'line', point: [p[0], p[1]], direction: [d[0] * m, d[1] * m] };
            }
            case 'IFCCIRCLE':
                return { kind: 'circle', position: position(a[0]), radius: (num(a[1]) ?? NaN) * sc };
            case 'IFCCLOTHOID':
                return { kind: 'clothoid', position: position(a[0]), clothoidConstant: (num(a[1]) ?? NaN) * sc };
            case 'IFCSECONDORDERPOLYNOMIALSPIRAL':
                // (Position, QuadraticTerm, LinearTerm, ConstantTerm)
                return { kind: 'polynomialSpiral', position: position(a[0]), terms: [len(a[3]), len(a[2]), len(a[1])] };
            case 'IFCTHIRDORDERPOLYNOMIALSPIRAL':
                // (Position, CubicTerm, QuadraticTerm, LinearTerm, ConstantTerm)
                return { kind: 'polynomialSpiral', position: position(a[0]), terms: [len(a[4]), len(a[3]), len(a[2]), len(a[1])] };
            case 'IFCSEVENTHORDERPOLYNOMIALSPIRAL':
                // (Position, SepticTerm, SexticTerm, QuinticTerm, QuarticTerm, CubicTerm, QuadraticTerm, LinearTerm, ConstantTerm)
                return { kind: 'polynomialSpiral', position: position(a[0]), terms: [8, 7, 6, 5, 4, 3, 2, 1].map((i) => len(a[i])) };
            case 'IFCCOSINESPIRAL':
                // (Position, CosineTerm, ConstantTerm)
                return { kind: 'cosineSpiral', position: position(a[0]), cosineTerm: (num(a[1]) ?? NaN) * sc, constantTerm: len(a[2]) };
            case 'IFCSINESPIRAL':
                // (Position, SineTerm, LinearTerm, ConstantTerm)
                return { kind: 'sineSpiral', position: position(a[0]), sineTerm: (num(a[1]) ?? NaN) * sc, linearTerm: len(a[2]), constantTerm: len(a[3]) };
            case 'IFCPOLYNOMIALCURVE': {
                // (Position, CoefficientsX, CoefficientsY, CoefficientsZ)
                if (listOf(a[3]).some((v) => (num(v) ?? 0) !== 0)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.polynomial-curve-out-plane')));
                const cs = (v: StepValue | undefined) => listOf(v).map((x) => (num(x) ?? NaN) * sc);
                return { kind: 'polynomialCurve', position: position(a[0]), coefficientsX: cs(a[1]), coefficientsY: cs(a[2]) };
            }
            default:
                throw new IfcUnsupported(e.type, sentences(say('ifc-why.curve-kind-not-read-2')));
        }
    }
}

/** The piece of a run of pieces `u` falls in: where pieces meet, the one before. */
function pieceAt<T extends { from: number }>(pieces: readonly T[], length: (p: T) => number, u: number, after = false): T {
    const slack = RESOLUTION_REL * Math.max(1, Math.abs(u));
    for (const p of pieces) if (after ? u < p.from + length(p) - slack : u <= p.from + length(p) + slack) return p;
    return pieces[pieces.length - 1];
}

/** The level frame on a curve in z = 0. */
function flatCurve(what: string, plan: PlanPiece[]): AlignmentCurve {
    const end = plan[plan.length - 1].from + plan[plan.length - 1].length;
    return {
        what, plan, graded: false, start: 0, end,
        breaks: [...plan.map((p) => p.from), end],
        frame: (u, after) => {
            const piece = pieceAt(plan, (p) => p.length, u, after);
            const q = piece.segment.at(Math.min(Math.max(0, u - piece.from), piece.length));
            const c = libm.cos(headingRadians(q)), s = libm.sin(headingRadians(q));
            return { p: [q.point[0], q.point[1], 0], t: [c, s, 0], left: [-s, c, 0], up: [0, 0, 1] };
        },
    };
}

/**
 * A plan with a profile over it and, for a segmented reference curve, a
 * cant over that: heights added, the tangent pitched by the slope of both,
 * the frame rolled by the cant.
 */
function withProfile(what: string, plan: AlignmentCurve, profile: ProfilePiece[], cant: ProfilePiece[] | null): AlignmentCurve {
    // The span the pieces cover (a closing segment of no length may be placed anywhere, as some exporters write it).
    const covers = (pieces: ProfilePiece[]) => [minOf(pieces.map((p) => p.from)), maxOf(pieces.map((p) => p.from + p.span))];
    const [p0, p1] = covers(profile);
    const [c0, c1] = cant ? covers(cant) : [-Infinity, Infinity];
    const start = Math.max(plan.start, p0, c0), end = Math.min(plan.end, p1, c1);
    if (!(end > start)) throw new IfcUnsupported(what, sentences(say('ifc-why.profile-cant-does-not-overlap')));
    const breaks = [...new Set([...plan.breaks, ...profile.map((p) => p.from), ...(cant ?? []).map((p) => p.from), start, end])].filter((b) => b >= start && b <= end).sort((a, b) => a - b);
    return {
        what, plan: plan.plan, graded: true, start, end, breaks,
        frame: (u, after) => {
            const f = plan.frame(u, after);
            const v = pieceAt(profile, (p) => p.span, u, after).at(u);
            const c = cant ? pieceAt(cant, (p) => p.span, u, after).at(u) : { z: 0, slope: 0, roll: 0 };
            const slope = v.slope + c.slope;
            const n = Math.sqrt(1 + slope * slope);
            const t: V3 = [f.t[0] / n, f.t[1] / n, slope / n];
            const left0 = f.left;
            const up0 = cross(t, left0);
            const cr = libm.cos(c.roll), sr = libm.sin(c.roll);
            return { p: [f.p[0], f.p[1], v.z + c.z], t, left: turn(left0, up0, cr, sr), up: turn(up0, left0, cr, -sr) };
        },
    };
}

/** The length of a piece of a path of lines and arcs. */
const pieceLength = (p: PathPiece3): number => (p.arc ? Math.abs(p.arc.sweep) * len([p.from[0] - p.arc.center[0], p.from[1] - p.arc.center[1], p.from[2] - p.arc.center[2]]) : len([p.to[0] - p.from[0], p.to[1] - p.from[1], p.to[2] - p.from[2]]));

/**
 * A curve of lines and arcs (any curve `IfcDirectrix` reads) as an
 * alignment curve: evaluated by length along it, its frame left level and
 * up square to the tangent in the upright plane through it.
 * @internal
 */
function pathCurve(what: string, path: readonly PathPiece3[]): AlignmentCurve {
    if (path.some((p) => p.bezier)) throw new IfcUnsupported(what, sentences(say('ifc-why.curve-b-zier-pieces-directrix')));
    const pieces: { from: number; length: number; p: PathPiece3 }[] = [];
    let from = 0;
    for (const p of path) {
        const l = pieceLength(p);
        if (!(l > 0)) continue;
        pieces.push({ from, length: l, p });
        from += l;
    }
    if (!pieces.length) throw new IfcUnsupported(what, sentences(say('ifc-why.curve-no-length')));
    const graded = path.some((p) => [p.from, p.to, ...(p.arc ? [p.arc.center] : [])].some((q) => q[2] !== path[0].from[2])) || path.some((p) => p.arc && Math.abs(Math.abs(p.arc.normal[2]) - 1) > RESOLUTION_REL);
    return {
        what, plan: [], graded, start: 0, end: from, path,
        breaks: [...pieces.map((p) => p.from), from],
        frame: (u, after) => {
            const { p, from: f0, length } = pieceAt(pieces, (q) => q.length, u, after);
            const s = Math.min(Math.max(0, u - f0), length);
            let at: V3, t: V3;
            if (p.arc) {
                const { center: c, normal: n, sweep } = p.arc;
                const r0: V3 = [p.from[0] - c[0], p.from[1] - c[1], p.from[2] - c[2]];
                const ang = (s / length) * sweep, cs = libm.cos(ang), sn = libm.sin(ang);
                const k = cross(n, r0);
                at = [c[0] + r0[0] * cs + k[0] * sn, c[1] + r0[1] * cs + k[1] * sn, c[2] + r0[2] * cs + k[2] * sn];
                const w = Math.sign(sweep);
                t = unit([w * (k[0] * cs - r0[0] * sn), w * (k[1] * cs - r0[1] * sn), w * (k[2] * cs - r0[2] * sn)], what);
            } else {
                t = unit([p.to[0] - p.from[0], p.to[1] - p.from[1], p.to[2] - p.from[2]], what);
                at = [p.from[0] + t[0] * s, p.from[1] + t[1] * s, p.from[2] + t[2] * s];
            }
            const h = hypot2(t[0], t[1]);
            if (!(h > RESOLUTION_REL)) throw new IfcUnsupported(what, sentences(say('ifc-why.curve-runs-straight-up')));
            const left: V3 = [-t[1] / h, t[0] / h, 0];
            return { p: at, t, left, up: cross(t, left) };
        },
    };
}

/**
 * Whether a gradient segment runs forward (its heading within a right
 * angle of the distance axis) all along it: checked at its ends and
 * between samples close enough in heading that it cannot turn past
 * upright unseen, halving where two samples differ by more than π/8.
 */
function forwardThroughout(seg: Segment): boolean {
    let budget = 4096;
    const ok = (h: number) => libm.cos(h) > 0;
    const check = (s0: number, h0: number, s1: number, h1: number): boolean => {
        if (!ok(h0) || !ok(h1)) return false;
        if (Math.abs(libm.atan2(libm.sin(h1 - h0), libm.cos(h1 - h0))) <= Math.PI / 8) return true;
        if (--budget < 0) return false;
        const m = (s0 + s1) / 2, hm = headingRadians(seg.at(m));
        return check(s0, h0, m, hm) && check(m, hm, s1, h1);
    };
    const n = 16;
    let prev = headingRadians(seg.at(0));
    for (let i = 1; i <= n; i++) {
        const s = (seg.length * i) / n, h = headingRadians(seg.at(s));
        if (!check((seg.length * (i - 1)) / n, prev, s, h)) return false;
        prev = h;
    }
    return true;
}

/**
 * Whether every curve segment of an alignment curve (and of the curves it
 * stands on) has no length: an alignment of no length, which has no axis
 * to draw. Other curves are taken to have length.
 * @internal
 */
export function alignmentOfNoLength(g: IfcModel, e: StepEntity, depth = 0): boolean {
    if (depth > 4) return false;
    const segments = (c: StepEntity) => listOf(c.args[0]).map((v) => g.maybe(v)).filter((x): x is StepEntity => !!x);
    const none = (c: StepEntity) => segments(c).every((s) => s.type === 'IFCCURVESEGMENT' && (num(s.args[3]) ?? NaN) === 0);
    switch (e.type) {
        case 'IFCCURVESEGMENT': return (num(e.args[3]) ?? NaN) === 0;
        case 'IFCCOMPOSITECURVE': return none(e);
        case 'IFCGRADIENTCURVE':
        case 'IFCSEGMENTEDREFERENCECURVE': {
            const base = g.maybe(e.args[2]);
            return none(e) || (!!base && alignmentOfNoLength(g, base, depth + 1));
        }
        default: return false;
    }
}
