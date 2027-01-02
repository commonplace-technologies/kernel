/**
 * ADR-131 — STEP geometry by value: points, directions, placements, and
 * each curve as its exact NURBS form (`ImportNurbsCurve`). Pure functions
 * over a parsed Part 21 file (`StepFile.ts`), in the file's length unit
 * scaled by `scale` to the IR's.
 * @internal
 */
import type { StepEntity, StepFile, StepValue } from '../../StepFile';
import { partArgs } from '../../StepFile';
import type { ImportNurbsCurve } from '../importNurbs';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { UNIT_ZERO } from '../../../math/tolerances/basis';
import { hypot3 } from '../../../math/hypot';
import type { FaceSource } from '../../../half-edge/FaceSource';
import { say, sentences } from '../../../messages/say';
import * as libm from '../../../math/fdlibm';
import { maxOf, minOf } from '../../../lists';

/**
 * How deep a curve's basis may nest (a `TRIMMED_CURVE` of a `SURFACE_CURVE`
 * of …) before the reader refuses it: a writer nests two or three; a cycle
 * of references nests without end.
 * @internal
 */
export const MAX_CURVE_NESTING = 32;

/**
 * Why a STEP entity could not be read: its type, and a word on what was
 * wrong. Thrown inside the reader and caught per B-rep, so one bad body
 * refuses only itself.
 * @internal
 */
export class StepUnsupported extends Error {
    readonly entity: string;
    /** The face (its reference in the shell's list) being read when this was thrown, where the reader knows it. */
    face?: number;
    constructor(entity: string, detail = '') {
        super(`STEP ${entity}${detail ? `: ${detail}` : ''}`);
        this.entity = entity;
    }
}

/**
 * A 3×4 rigid (or uniformly scaled) placement: the columns x, y, z and the origin.
 * @internal
 */
export interface Frame { o: Vec3; x: Vec3; y: Vec3; z: Vec3 }

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => { const n = hypot3(a[0], a[1], a[2]); return n > 0 ? [a[0] / n, a[1] / n, a[2] / n] : a; };

/** @internal */
export const vec = { add, mul, dot, cross, unit, sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]] };

/** The B-spline curve subtypes ISO 10303-42 gives no knots of their own: their knots follow from degree and point count. */
const KNOTLESS_CURVES: readonly string[] = ['UNIFORM_CURVE', 'QUASI_UNIFORM_CURVE', 'BEZIER_CURVE'];
/** The surface subtypes likewise, each direction on its own. */
const KNOTLESS_SURFACES: readonly string[] = ['UNIFORM_SURFACE', 'QUASI_UNIFORM_SURFACE', 'BEZIER_SURFACE'];
/** Every B-spline curve type the reader reads, simple or as a complex instance's part. */
const SPLINE_CURVES: readonly string[] = ['B_SPLINE_CURVE_WITH_KNOTS', ...KNOTLESS_CURVES];

type KnotKind = 'UNIFORM' | 'QUASI_UNIFORM' | 'BEZIER';

/**
 * The knot vector (multiplicities expanded) ISO 10303-42 gives a
 * knotless B-spline of `degree` with `count` control points: `UNIFORM`
 * runs -d, -d+1, …, count, each once (unclamped); `QUASI_UNIFORM` runs
 * 0 … count-d, the ends d+1 times; `BEZIER` (piecewise) runs 0 …
 * segments, the ends d+1 times and each join d times, so its points must
 * make whole segments (count − 1 a multiple of d).
 * @internal
 */
export function knotlessKnots(kind: KnotKind, degree: number, count: number): number[] {
    const d = degree, n = count;
    if (!(Number.isInteger(d) && d >= 1 && Number.isInteger(n) && n > d)) throw new StepUnsupported(`${kind}_B_SPLINE`, sentences(say('step-why.points-of-degree', { points: n, degree: d })));
    if (kind === 'UNIFORM') return Array.from({ length: n + d + 1 }, (_, i) => i - d);
    if (kind === 'QUASI_UNIFORM') return [...Array(d).fill(0) as number[], ...Array.from({ length: n - d + 1 }, (_, i) => i), ...Array(d).fill(n - d) as number[]];
    if ((n - 1) % d !== 0) throw new StepUnsupported('BEZIER_B_SPLINE', sentences(say('step-why.bezier-whole-segments', { points: n, degree: d })));
    const segments = (n - 1) / d;
    return Array.from({ length: segments + 1 }, (_, i) => Array(i === 0 || i === segments ? d + 1 : d).fill(i) as number[]).flat();
}

/**
 * A B-spline's knot vector from its STEP multiplicities and distinct
 * values, checked before anything is allocated: an untrusted file's
 * multiplicity is a count it asks the reader to fill, so one
 * `(2000000000)` would exhaust memory. The degree must be a whole number
 * the control points can carry (`1 ≤ degree < count`), the two lists must
 * pair up, every multiplicity must be a whole number from 1, and their
 * sum must be the `count + degree + 1` knots a B-spline of `count`
 * control points has.
 * @internal
 */
export function expandKnots(entity: string, mults: readonly number[], values: readonly number[], count: number, degree: number): number[] {
    if (!(Number.isInteger(degree) && degree >= 1 && Number.isInteger(count) && count > degree)) {
        throw new StepUnsupported(entity, sentences(say('step-why.control-points-of-degree', { count, degree })));
    }
    if (mults.length !== values.length) throw new StepUnsupported(entity, sentences(say('step-why.multiplicities-for-knots', { multiplicities: mults.length, knots: values.length })));
    let total = 0;
    for (const m of mults) {
        if (!(Number.isInteger(m) && m >= 1)) throw new StepUnsupported(entity, sentences(say('step-why.knot-multiplicity', { multiplicity: m })));
        total += m;
    }
    if (total !== count + degree + 1) throw new StepUnsupported(entity, sentences(say('step-why.knots-for-control-points', { knots: total, count, degree })));
    const knots: number[] = [];
    const at = apartKnots(mults, values, degree);
    for (let i = 0; i < mults.length; i++) for (let j = 0; j < mults[i]; j++) knots.push(at[i]);
    return knots;
}

/**
 * The knot values with those a writer rounded onto each other set apart. A
 * file states each knot once with its multiplicity, so a value stated more
 * than once in a row was several knots (ABC 0007 00072779: knots 1e-7
 * apart, all those under 1e-6 written as 0, 22 of them). Inside the
 * domain, past `degree` in all, they part the shape there and leave the
 * controls between shaping nothing; they are spaced evenly between the
 * knots either side. A run at an end is left to {@link withoutEmptyEnds}.
 */
function apartKnots(mults: readonly number[], values: readonly number[], degree: number): readonly number[] {
    let out: number[] | null = null;
    for (let i = 1, j = 1; i < values.length; i = j) {
        let m = mults[i];
        for (j = i + 1; j < values.length && values[j] === values[i]; j++) m += mults[j];
        if (j - i < 2 || m <= degree || j === values.length || !(values[i - 1] < values[i] && values[i] < values[j])) continue;
        out ??= [...values];
        for (let k = i; k < j; k++) out[k] = values[i - 1] + ((values[j] - values[i - 1]) * (k - i + 1)) / (j - i + 1);
    }
    return out ?? values;
}

/**
 * A B-spline curve whose first or last knot is written more than
 * `degree + 1` times without the empty spans that makes: a writer can give
 * the end knot twice a rounding apart, the pair even out of order (ABC
 * 00069758: 8.7e-19 four times, then 0 three times), each with its own
 * controls. The curve starts (ends) at the control its domain starts
 * (ends) at; the ones past it shape nothing and are left out. As it is
 * when neither end has a knot too many.
 * @internal
 */
export function withoutEmptyEnds(c: ImportNurbsCurve): ImportNurbsCurve {
    const { knots, degree } = c, order = degree + 1;
    // One span, its two knots written as one value (ABC 0007 00079561: 0 and 0): still its Bézier curve, run from 0 to 1.
    if (knots[knots.length - 1] === knots[0] && c.controls.length === order) return { ...c, knots: knots.map((_, i) => (i < order ? 0 : 1)) };
    const cut = emptyEnds(knots, degree);
    return cut ? { degree, knots: cut.knots, controls: c.controls.slice(cut.from, cut.to), weights: c.weights.slice(cut.from, cut.to) } : c;
}

/** The knots without the ones an end has too many, and the controls (from, to) they leave; `null` when neither end has. */
function emptyEnds(knots: readonly number[], degree: number): { knots: number[]; from: number; to: number } | null {
    const n = knots.length, order = degree + 1, count = n - order;
    const hair = UNIT_ZERO * (knots[n - 1] - knots[0]);
    if (!(hair > 0)) return null;
    let lead = 1, tail = 1;
    while (lead < n && Math.abs(knots[lead] - knots[0]) <= hair) lead++;
    while (tail < n && Math.abs(knots[n - 1 - tail] - knots[n - 1]) <= hair) tail++;
    const a = Math.max(0, lead - order), b = Math.max(0, tail - order);
    if ((!a && !b) || count - a - b < order) return null;
    const kept = knots.slice(a, n - b);
    // The end's knots one value, the one nearest the curve's own spans.
    if (a) kept.fill(maxOf(knots.slice(0, lead)), 0, order);
    if (b) kept.fill(minOf(knots.slice(n - tail)), kept.length - order);
    return { knots: kept, from: a, to: count - b };
}

/**
 * {@link withoutEmptyEnds} of a surface, each way (ABC 0007 00072779: seven
 * knots at 0 on a cubic, its first three rows a hair apart).
 * @internal
 */
export function withoutEmptySides(s: ImportNurbsSurface): ImportNurbsSurface {
    const u = emptyEnds(s.knotsU, s.degreeU), v = emptyEnds(s.knotsV, s.degreeV);
    if (!u && !v) return s;
    const [i0, i1] = u ? [u.from, u.to] : [0, s.countU], [j0, j1] = v ? [v.from, v.to] : [0, s.countV];
    const kept = <T>(net: readonly T[]) => Array.from({ length: i1 - i0 }, (_, i) => net.slice((i0 + i) * s.countV + j0, (i0 + i) * s.countV + j1)).flat();
    return { ...s, countU: i1 - i0, countV: j1 - j0, controls: kept(s.controls), weights: kept(s.weights), knotsU: u?.knots ?? s.knotsU, knotsV: v?.knots ?? s.knotsV };
}

/** Which knotless kind `type` (a curve or surface subtype) is, or null. */
const knotKindOf = (type: string): KnotKind | null => {
    const m = /^(UNIFORM|QUASI_UNIFORM|BEZIER)_(CURVE|SURFACE)$/.exec(type);
    return m ? m[1] as KnotKind : null;
};

/** The knotless kind of an entity: its own type when simple, else the kind its complex instance names among its parts. */
const knotKindOfEntity = (e: StepEntity): KnotKind | null => {
    if (!e.parts) return knotKindOf(e.type);
    for (const p of e.parts) { const k = knotKindOf(p.type); if (k) return k; }
    return null;
};

/**
 * Reads geometry entities of one file, scaling lengths by `scale`.
 * @internal
 */
export class StepGeometry {
    readonly file: StepFile;
    readonly scale: number;
    /** Where the file says each face's surface came from, by face entity number (`stepFaceSources.ts`); its gap in the IR's units. */
    faceSources: ReadonlyMap<number, FaceSource> = new Map();
    constructor(file: StepFile, scale: number) {
        this.file = file;
        this.scale = scale;
    }

    entity(v: StepValue | undefined, what: string): StepEntity {
        if (!v || v.k !== 'ref') throw new StepUnsupported(what, sentences(say('step-why.not-reference')));
        const e = this.file.get(v.id);
        if (!e) throw new StepUnsupported(what, sentences(say('step-why.missing-reference', { id: String(v.id) })));
        return e;
    }

    /** A number the file states; one past what a double holds is no number this reader can use. */
    num(v: StepValue | undefined): number {
        const x = v?.k === 'num' ? v.v : v?.k === 'typed' && v.args[0]?.k === 'num' ? v.args[0].v : NaN; // LENGTH_MEASURE(1.) and the like
        if (Number.isFinite(x)) return x;
        throw new StepUnsupported('number', sentences(say('step-why.not-number')));
    }

    nums(v: StepValue | undefined): number[] {
        if (v?.k !== 'list') throw new StepUnsupported('list', sentences(say('step-why.not-list')));
        return v.items.map((x) => this.num(x));
    }

    /** A `CARTESIAN_POINT`, scaled. */
    point(v: StepValue | undefined): Vec3 {
        const e = this.entity(v, 'CARTESIAN_POINT');
        if (e.type !== 'CARTESIAN_POINT') throw new StepUnsupported(e.type, sentences(say('step-why.expected-cartesian-point')));
        const c = this.nums(e.args[1]);
        return [(c[0] ?? 0) * this.scale, (c[1] ?? 0) * this.scale, (c[2] ?? 0) * this.scale];
    }

    /** A `CARTESIAN_POINT` of a parameter space (a pcurve's): its coordinates as given, not scaled, `z` 0. */
    parameterPoint(v: StepValue | undefined): Vec3 {
        const e = this.entity(v, 'CARTESIAN_POINT');
        if (e.type !== 'CARTESIAN_POINT') throw new StepUnsupported(e.type, sentences(say('step-why.expected-cartesian-point')));
        const c = this.nums(e.args[1]);
        return [c[0] ?? 0, c[1] ?? 0, 0];
    }

    /** A `DIRECTION`, normalized. */
    direction(v: StepValue | undefined): Vec3 {
        const e = this.entity(v, 'DIRECTION');
        if (e.type !== 'DIRECTION') throw new StepUnsupported(e.type, sentences(say('step-why.expected-direction')));
        const c = this.nums(e.args[1]);
        return unit([c[0] ?? 0, c[1] ?? 0, c[2] ?? 0]);
    }

    /**
     * An `AXIS2_PLACEMENT_3D(name, location, axis, ref_direction)`: z the
     * axis (default +Z), x the reference direction made perpendicular to it.
     */
    frame(v: StepValue | undefined): Frame {
        const e = this.entity(v, 'AXIS2_PLACEMENT_3D');
        if (e.type !== 'AXIS2_PLACEMENT_3D') throw new StepUnsupported(e.type, sentences(say('step-why.expected-axis2-placement-3d')));
        const o = this.point(e.args[1]);
        const z = e.args[2]?.k === 'ref' ? this.direction(e.args[2]) : [0, 0, 1] as Vec3;
        let x: Vec3 = e.args[3]?.k === 'ref' ? this.direction(e.args[3]) : Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        x = unit(vec.sub(x, mul(z, dot(x, z))));
        return { o, x, y: cross(z, x), z };
    }

    /**
     * A curve as its exact NURBS form over its whole natural domain, and
     * whether it is closed (a full circle or ellipse, a closed B-spline).
     * `LINE` returns null: an edge on it is straight.
     */
    curve(v: StepValue | undefined, depth = 0): { nurbs: ImportNurbsCurve | null; type: string } {
        const e = this.entity(v, 'curve');
        // A trimmed or surface curve names its basis; a file whose bases run in a cycle (or nest past any writer's) is refused.
        if (depth > MAX_CURVE_NESTING) throw new StepUnsupported(e.type, sentences(say('step-why.curves-nested', { depth: MAX_CURVE_NESTING })));
        const t = e.parts ? (e.parts.some((p) => SPLINE_CURVES.includes(p.type)) ? 'B_SPLINE_CURVE' : e.type) : e.type;
        switch (t) {
            case 'LINE': return { nurbs: null, type: t };
            case 'POLYLINE': return { nurbs: this.polyline(e), type: t };
            case 'CIRCLE': {
                const f = this.frame(e.args[1]);
                const r = this.num(e.args[2]) * this.scale;
                return { nurbs: conic(f, r, r), type: t };
            }
            case 'ELLIPSE': {
                const f = this.frame(e.args[1]);
                return { nurbs: conic(f, this.num(e.args[2]) * this.scale, this.num(e.args[3]) * this.scale), type: t };
            }
            case 'B_SPLINE_CURVE_WITH_KNOTS':
            case 'UNIFORM_CURVE':
            case 'QUASI_UNIFORM_CURVE':
            case 'BEZIER_CURVE':
            case 'B_SPLINE_CURVE':
                return { nurbs: this.bspline(e), type: 'B_SPLINE_CURVE' };
            case 'TRIMMED_CURVE':
                // The basis curve; the edge's own vertices bound it.
                return this.curve(e.args[1], depth + 1);
            case 'SURFACE_CURVE':
            case 'SEAM_CURVE':
            case 'INTERSECTION_CURVE':
                return this.curve(e.args[1], depth + 1);
            default:
                throw new StepUnsupported(e.type, sentences(say('step-why.curve-type-not-read')));
        }
    }

    private polyline(e: StepEntity): ImportNurbsCurve {
        const pts = (e.args[1] as { items: readonly StepValue[] }).items.map((p) => this.point(p));
        const knots = [0, ...pts.map((_, i) => i), pts.length - 1];
        return { degree: 1, knots, controls: pts, weights: pts.map(() => 1) };
    }

    /**
     * A pcurve's curve in its surface's parameters (`z` 0): a B-spline or a
     * `LINE` (as the segment between `t0` and `t1` of its own parameter, for
     * the caller to bound). `null` for another kind.
     */
    parameterCurve(v: StepValue | undefined): { nurbs: ImportNurbsCurve; type: string } | { line: { o: Vec3; d: Vec3 }; type: string } | null {
        const e = this.entity(v, 'curve');
        if (e.type === 'LINE') {
            const vect = this.entity(e.args[2], 'VECTOR');
            const d = this.entity(vect.args[1], 'DIRECTION');
            const c = this.nums(d.args[1]);
            const m = this.num(vect.args[2]);
            return { line: { o: this.parameterPoint(e.args[1]), d: [(c[0] ?? 0) * m, (c[1] ?? 0) * m, 0] }, type: 'LINE' };
        }
        const isSpline = e.parts ? e.parts.some((p) => SPLINE_CURVES.includes(p.type)) : SPLINE_CURVES.includes(e.type);
        if (!isSpline) return null;
        return { nurbs: this.bspline(e, (p) => this.parameterPoint(p)), type: 'B_SPLINE_CURVE' };
    }

    /**
     * A `B_SPLINE_SURFACE_WITH_KNOTS`, or a knotless `UNIFORM_SURFACE`,
     * `QUASI_UNIFORM_SURFACE` or `BEZIER_SURFACE` (its knots the standard's,
     * {@link knotlessKnots}), simple or the complex rational form, as its
     * NURBS: controls row by row in `u`, each row running `v`, scaled; or
     * `null` when the entity is not one.
     */
    splineSurface(e: StepEntity): ImportNurbsSurface | null {
        const simpleSpline = e.type === 'B_SPLINE_SURFACE_WITH_KNOTS' || KNOTLESS_SURFACES.includes(e.type);
        const base = partArgs(e, 'B_SPLINE_SURFACE') ?? (!e.parts && simpleSpline ? e.args : undefined);
        if (!base) return null;
        // Simple form: B_SPLINE_SURFACE_WITH_KNOTS(name, du, dv, points, form, u_closed, v_closed, self_int, u_mults, v_mults, u_knots, v_knots, spec).
        // Complex form: B_SPLINE_SURFACE(du, dv, points, form, u_closed, v_closed, self_int) + B_SPLINE_SURFACE_WITH_KNOTS(u_mults, v_mults, u_knots, v_knots, spec).
        const simple = !e.parts;
        const o = simple ? 1 : 0;
        const degreeU = this.num(base[o]), degreeV = this.num(base[o + 1]);
        const rowsOf = (v: StepValue | undefined) => (v?.k === 'list' ? v.items : []);
        const grid = rowsOf(base[o + 2]).map((row) => rowsOf(row).map((p) => this.point(p)));
        const countU = grid.length, countV = grid[0]?.length ?? 0;
        if (!countU || !countV || grid.some((r) => r.length !== countV)) throw new StepUnsupported('B_SPLINE_SURFACE', sentences(say('step-why.control-net-not-grid')));
        const expand = (mults: StepValue | undefined, values: StepValue | undefined, count: number, degree: number) =>
            expandKnots('B_SPLINE_SURFACE', this.nums(mults), this.nums(values), count, degree);
        let knotsU: number[], knotsV: number[];
        const knotless = knotKindOfEntity(e);
        const kk = simple ? (e.type === 'B_SPLINE_SURFACE_WITH_KNOTS' ? [base[8], base[9], base[10], base[11]] : null) : partArgs(e, 'B_SPLINE_SURFACE_WITH_KNOTS');
        if (kk) {
            knotsU = expand(kk[0], kk[2], countU, degreeU);
            knotsV = expand(kk[1], kk[3], countV, degreeV);
        } else if (knotless) {
            knotsU = knotlessKnots(knotless, degreeU, countU);
            knotsV = knotlessKnots(knotless, degreeV, countV);
        } else {
            throw new StepUnsupported('B_SPLINE_SURFACE', sentences(say('step-why.no-knots')));
        }
        const rational = partArgs(e, 'RATIONAL_B_SPLINE_SURFACE');
        const w = rational ? rowsOf(rational[0]).map((r) => this.nums(r)) : null;
        if (knotsU.length !== countU + degreeU + 1 || knotsV.length !== countV + degreeV + 1) {
            throw new StepUnsupported('B_SPLINE_SURFACE', sentences(say('step-why.knots-not-fit-net')));
        }
        const controls: Vec3[] = [], weights: number[] = [];
        for (let i = 0; i < countU; i++) for (let j = 0; j < countV; j++) { controls.push(grid[i][j]); weights.push(w ? w[i]?.[j] ?? NaN : 1); }
        if (!weights.every((x) => x > 0)) throw new StepUnsupported('RATIONAL_B_SPLINE_SURFACE', sentences(say('step-why.weight-not-positive')));
        return withoutEmptySides({ degreeU, degreeV, countU, countV, controls, weights, knotsU, knotsV });
    }

    /**
     * A B-spline curve, simple or the complex rational form, its knot
     * multiplicities expanded; a knotless one (`UNIFORM_CURVE`,
     * `QUASI_UNIFORM_CURVE`, `BEZIER_CURVE`) with the standard's knots
     * ({@link knotlessKnots}).
     */
    private bspline(e: StepEntity, pointOf: (v: StepValue) => Vec3 = (v) => this.point(v)): ImportNurbsCurve {
        const base = partArgs(e, 'B_SPLINE_CURVE') ?? (!e.parts && SPLINE_CURVES.includes(e.type) ? e.args : undefined);
        if (!base) throw new StepUnsupported(e.type, sentences(say('step-why.no-b-spline-curve-part')));
        // Simple form: B_SPLINE_CURVE_WITH_KNOTS(name, degree, points, form, closed, self_int, mults, knots, spec).
        // Complex form: B_SPLINE_CURVE(degree, points, form, closed, self_int) + B_SPLINE_CURVE_WITH_KNOTS(mults, knots, spec).
        const simple = !e.parts;
        const degree = this.num(simple ? base[1] : base[0]);
        const pts = ((simple ? base[2] : base[1]) as { items: readonly StepValue[] }).items.map(pointOf);
        const k = simple
            ? (e.type === 'B_SPLINE_CURVE_WITH_KNOTS' ? [base[6], base[7]] : null)
            : (() => { const kk = partArgs(e, 'B_SPLINE_CURVE_WITH_KNOTS'); return kk ? [kk[0], kk[1]] : null; })();
        const knotless = knotKindOfEntity(e);
        let knots: number[];
        if (k) {
            knots = expandKnots('B_SPLINE_CURVE', this.nums(k[0]), this.nums(k[1]), pts.length, degree);
        } else if (knotless) {
            knots = knotlessKnots(knotless, degree, pts.length);
        } else {
            throw new StepUnsupported(e.type, sentences(say('step-why.no-knots')));
        }
        const rational = partArgs(e, 'RATIONAL_B_SPLINE_CURVE');
        const weights = rational ? this.nums(rational[0]) : pts.map(() => 1);
        if (knots.length !== pts.length + degree + 1) throw new StepUnsupported('B_SPLINE_CURVE', sentences(say('step-why.knots-for-points', { knots: knots.length, points: pts.length, degree })));
        return withoutEmptyEnds({ degree, knots, controls: pts, weights });
    }
}

/**
 * The exact rational quadratic NURBS of a full ellipse (a circle when
 * `a = b`) in the frame's x–y plane, from the x axis counter-clockwise
 * about z, in four quarter arcs; its parameter runs 0 to 4, one per quarter.
 * @internal
 */
export function conic(f: Frame, a: number, b: number): ImportNurbsCurve {
    const w = Math.SQRT1_2;
    const at = (cx: number, cy: number): Vec3 => add(add(f.o, mul(f.x, cx * a)), mul(f.y, cy * b));
    const controls = [at(1, 0), at(1, 1), at(0, 1), at(-1, 1), at(-1, 0), at(-1, -1), at(0, -1), at(1, -1), at(1, 0)];
    return { degree: 2, knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4], controls, weights: [1, w, 1, w, 1, w, 1, w, 1] };
}

/**
 * The parameter of `p` on a conic made by {@link conic}: its angle from x,
 * mapped to the quarter parameterization of the rational quadratic.
 * @internal
 */
export function conicParam(f: Frame, a: number, b: number, p: Vec3): number {
    const d = vec.sub(p, f.o);
    let theta = libm.atan2(dot(d, f.y) / b, dot(d, f.x) / a);
    if (theta < 0) theta += 2 * Math.PI;
    const q = Math.min(3, Math.floor(theta / (Math.PI / 2)));
    const phi = theta - q * (Math.PI / 2);
    // The quarter arc's angle at s, from (1, 0) to (0, 1) with middle weight √½, rises with s: bisect.
    const w = Math.SQRT1_2;
    const angle = (t: number) => {
        const b0 = (1 - t) * (1 - t), b1 = 2 * t * (1 - t) * w, b2 = t * t;
        return libm.atan2((b1 + b2) / (b0 + b1 + b2), (b0 + b1) / (b0 + b1 + b2));
    };
    let lo = 0, hi = 1;
    for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (angle(m) < phi) lo = m; else hi = m; }
    const s = (lo + hi) / 2;
    return q + s;
}

/**
 * The diagonal of the box of `points`; 0 for none.
 * @internal
 */
export function pointsDiagonal(points: readonly Vec3[]): number {
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const p of points) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
    return points.length ? hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
}
