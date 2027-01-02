/**
 * The evaluation half of `RailPairSurface`: the rail-pair value types, a
 * point, the partials and the normal at `(u, v)`, and the closest-point
 * projection. Split out so the eager kernel can project onto a curved
 * face (`CurvedFanSort`, in `HalfEdgeMesh`) without bringing the solvers,
 * fitting, sections and offsets onto a host's first
 * paint. `RailPairSurface` re-exports all of
 * it, so callers import from there as before.
 *
 * Pure math: no mesh, no topology.
 * @internal
 */
import { Vector3, type Matrix4, isVector3 } from './linear';
import type {
    ArcCurve,
    BezierCurve,
    BezierGeneralEdgeCurve,
    DevelopedArc,
    EllipseCurve,
    PatchIntersectionCurve,
    RationalBezierCubic,
    RationalBezierGeneralEdgeCurve,
    UVArc,
    UVLine,
} from '../half-edge/EdgeCurve';
import { ellipseDerivative } from './EllipseMath';
import { TOLERANCES } from './KernelTolerances';
import { patchIntersectionRail, railPoint, railPairScale, trimRimEvaluator, trimRimImageOrNull } from './RailPairScale';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { FLOAT64_EPSILON } from './tolerances/basis';
import { RAIL_PAIR_OTHER_SHEET_STEP } from './tolerances/math';
import { circularRailPair, projectToCircularRailPair } from './RailPairCircular';
import type { WritableRecord } from './Writable';
import * as libm from './fdlibm';

/** A straight rail, `a` at `u = 0` and `b` at `u = 1`.
 * @internal */
export interface RailSegment {
    /** Marks a straight rail. */
    readonly type: 'segment';
    /** The rail's point at `u = 0`. */
    readonly a: Vector3;
    /** The rail's point at `u = 1`. */
    readonly b: Vector3;
}

/**
 * ADR-108 K4 — a rail that is a curve ON another rail-pair surface: the
 * by-value form of a `surface-trim` rim (an Offset bump's side wall has
 * two: the developed circle on its wall and its lifted copy). `host` is
 * the wall's surface by value, in the trim's own `(u, v)`; the point at
 * the rail's parameter `t` is `S(uv(t)) + offset·N(uv(t))`, `N` the host's
 * unit front normal, `uv(t)` read off `uvCurve` exactly as the mesh trim
 * reads it (a developed arc through the host's development). The
 * evaluator is lazy (`half-edge/TrimRimRail.ts`, the developed-arc chunk);
 * until it loads, evaluating one throws `SurfaceTrimUnresolved`
 * (`evaluator-not-loaded`), never a chord.
 * @internal
 */
export interface RailTrimRim {
    /** Marks a rail drawn on another surface. */
    readonly type: 'trim-rim';
    /** The surface the rail is drawn on, by value. */
    readonly host: RailPairValue;
    /** The rail in the host's `(u, v)` parameters. */
    readonly uvCurve: UVLine | UVArc | DevelopedArc;
    /** How far the rail stands off the host along its unit front normal. */
    readonly offset: number;
}

/**
 * One rail of a {@link RailPairValue}; the curve's own parameter is `u`.
 * An ellipse (ADR-107 slice 2) is a rail as an arc is: its own `θ`
 * parameter, `u = (θ − startAngle) / sweepAngle`. The Bézier kinds
 * (cubic, rational cubic, general degree, rational general degree) are
 * read at their own `t` (ADR-108 K4).
 * @internal
 */
export type RailCurveValue =
    | ArcCurve
    | EllipseCurve
    | BezierCurve
    | RationalBezierCubic
    | BezierGeneralEdgeCurve
    | RationalBezierGeneralEdgeCurve
    | RailTrimRim
    | PatchIntersectionCurve
    | RailSegment;

/**
 * Two paired rails: `railB(u)` is the far end of the ruling through
 * `railA(u)`.
 * @internal
 */
export interface RailPairValue {
    /** The first rail: the near end of each ruling. */
    readonly railA: RailCurveValue;
    /** The second rail: the far end of each ruling. */
    readonly railB: RailCurveValue;
}

// `railPoint` and `railPairScale` live in `RailPairScale.ts` (an eager leaf,
// see its header) and are re-exported here for this module's callers.
export { railPoint, railPairScale };

/** `dC/du` (not normalized).
 * @internal */
export function railDerivative(c: RailCurveValue, u: number): Vector3 {
    if (c.type === 'arc') {
        const angle = c.startAngle + u * c.sweepAngle;
        const binormal = new Vector3().crossVectors(c.normal, c.refAxis);
        return new Vector3()
            .addScaledVector(c.refAxis, -libm.sin(angle))
            .addScaledVector(binormal, libm.cos(angle))
            .multiplyScalar(c.radius * c.sweepAngle);
    }
    if (c.type === 'ellipse') return ellipseDerivative(c, u);
    if (c.type === 'bezier-cubic') {
        const [p0, p1, p2, p3] = c.controls;
        const w = 1 - u;
        return new Vector3()
            .addScaledVector(new Vector3().subVectors(p1, p0), 3 * w * w)
            .addScaledVector(new Vector3().subVectors(p2, p1), 6 * w * u)
            .addScaledVector(new Vector3().subVectors(p3, p2), 3 * u * u);
    }
    if (c.type === 'rational-bezier-cubic' || c.type === 'rational-bezier-general' || c.type === 'bezier-general') {
        // Exact through the lazy evaluator; before it loads, a central
        // difference of the (eager) point.
        const lazy = developedArcImplOrNull()?.trimRim;
        if (lazy) return lazy.bezierDerivative(c.controls, 'weights' in c ? c.weights : null, u);
        const h = TOLERANCES.railDerivativeStep;
        return railPoint(c, u + h).sub(railPoint(c, u - h)).divideScalar(2 * h);
    }
    if (c.type === 'trim-rim') return trimRimEvaluator().derivative(c, u);
    if (c.type === 'patch-intersection') return patchIntersectionRail().tangentAt(c, Math.min(1, Math.max(0, u)));
    return new Vector3().subVectors(c.b, c.a);
}

/** `S(u, v)`.
 * @internal */
export function railPairPoint(s: RailPairValue, u: number, v: number): Vector3 {
    const a = railPoint(s.railA, u);
    const b = railPoint(s.railB, u);
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

/** `∂S/∂u` and `∂S/∂v`.
 * @internal */
export function railPairPartials(s: RailPairValue, u: number, v: number): { su: Vector3; sv: Vector3 } {
    const su = railDerivative(s.railA, u).multiplyScalar(1 - v).addScaledVector(railDerivative(s.railB, u), v);
    const sv = railPoint(s.railB, u).sub(railPoint(s.railA, u));
    return { su, sv };
}

/**
 * Unit front normal `S_u × S_v`. Returns the zero vector where the
 * surface is singular (a cone's apex).
 * @internal
 */
export function railPairNormal(s: RailPairValue, u: number, v: number): Vector3 {
    const { su, sv } = railPairPartials(s, u, v);
    const n = su.cross(sv);
    const len = n.length();
    return len > 0 ? n.divideScalar(len) : n.set(0, 0, 0);
}

/**
 * Both rails close on themselves, so `u = 0` and `u = 1` are the same
 * ruling (a full band).
 * @internal
 */
export function railPairIsClosed(s: RailPairValue, tol: number): boolean {
    return railPoint(s.railA, 0).distanceTo(railPoint(s.railA, 1)) <= tol
        && railPoint(s.railB, 0).distanceTo(railPoint(s.railB, 1)) <= tol;
}

/**
 * ADR-028 R4 slice 2 — a rail that is one point (a `segment` whose ends
 * are equal): the apex a cone's rulings meet at. The side of the domain on
 * that rail is collapsed, so a face on the pair reaches it at one corner.
 * Exact equality, not a tolerance: the builder writes one point twice,
 * and a carry moves both ends by the same map.
 * @internal
 */
export function railIsPoint(c: RailCurveValue): c is RailSegment {
    return c.type === 'segment' && c.a.equals(c.b);
}

/** A deep copy: a transform moves a by-value surface in place, so two
 * holders must not share rail objects.
 * @internal */
export function cloneRailPair(s: RailPairValue): RailPairValue {
    return { railA: cloneRailValue(s.railA), railB: cloneRailValue(s.railB) };
}

/** A deep copy of one rail (every kind): its points, angles, weights and
 * nested host, none shared.
 * @internal */
export function cloneRailValue<T extends RailCurveValue>(c: T): T {
    return deepCopy(c);
}

/** Plain data and `Vector3`s, copied all the way down. */
function deepCopy<T>(x: T): T {
    if (isVector3(x)) return x.clone() as T;
    if (Array.isArray(x)) return x.map(deepCopy) as T;
    if (x && typeof x === 'object') {
        const out: Record<string, unknown> = {};
        // A grid surface's patch cache (a `patch-intersection` rail's) is rebuilt on first use.
        for (const [k, v] of Object.entries(x)) if (k !== 'cachedPatches') out[k] = deepCopy(v);
        return out as T;
    }
    return x;
}

/** A trim rim's `(u, v)` curve, its own copy.
 * @internal */
export function cloneTrimRimUV(uv: RailTrimRim['uvCurve']): WritableRecord<RailTrimRim['uvCurve']> {
    return deepCopy(uv) as WritableRecord<RailTrimRim['uvCurve']>;
}

/** An ellipse rail's own copy (ADR-107).
 * @internal */
export function cloneEllipseRail(c: EllipseCurve): EllipseCurve {
    return deepCopy(c);
}

/**
 * ADR-108 K4 — move a trim rim in place under `matrix`: its host's rails
 * (copies, moved by `moveRail`), its radius and offset
 * (`RailValueTransform.trimRimImage`, lazy). Left as it was when the map
 * is not a similarity or the evaluator has not loaded (no trim rim exists
 * before it has).
 * @internal
 */
export function moveTrimRimInPlace(r: RailTrimRim, matrix: Matrix4, moveRail: (r: RailCurveValue) => void): void {
    const image = trimRimImageOrNull(r, matrix, (q) => {
        const copy = cloneRailValue(q);
        moveRail(copy);
        return copy;
    });
    if (image) Object.assign(r, image);
}

/** The same surface with its front normal reversed (`v → 1 − v`).
 * @internal */
export function flipRailPair(s: RailPairValue): RailPairValue {
    return { railA: s.railB, railB: s.railA };
}

/** Result of {@link projectToRailPair}.
 * @internal */
export interface RailPairProjection {
    u: number;
    v: number;
    /** Distance from the query point to `S(u, v)`. */
    dist: number;
}

/** Coarse `u` samples for the projection's basin search. */
const COARSE_SAMPLES = 96;
const NEWTON_ITERATIONS = 24;
/** How many basins of the coarse sweep besides the deepest {@link distanceToRailPair} refines. */
const OTHER_BASINS = 2;

/**
 * Closest point of the surface patch (`u, v` both clamped to `[0, 1]`) to
 * `p`. On a circular cylinder or cone it is read in closed form
 * (`RailPairCircular`); otherwise a coarse sweep over the rulings picks the basin; Gauss–Newton on
 * `|S(u, v) − p|²` refines it to rounding. `near`, when given, breaks a
 * tie between two equally close basins in favor of the one closer in
 * `(u, v)` — on a closed band the seam ruling is both `u = 0` and
 * `u = 1`, and a caller walking a loop wants the one that continues it.
 * @internal
 */
export function projectToRailPair(
    s: RailPairValue,
    p: Vector3,
    near?: { u: number; v: number },
): RailPairProjection {
    // To the resolution: the projection answers to the incidence tolerance (`railSurfaceIncidenceRel`), which is no finer.
    const circular = circularRailPair(s, 'resolution');
    if (circular) return projectToCircularRailPair(circular, p, () => TOLERANCES.railSurfaceIncidenceRel * railPairScale(s), near);
    return nearOnCollapsedRuling(s, p, projectToRailPairBySearch(s, p, near), near);
}

/**
 * How far `p` lies from the surface patch: the least distance of the
 * foot {@link projectToRailPair} finds and of the next deepest basins of
 * its sweep, each refined. The sweep reads each sampled ruling's nearest
 * point, so where the rulings cross, a ruling of the other sheet can pass
 * nearer a point than the sample beside the point's own ruling does: a
 * chord's midpoint on rail A of such a face read 0.022 off its surface,
 * the true distance 2.8e-4 (fuzz hunt bucket 34aea218c1). The foot itself
 * is left as the sweep finds it, for the callers that read the surface
 * there (a Skin folding over its rail reads its normal at that foot,
 * `RadialAngles`).
 *
 * `within`: a caller that asks only whether `p` lies within this distance
 * gets the foot's distance when it already does, without refining the
 * other basins (which could only find it nearer still): a validation of a
 * curved face reads every corner and chord this way
 * (https://github.com/commonplace-technologies/kernel/issues/1428).
 * @internal
 */
export function distanceToRailPair(s: RailPairValue, p: Vector3, within = -Infinity): number {
    const foot = projectToRailPair(s, p).dist;
    if (foot <= within || circularRailPair(s, 'resolution')) return foot;
    return Math.min(foot, projectToRailPairBySearch(s, p, undefined, OTHER_BASINS).dist);
}

/**
 * The ruling at `u` has no length (within the tie band of the projection):
 * the rails cross there, and a point on it has no `v` of its own.
 * @internal
 */
export function rulingCollapsedAt(s: RailPairValue, u: number): boolean {
    return railPoint(s.railA, u).distanceTo(railPoint(s.railB, u)) <= TOLERANCES.railSurfaceIncidenceRel * railPairScale(s);
}

/** Is the ruling at every sample of the coarse sweep collapsed ({@link rulingCollapsedAt})? */
function everyRulingCollapsed(s: RailPairValue): boolean {
    for (let i = 0; i <= COARSE_SAMPLES; i++) if (!rulingCollapsedAt(s, i / COARSE_SAMPLES)) return false;
    return true;
}

/**
 * Where the two rails cross (a sweep turning back on itself pinches a face
 * to a point between its miters), the ruling there has no length: every
 * `v` on it is the same point, and the search returns any of them. A
 * caller walking a loop wants the `v` it arrived at, so on such a ruling
 * the foot keeps `near.v`. Without it a loop through the pinch along one
 * rail read the pinch on the other rail, and crossed itself in `(u, v)`.
 * A strip whose every ruling is that short has no pinch: its rails do not
 * cross, they run side by side, and a point's `v` is read as found (fuzz
 * hunt bucket 2e5ee859b9: a wall 3e-10 tall on a 3-long base, each corner
 * read at the `v` the walk arrived with, so its loop had no area).
 */
function nearOnCollapsedRuling(s: RailPairValue, p: Vector3, r: RailPairProjection, near?: { u: number; v: number }): RailPairProjection {
    if (!near || r.v === near.v || !rulingCollapsedAt(s, r.u) || everyRulingCollapsed(s)) return r;
    const v = Math.min(1, Math.max(0, near.v));
    return { u: r.u, v, dist: railPairPoint(s, r.u, v).distanceTo(p) };
}

/**
 * {@link projectToRailPair} by the general search, whatever the rails:
 * the reference the closed forms are tested against.
 * @internal
 */
export function projectToRailPairBySearch(
    s: RailPairValue,
    p: Vector3,
    near?: { u: number; v: number },
    otherBasins = 0,
): RailPairProjection {
    const scale = railPairScale(s);
    const tieBand = TOLERANCES.railSurfaceIncidenceRel * scale;
    // Coarse sweep: the closest point of each sampled ruling.
    const coarse: Array<{ u: number; v: number; d: number }> = [];
    for (let i = 0; i <= COARSE_SAMPLES; i++) {
        const u = i / COARSE_SAMPLES;
        const a = railPoint(s.railA, u);
        const dir = railPoint(s.railB, u).sub(a);
        const len2 = dir.lengthSq();
        const v = len2 > 0 ? Math.min(1, Math.max(0, new Vector3().subVectors(p, a).dot(dir) / len2)) : 0;
        coarse.push({ u, v, d: a.addScaledVector(dir, v).distanceTo(p) });
    }
    let best = 0;
    for (let i = 1; i < coarse.length; i++) if (coarse[i].d < coarse[best].d) best = i;
    // Refine the best basin — and, when it sits at an end of the `u`
    // range, the other end too: on a closed band they are one ruling, and
    // the true minimum may lie just across it, out of a clamped Newton's
    // reach.
    const starts = [coarse[best]];
    if (best <= 1) starts.push(coarse[COARSE_SAMPLES]);
    if (best >= COARSE_SAMPLES - 1) starts.push(coarse[0]);
    // And, asked for, the next deepest basins of the sweep
    // ({@link distanceToRailPair}).
    if (otherBasins > 0) {
        const basins: number[] = [];
        for (let i = 0; i <= COARSE_SAMPLES; i++) {
            if (i === best || (i > 0 && coarse[i].d > coarse[i - 1].d) || (i < COARSE_SAMPLES && coarse[i].d > coarse[i + 1].d)) continue;
            basins.push(i);
        }
        basins.sort((a, b) => coarse[a].d - coarse[b].d);
        for (const i of basins.slice(0, otherBasins)) starts.push(coarse[i]);
    }
    let out: RailPairProjection | null = null;
    let outTie = Infinity;
    for (const st of starts) {
        const r = refineProjection(s, p, st.u, st.v);
        const tie = near ? Math.abs(r.u - near.u) + Math.abs(r.v - near.v) : 0;
        if (!out || r.dist < out.dist - tieBand || (r.dist <= out.dist + tieBand && tie < outTie)) {
            out = r;
            outTie = tie;
        }
    }
    // A walk's foot is refined from where the walk is, too: on a face
    // whose rulings cross, one point of space is on the surface twice,
    // and the coarse sweep may find the other sheet. That other foot
    // gives way to the one the walk reached when both are on the surface
    // as nearly (fuzz hunt bucket 381836fe61). A foot of the same sheet
    // is left as the sweep refined it. (A foot within half that step of
    // where the walk is stands: a foot nearer the walk than it lies within
    // the whole step of it, by the triangle inequality, so none is taken,
    // and no refinement is spent on every point of a walk:
    // https://github.com/commonplace-technologies/kernel/issues/1428.)
    if (near && out && 2 * outTie > RAIL_PAIR_OTHER_SHEET_STEP) {
        const r = refineProjection(s, p, Math.min(1, Math.max(0, near.u)), Math.min(1, Math.max(0, near.v)));
        const tie = Math.abs(r.u - near.u) + Math.abs(r.v - near.v);
        if (r.dist <= out.dist + tieBand && tie < outTie && Math.abs(r.u - out.u) + Math.abs(r.v - out.v) > RAIL_PAIR_OTHER_SHEET_STEP) out = r;
    }
    // A foot on a rail (`v = 0` or `v = 1`) can lie outside the basin of
    // the ruling closest to `p`: where a ruling lies in a plane the
    // surface touches, a point on a rail in that plane reads within a hair
    // of that ruling, and Gauss–Newton stops there, at a local minimum off
    // the surface (fuzz hunt 13ba2c012f: a Skin from a vertical edge to a
    // box's top edge, read 4.3e-6 off its own rail). Only when the point is
    // not already on the surface: each rail's nearest sample, refined along
    // it, taken only where it puts the point on the surface. A point near
    // a face whose rulings cross keeps the foot the sweep found (a Skin
    // folding over its rail reads its normal there, `RadialAngles`).
    if (out!.dist > tieBand) {
        for (const rail of [s.railA, s.railB]) {
            let bu = 0, bd = Infinity;
            for (let i = 0; i <= COARSE_SAMPLES; i++) {
                const d = railPoint(rail, i / COARSE_SAMPLES).distanceTo(p);
                if (d < bd) { bd = d; bu = i / COARSE_SAMPLES; }
            }
            const r = refineProjection(s, p, bu, rail === s.railA ? 0 : 1);
            if (r.dist <= tieBand && r.dist < out!.dist - tieBand) out = r;
        }
    }
    return out!;
}


/**
 * {@link projectToRailPair} from a known nearby `(u, v)`: the Gauss–Newton
 * refinement alone, with no sweep over the rulings. For a caller that
 * follows a point as it moves a little and already holds its last foot.
 * It stays in the basin it starts in, and `u`, `v` are clamped to
 * `[0, 1]`, so on a closed band a foot just across the seam is not found
 * from the near side.
 * @internal
 */
export function refineRailPairProjection(
    s: RailPairValue, p: Vector3, u0: number, v0: number,
): RailPairProjection {
    return refineProjection(s, p, u0, v0);
}

function refineProjection(s: RailPairValue, p: Vector3, u0: number, v0: number): RailPairProjection {
    let u = u0, v = v0;
    let d = railPairPoint(s, u, v).distanceTo(p);
    for (let it = 0; it < NEWTON_ITERATIONS; it++) {
        const { su, sv } = railPairPartials(s, u, v);
        const r = railPairPoint(s, u, v).sub(p);
        // Normal equations of the linearized least squares.
        const a11 = su.dot(su), a12 = su.dot(sv), a22 = sv.dot(sv);
        const b1 = -su.dot(r), b2 = -sv.dot(r);
        const det = a11 * a22 - a12 * a12;
        let du: number, dv: number;
        if (Math.abs(det) > 64 * FLOAT64_EPSILON * a11 * a22 && det !== 0) {
            du = (b1 * a22 - b2 * a12) / det;
            dv = (a11 * b2 - a12 * b1) / det;
        } else if (a22 > 0) {
            du = 0; dv = b2 / a22;
        } else {
            break;
        }
        // A foot past the region's border, with the step pushing further
        // out: the bound holds that coordinate, and the other is solved
        // alone along the border. Solved together, the step's share in
        // the held coordinate is clipped away and the rest of it slides
        // the foot sideways along the border, so the foot stalls short of
        // the nearest border point (a chord inside a fan's arc read 2.4x
        // its sagitta off it).
        const vHeld = (v <= 0 && dv < 0) || (v >= 1 && dv > 0);
        const uHeld = (u <= 0 && du < 0) || (u >= 1 && du > 0);
        if (vHeld && uHeld) break;
        if (vHeld && a11 > 0) { du = b1 / a11; dv = 0; }
        else if (uHeld && a22 > 0) { dv = b2 / a22; du = 0; }
        // Damped step: never accept a worse point.
        let t = 1, moved = false;
        for (let k = 0; k < 8; k++) {
            const nu = Math.min(1, Math.max(0, u + t * du));
            const nv = Math.min(1, Math.max(0, v + t * dv));
            const nd = railPairPoint(s, nu, nv).distanceTo(p);
            if (nd <= d) {
                moved = nu !== u || nv !== v;
                u = nu; v = nv; d = nd;
                break;
            }
            t *= 0.5;
        }
        if (!moved) break;
    }
    return { u, v, dist: d };
}
