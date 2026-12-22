/**
 * ADR-108 Layer 4 — an ellipse or Bézier path edge followed along arcs, for
 * a sweep kept past a turn tighter than its profile (`SweepTightTurn.ts`).
 *
 * Round a tight turn the walls a profile sweeps run through themselves.
 * Along an arc that is resolved exactly: the turn's part of the solid is
 * the profile revolved about the arc's axis, across it where the axis
 * passes through the profile. An ellipse or Bézier has no such axis, and
 * the sweep follows it along chords mitered at each station, whose walls
 * cross one another in a fold too fine to classify.
 *
 * So such an edge is followed instead along a spline of circular arcs
 * (biarcs: two arcs from each end's point and tangent, meeting at a point
 * where both have the same tangent), each piece of the curve split in
 * half until its biarc lies within `tol` of it both ways. The spline is
 * tangent-continuous, so the profile turns smoothly through it as along
 * the curve, and each arc is a turn `SweepTightTurn` already builds: a
 * revolve, across its axis where it is tight. Where the chords stood
 * within `ρ(1 − cos 3.75°) ≈ 2·10⁻³ ρ` of a curve of radius `ρ`, the arcs
 * stand within `tol` (`1e-4` of the sweep's size).
 *
 * The biarc is the one whose two control legs are equal (`α = β`): with
 * `d` the chord and `T₀`, `T₁` the end tangents, `α` solves
 * `2(1 − T₀·T₁)α² + 2(T₀ + T₁)·dα − d·d = 0`. It works in space as in the
 * plane: each arc lies in the plane of its start tangent and chord.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { ArcCurve } from './EdgeCurve';
import { isBezierKind } from './EdgeCurve';
import type { HalfEdge } from './HalfEdgeMesh';
import { railDerivative, railPoint, type RailCurveValue } from '../math/RailPairEval';
import { nearestPointOnArc, pointOnArc } from '../math/ArcMath';
import { UNIT_ZERO } from '../math/tolerances/basis';
import * as libm from '../math/fdlibm';

/**
 * One piece of a path as the tight-turn sweep follows it: a straight run
 * (`arc` `null`) or an arc, from `from` to `to`.
 * @internal
 */
export interface PathLeg {
    from: Vector3;
    to: Vector3;
    /** The arc, swept from `from` (`startAngle` 0) by a positive turn about its normal; `null` straight. */
    arc: ArcCurve | null;
}

/** Most times a piece of the curve is halved. */
const MAX_DEPTH = 10;
/** Most arcs one edge is followed along. */
const MAX_ARCS = 128;
/** Points of the curve each biarc is checked at, and of the biarc against the curve. */
const CHECKS = 24;

/** The arc from `p` with unit tangent `t` to `q`, or `null` straight (`q` on the tangent line). */
function arcFrom(p: Vector3, t: Vector3, q: Vector3, tol: number): ArcCurve | null {
    const e = q.clone().sub(p);
    const len = e.length();
    const n = t.clone().cross(e);
    // The arc's sag over the chord is `len · tan(φ/2) / 2`, `φ` the turn from `t` to the chord, ≈ |n| / 2.
    if (!(n.length() / 2 > tol)) return null;
    n.normalize();
    const inward = n.clone().cross(t);
    const r = (len * len) / (2 * e.dot(inward));
    const center = p.clone().addScaledVector(inward, r);
    const cosHalf = Math.max(-1, Math.min(1, t.dot(e) / len));
    return {
        type: 'arc', center, normal: n, radius: r,
        refAxis: p.clone().sub(center).normalize(),
        startAngle: 0, sweepAngle: 2 * libm.acos(cosHalf),
    };
}

/** The point of a leg at fraction `s`. */
function legPoint(leg: PathLeg, s: number): Vector3 {
    return leg.arc ? pointOnArc(leg.arc, s) : leg.from.clone().lerp(leg.to, s);
}

/** Distance from `p` to a leg. */
function legDistance(leg: PathLeg, p: Vector3): number {
    if (leg.arc) return nearestPointOnArc(leg.arc, p).distance;
    const ab = leg.to.clone().sub(leg.from);
    const l2 = ab.lengthSq();
    const s = l2 > 0 ? Math.max(0, Math.min(1, p.clone().sub(leg.from).dot(ab) / l2)) : 0;
    return p.distanceTo(leg.from.clone().addScaledVector(ab, s));
}

/** The equal-leg biarc from `p0` (tangent `t0`) to `p1` (tangent `t1`), or `null` when it has none forward. */
function biarc(p0: Vector3, t0: Vector3, p1: Vector3, t1: Vector3, tol: number): PathLeg[] | null {
    const d = p1.clone().sub(p0);
    const v = t0.clone().add(t1);
    const c = t0.dot(t1);
    const vd = v.dot(d), dd = d.dot(d);
    let alpha: number;
    if (1 - c > UNIT_ZERO) alpha = (-vd + Math.sqrt(vd * vd + 2 * (1 - c) * dd)) / (2 * (1 - c));
    else if (vd > 0) alpha = dd / (2 * vd);
    else return null;
    if (!(alpha > 0) || !Number.isFinite(alpha)) return null;
    const q0 = p0.clone().addScaledVector(t0, alpha);
    const q1 = p1.clone().addScaledVector(t1, -alpha);
    const joint = q0.clone().add(q1).multiplyScalar(0.5);
    const tj = q1.clone().sub(q0);
    if (!(tj.length() > 0)) return null;
    tj.normalize();
    return [
        { from: p0.clone(), to: joint.clone(), arc: arcFrom(p0, t0, joint, tol) },
        { from: joint, to: p1.clone(), arc: arcFrom(joint, tj, p1, tol) },
    ];
}

/**
 * The legs an ellipse or Bézier path edge is followed along, each within
 * `tol` of the curve (see the module), in the order the half-edge runs;
 * `null` for another kind of edge, or a curve the arcs cannot follow
 * within {@link MAX_ARCS} (a cusp, a turn back on itself).
 * @internal
 */
export function arcSplineOf(he: HalfEdge, tol: number): PathLeg[] | null {
    const curve = he.curve;
    if (curve.type !== 'ellipse' && !isBezierKind(curve)) return null;
    const c = curve as RailCurveValue;
    const from = he.twin?.vertex.position;
    if (!from) return null;
    const forward = railPoint(c, 0).distanceTo(from) <= railPoint(c, 1).distanceTo(from);
    const at = (s: number) => railPoint(c, forward ? s : 1 - s);
    const tangentAt = (s: number) => {
        const d = railDerivative(c, forward ? s : 1 - s);
        if (!forward) d.negate();
        return d.lengthSq() > 0 ? d.normalize() : null;
    };
    const out: PathLeg[] = [];
    const fit = (s0: number, s1: number, depth: number): boolean => {
        const p0 = at(s0), p1 = at(s1), t0 = tangentAt(s0), t1 = tangentAt(s1);
        if (!t0 || !t1) return false;
        const legs = biarc(p0, t0, p1, t1, tol);
        const within = legs !== null && fits(legs, (s) => at(s0 + (s1 - s0) * s), tol);
        if (within) { out.push(...legs!); return out.length <= MAX_ARCS; }
        if (depth >= MAX_DEPTH) return false;
        const mid = (s0 + s1) / 2;
        return fit(s0, mid, depth + 1) && fit(mid, s1, depth + 1);
    };
    if (!fit(0, 1, 0)) return null;
    // The ends exactly the edge's own.
    out[0].from = from.clone();
    out[out.length - 1].to = he.vertex.position.clone();
    return out;
}

/** Whether the legs and the curve piece stand within `tol` of each other, both ways. */
function fits(legs: readonly PathLeg[], piece: (s: number) => Vector3, tol: number): boolean {
    const pts: Vector3[] = [];
    for (let k = 0; k <= CHECKS; k++) pts.push(piece(k / CHECKS));
    for (const p of pts) if (Math.min(...legs.map((l) => legDistance(l, p))) > tol) return false;
    // The legs against the curve's polyline: a guard that the biarc does
    // not wander between the curve's samples (the polyline's own sag, at
    // CHECKS points a piece, is allowed as much again).
    for (const l of legs) {
        for (let k = 1; k < CHECKS; k++) {
            const q = legPoint(l, k / CHECKS);
            let best = Infinity;
            for (let i = 1; i < pts.length; i++) {
                const a = pts[i - 1], ab = pts[i].clone().sub(a);
                const s = Math.max(0, Math.min(1, q.clone().sub(a).dot(ab) / ab.lengthSq()));
                best = Math.min(best, q.distanceTo(a.clone().addScaledVector(ab, s)));
            }
            if (best > 2 * tol) return false;
        }
    }
    return true;
}
