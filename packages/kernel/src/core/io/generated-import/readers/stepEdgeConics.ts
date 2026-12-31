/**
 * A STEP edge on a conic, as its exact rational quadratic run from its
 * start vertex to its end (`stepBrep.ts`): a circle or an ellipse (kept
 * as an arc too), a parabola, a branch of a hyperbola, and an
 * `OFFSET_CURVE_3D` of a line or of a circle in its own plane (a line,
 * and a circle of the offset radius). Each vertex's distance from the
 * curve is passed to `off`, for the reader to measure against its
 * tolerance cap.
 *
 * ISO 10303-42: a parabola is `C + a(u² x + 2u y)` (`a` its focal
 * distance), a hyperbola `C + a cosh(u) x + b sinh(u) y` (one branch),
 * an offset curve `C(u) + d (T × V)/|T × V|` (`T` the basis curve's
 * tangent, `V` its `ref_direction`), as OCCT reads it.
 */
import type { ImportNurbsCurve } from '../importNurbs';
import type { ImportShellArc, Vec3 } from '../ImportIR';
import type { StepEntity } from '../../StepFile';
import { StepUnsupported, vec, type Frame, type StepGeometry } from './stepGeometry';
import { conicThroughVertices } from './stepConicFit';
import { conicArc } from './stepSurface';
import { ANGULAR_RESOLUTION, UNIT_ZERO } from '../../../math/tolerances/basis';
import { hypot2, hypot3 } from '../../../math/hypot';
import { say, sentences } from '../../../messages/say';
import * as libm from '../../../math/fdlibm';
import { pushAll } from '../../../lists';

const TWO_PI = 2 * Math.PI;
/** Most of a hyperbola's parameter one rational quadratic piece spans (its middle weight `cosh` of half of it). */
const HYPERBOLA_PIECE = 1;
/** The most pieces one run is cut into: any finite run (|u| < 711) needs fewer. */
const HYPERBOLA_MAX_PIECES = 2048;

/**
 * How many times its vertices' own distance from the file's conic a refitted run may stray from it. An arc up to three
 * quarters of a turn strays by little more than its ends do; one whose ends nearly meet, by its radius over their gap.
 */
const REFIT_STRAY = 4;

const dist = (a: Vec3, b: Vec3) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const at = (f: Frame, x: number, y: number): Vec3 => vec.add(vec.add(f.o, vec.mul(f.x, x)), vec.mul(f.y, y));

/**
 * The same curve run the other way over the same domain.
 * @internal
 */
export function reverseCurve(c: ImportNurbsCurve): ImportNurbsCurve {
    const sum = c.knots[0] + c.knots[c.knots.length - 1];
    return { degree: c.degree, knots: c.knots.map((k) => sum - k).reverse(), controls: [...c.controls].reverse(), weights: [...c.weights].reverse() };
}

/**
 * An edge's run on a conic: its NURBS from start to end, and the arc a circle or ellipse is also kept as.
 * @internal
 */
export interface ConicRun { nurbs: ImportNurbsCurve; arc?: ImportShellArc }

/**
 * The conic types {@link conicEdge} reads.
 * @internal
 */
export const CONIC_EDGE_TYPES = ['CIRCLE', 'ELLIPSE', 'PARABOLA', 'HYPERBOLA', 'OFFSET_CURVE_3D'];

/**
 * The edge from `pa` to `pb` (one vertex when `whole`) on `basis`, run
 * as the edge runs (`sameSense`: as the curve does). `null` for an
 * `OFFSET_CURVE_3D` of a line: a straight edge. `tol` is the reader's.
 * @internal
 */
export function conicEdge(g: StepGeometry, basis: StepEntity, pa: Vec3, pb: Vec3, whole: boolean, sameSense: boolean, tol: number, off: (d: number) => void): ConicRun | null {
    const t = basis.type;
    if (t === 'CIRCLE' || t === 'ELLIPSE') {
        const ra = g.num(basis.args[2]) * g.scale, rb = g.num(basis.args[t === 'CIRCLE' ? 2 : 3]) * g.scale;
        return ellipseRun(t, g.frame(basis.args[1]), ra, rb, pa, pb, whole, sameSense, tol, off);
    }
    if (t === 'OFFSET_CURVE_3D') return offsetRun(g, basis, pa, pb, whole, sameSense, tol, off);
    if (whole) throw new StepUnsupported(t, sentences(say('step-why.edge-closes-open-curve')));
    if (t === 'PARABOLA') return parabolaRun(g.frame(basis.args[1]), g.num(basis.args[2]) * g.scale, pa, pb, sameSense, off);
    return hyperbolaRun(g.frame(basis.args[1]), g.num(basis.args[2]) * g.scale, g.num(basis.args[3]) * g.scale, pa, pb, sameSense, off);
}

function ellipseRun(type: 'CIRCLE' | 'ELLIPSE', frame: Frame, ra0: number, rb0: number, pa: Vec3, pb: Vec3, whole: boolean, sameSense: boolean, tol: number, off: (d: number) => void): ConicRun {
    // The conic through the edge's vertices where they lie a hair off it (each one's distance measured).
    let gap = 0;
    const fit = conicThroughVertices(type, frame, ra0, rb0, pa, pb, whole, (d) => { gap = Math.max(gap, d); off(d); });
    const run = runOn(type, fit.f, fit.ra, fit.rb, pa, pb, whole, sameSense, tol);
    const ends = (n: ImportNurbsCurve) => Math.max(dist(n.controls[0], pa), dist(n.controls[n.controls.length - 1], pb));
    if (whole || strayFrom(run.nurbs, frame, ra0, rb0) <= REFIT_STRAY * gap + UNIT_ZERO * Math.max(ra0, rb0)) {
        off(ends(run.nurbs));
        return run;
    }
    // Its ends near each other, a hair at the vertices turns the whole circle (ABC 00067615: 1e-6 m over a gap of
    // 8e-5 m lifts the far side 1e-4 m off the plane the circle lies in): the file's own conic, its ends drawn to
    // the vertices, and so no arc.
    const { nurbs } = runOn(type, frame, ra0, rb0, pa, pb, whole, sameSense, tol);
    off(ends(nurbs));
    return { nurbs: { ...nurbs, controls: [pa, ...nurbs.controls.slice(1, -1), pb] } };
}

/** The run from `pa` to `pb` on the conic itself. */
function runOn(type: 'CIRCLE' | 'ELLIPSE', f: Frame, ra: number, rb: number, pa: Vec3, pb: Vec3, whole: boolean, sameSense: boolean, tol: number): { nurbs: ImportNurbsCurve; arc: ImportShellArc } {
    const angleOf = (p: Vec3) => { const d = vec.sub(p, f.o); return libm.atan2(vec.dot(d, f.y) / rb, vec.dot(d, f.x) / ra); };
    const ta = angleOf(pa), tb = angleOf(pb);
    // Counter-clockwise about the conic's z from the curve's first end to its last.
    const [from, to] = sameSense ? [ta, tb] : [tb, ta];
    let span = ((to - from) % TWO_PI + TWO_PI) % TWO_PI;
    // Two vertices nearer than the file's uncertainty are still two: the run between them is the hair the file draws
    // (ABC 00069183: 1.9e-8 m of a circle of radius 7.6 mm), unless rounding alone parts them: by angle and by length,
    // as a hair of a large circle turns less than any angle worth telling (ABC 0007 00072932: 2.8e-6 m at radius 3.1 m).
    if (whole || (span <= ANGULAR_RESOLUTION && span * Math.max(ra, rb) <= tol)) span = TWO_PI;
    if (!whole && span >= TWO_PI) throw new StepUnsupported(type, sentences(say('step-why.edge-whose-ends-meet-but')));
    let nurbs = conicArc(f, ra, rb, from, span);
    if (!sameSense) nurbs = reverseCurve(nurbs);
    const arc: ImportShellArc = { center: f.o, normal: f.z, refAxis: f.x, radius: ra, startAngle: sameSense ? from : from + span, sweepAngle: sameSense ? span : -span, ...(type === 'ELLIPSE' ? { minor: rb } : {}) };
    return { nurbs, arc };
}

/** How far a run on a refitted conic strays from the file's own, at its pieces' ends (to first order for an ellipse). */
function strayFrom(n: ImportNurbsCurve, f: Frame, ra: number, rb: number): number {
    let worst = 0;
    for (let i = 0; i < n.controls.length; i += 2) {
        const d = vec.sub(n.controls[i], f.o), x = vec.dot(d, f.x), y = vec.dot(d, f.y);
        const level = hypot2(x / ra, y / rb);
        const flat = level > 0 ? Math.abs(level - 1) * hypot2(x, y) / level : Math.min(ra, rb);
        worst = Math.max(worst, hypot2(flat, vec.dot(d, f.z)));
    }
    return worst;
}

/** `ua` and `ub` in the edge's order, checked against the curve's own direction. */
function ordered(type: string, ua: number, ub: number, sameSense: boolean): void {
    if (sameSense ? !(ub > ua) : !(ua > ub)) throw new StepUnsupported(type, sentences(say('step-why.edge-running-against-open-curve')));
}

/**
 * A parabola's run from `pa` to `pb`: one quadratic Bézier.
 * @internal
 */
export function parabolaRun(f: Frame, a: number, pa: Vec3, pb: Vec3, sameSense: boolean, off: (d: number) => void): ConicRun {
    if (!(a > 0)) throw new StepUnsupported('PARABOLA', sentences(say('step-why.focal-distance-not-positive')));
    const P = (u: number) => at(f, a * u * u, 2 * a * u);
    const param = (p: Vec3) => vec.dot(vec.sub(p, f.o), f.y) / (2 * a);
    const ua = param(pa), ub = param(pb);
    ordered('PARABOLA', ua, ub, sameSense);
    off(Math.max(dist(P(ua), pa), dist(P(ub), pb)));
    // The middle control: where the tangents at the two ends meet.
    const h = (ub - ua) / 2;
    const mid = vec.add(P(ua), vec.add(vec.mul(f.x, 2 * a * ua * h), vec.mul(f.y, 2 * a * h)));
    return { nurbs: { degree: 2, knots: [0, 0, 0, 1, 1, 1], controls: [pa, mid, pb], weights: [1, 1, 1] } };
}

/**
 * A hyperbola's run from `pa` to `pb`: rational quadratic pieces, each
 * at most {@link HYPERBOLA_PIECE} of its parameter, meeting at their ends.
 * @internal
 */
export function hyperbolaRun(f: Frame, a: number, b: number, pa: Vec3, pb: Vec3, sameSense: boolean, off: (d: number) => void): ConicRun {
    if (!(a > 0 && b > 0)) throw new StepUnsupported('HYPERBOLA', sentences(say('step-why.semi-axis-not-positive')));
    const P = (u: number) => at(f, a * libm.cosh(u), b * libm.sinh(u));
    const param = (p: Vec3) => libm.asinh(vec.dot(vec.sub(p, f.o), f.y) / b);
    // The branch the vertices are on: toward +x.
    for (const p of [pa, pb]) if (!(vec.dot(vec.sub(p, f.o), f.x) > 0)) throw new StepUnsupported('HYPERBOLA', sentences(say('step-why.vertex-off-branch-curve')));
    const ua = param(pa), ub = param(pb);
    // A vertex far out on a thin hyperbola puts its parameter past a float.
    if (!(Number.isFinite(ua) && Number.isFinite(ub))) throw new StepUnsupported('HYPERBOLA', sentences(say('step-why.vertex-beyond-range-parameter-holds')));
    ordered('HYPERBOLA', ua, ub, sameSense);
    off(Math.max(dist(P(ua), pa), dist(P(ub), pb)));
    const n = Math.max(1, Math.ceil(Math.abs(ub - ua) / HYPERBOLA_PIECE));
    if (n > HYPERBOLA_MAX_PIECES) throw new StepUnsupported('HYPERBOLA', sentences(say('step-why.run-longer-than-hyperbola-drawn')));
    const controls: Vec3[] = [pa], weights = [1], knots = [0, 0, 0];
    for (let i = 0; i < n; i++) {
        const s = ua + ((ub - ua) * i) / n, t = ua + ((ub - ua) * (i + 1)) / n, m = (s + t) / 2, h = (t - s) / 2;
        // Where the tangents at the piece's ends meet, as a circle's arc has its middle control at R(m)/cos h.
        controls.push(at(f, (a * libm.cosh(m)) / libm.cosh(h), (b * libm.sinh(m)) / libm.cosh(h)), i === n - 1 ? pb : P(t));
        weights.push(libm.cosh(h), 1);
        pushAll(knots, (i === n - 1 ? [i + 1, i + 1, i + 1] : [i + 1, i + 1]));
    }
    return { nurbs: { degree: 2, knots, controls, weights } };
}

/** An `OFFSET_CURVE_3D` of a line (`null`: straight, its vertices checked on it) or of a circle in its plane. */
function offsetRun(g: StepGeometry, e: StepEntity, pa: Vec3, pb: Vec3, whole: boolean, sameSense: boolean, tol: number, off: (d: number) => void): ConicRun | null {
    let basis = g.entity(e.args[1], 'curve');
    for (let i = 0; i < 4 && ['TRIMMED_CURVE', 'SURFACE_CURVE', 'SEAM_CURVE'].includes(basis.type); i++) basis = g.entity(basis.args[1], 'curve');
    const d = g.num(e.args[2]) * g.scale;
    const V = g.direction(e.args[4]);
    if (basis.type === 'LINE') {
        const o = g.point(basis.args[1]);
        const T = g.direction(g.entity(basis.args[2], 'VECTOR').args[1]);
        const side = vec.cross(T, V), sl = hypot3(side[0], side[1], side[2]);
        if (whole) throw new StepUnsupported('OFFSET_CURVE_3D', sentences(say('step-why.straight-edge-closes-itself')));
        if (!(sl > ANGULAR_RESOLUTION)) throw new StepUnsupported('OFFSET_CURVE_3D', sentences(say('step-why.line-offset-along-itself')));
        const O = vec.add(o, vec.mul(side, d / sl));
        for (const p of [pa, pb]) { const q = vec.sub(p, O); off(Math.hypot(...vec.sub(q, vec.mul(T, vec.dot(q, T))))); }
        return null;
    }
    if (basis.type === 'CIRCLE') {
        const f = g.frame(basis.args[1]);
        const r = g.num(basis.args[2]) * g.scale;
        const c = vec.dot(V, f.z);
        // T × z points out from the circle's center: a ref_direction along +z grows the radius, along −z shrinks it.
        if (!(Math.abs(Math.abs(c) - 1) <= ANGULAR_RESOLUTION)) throw new StepUnsupported('OFFSET_CURVE_3D', sentences(say('step-why.circle-offset-out-plane')));
        const rr = r + Math.sign(c) * d;
        if (!(rr > 0)) throw new StepUnsupported('OFFSET_CURVE_3D', sentences(say('step-why.circle-offset-through-center')));
        return ellipseRun('CIRCLE', f, rr, rr, pa, pb, whole, sameSense, tol, off);
    }
    throw new StepUnsupported('OFFSET_CURVE_3D', sentences(say('step-why.offset-of', { entity: basis.type })));
}
