/**
 * A right circular cylinder cut slant at an end: its rail there is an
 * ellipse, the cylinder's section by the flat face it meets (a drill
 * through a plate at an angle; ABC 00067046 reads its wall as a `ruled`
 * face between a circle and a full-turn ellipse).
 *
 * The plane move changes the cylinder's radius from `r` to `r + t` and
 * holds the flat face's plane. The section of the new cylinder by the
 * same plane is the old ellipse scaled about its center by `(r + t) / r`:
 * a point at angle `φ` round the axis is `c + r·(e(φ) + h(φ)·a)`, with
 * `h` fixed by the plane, so all of `P − c` scales with `r`. Every point
 * of it then moves at `(P − c) / r` per unit `t`, which is what the
 * plane-move solve gives a vertex held to the plane and to the wall's
 * ruling (`N · w = 1`, `τ · w = 0`, `n · w = 0`). So an ellipse edge
 * whose ends move as one scaling about its center stays that ellipse,
 * scaled.
 *
 * The flat face moving instead (the plate's sloping top pushed) moves the
 * section along the wall: its center runs along the axis to the moved
 * plane, its shape unchanged. Both together are one motion
 * `P ↦ P + t·(α·g + k·(P − c))`, `g` the wall's rulings (its axis): the
 * center slides `α` along them and the ellipse scales by `1 + k·t`. A
 * held elliptic cylinder (a hole drawn as an ellipse and pushed: the
 * `prism` frame) carries its rims the same way with `k = 0`. The plane
 * move gives each end its rate `w`; `w = α·g + k·(P − c)` fixes `α` and
 * `k` (`P − c` is never along `g` on a section), and an edge whose ends
 * do not agree on them is refused as before.
 *
 * On a right cone cut slant (`ellipseOnCone`) the flat face moving moves
 * the section by the homothety about the cone's apex that takes the plane
 * to the moved one; the cone moving (its offset is the cone with its apex
 * moved along the axis) moves it by that homothety and the apex's
 * translation. Both are `P ↦ P + t·(k·(P − apex) + a·axis)`, exactly, so
 * the section stays an ellipse: its center moves at `k·(c − apex) + a·axis`
 * and its axes scale by `1 + k·t` (`coneMotionOf`).
 */
import { Vector3 } from '../math/linear';
import type { ArcCurve, EllipseCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { PlaneMoveLimit } from './PlaneResolve';
import type { FaceFrame } from './PlaneResolveFrames';
import { halfEdgesOfEdge, setEdgeCurve } from './RadialRingCore';
import { nearestPointOnEllipse, pointOnEllipse } from '../math/EllipseMath';
import { TOLERANCES } from '../math/KernelTolerances';

const ON_SURFACE = TOLERANCES.facePlanarity;
const SAME_RATE = TOLERANCES.planeResolveAgreement;
const COLLAPSED_EDGE = TOLERANCES.planeResolveCollapse;
/** Points of the ellipse checked on the cylinder. */
const SAMPLES = 16;

/**
 * The circle of `arc`'s cylinder through `e`'s center, standing in for
 * `e` in the cylinder reading, when `e` lies on that cylinder (its center
 * on the axis, every point the arc's radius from it); else `null`.
 * @internal
 */
export function ellipseOnCylinder(e: EllipseCurve, arc: ArcCurve | { type: string }): ArcCurve | null {
    if (arc.type !== 'arc') return null;
    const a = arc as ArcCurve;
    const axis = a.normal.clone().normalize();
    const size = Math.max(a.radius, e.axisU.length(), e.axisV.length());
    const radial = (p: Vector3): number => {
        const d = p.clone().sub(a.center);
        return d.addScaledVector(axis, -d.dot(axis)).length();
    };
    if (radial(e.center) > ON_SURFACE * size) return null;
    for (let i = 0; i < SAMPLES; i++) {
        if (Math.abs(radial(pointOnEllipse(e, i / SAMPLES)) - a.radius) > ON_SURFACE * size) return null;
    }
    return { type: 'arc', center: e.center.clone(), normal: a.normal.clone(), radius: a.radius, startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: e.axisU.clone().normalize() };
}

/**
 * The circle of the right cone through `a` (its axis `a`'s normal, its
 * slope read off the ruling from `a` to `through`, a point of `e`) at
 * `through`'s height, standing in for `e` in the cone reading, when `e`
 * lies on that cone (a cone cut slant: a countersink through a tilted
 * plate); else `null`. A slope of nought is {@link ellipseOnCylinder}'s.
 * @internal
 */
export function ellipseOnCone(e: EllipseCurve, a: ArcCurve | { type: string }, through: Vector3): ArcCurve | null {
    if (a.type !== 'arc') return null;
    const arc = a as ArcCurve;
    const axis = arc.normal.clone().normalize();
    const split = (p: Vector3): { h: number; r: number } => {
        const d = p.clone().sub(arc.center);
        const h = d.dot(axis);
        return { h, r: d.addScaledVector(axis, -h).length() };
    };
    const at = split(through);
    const size = Math.max(arc.radius, at.r, Math.abs(at.h), e.axisU.length(), e.axisV.length());
    if (!(Math.abs(at.h) > ON_SURFACE * size) || !(at.r > ON_SURFACE * size)) return null;
    const slope = (at.r - arc.radius) / at.h;
    for (let i = 0; i < SAMPLES; i++) {
        const q = split(pointOnEllipse(e, i / SAMPLES));
        if (Math.abs(q.r - (arc.radius + slope * q.h)) > ON_SURFACE * size) return null;
    }
    return { ...arc, center: arc.center.clone().addScaledVector(axis, at.h), normal: arc.normal.clone(), refAxis: arc.refAxis.clone(), radius: at.r };
}

/** Points of a rail checked on the other rail moved along the rulings. */
const PRISM_SAMPLES = 16;

/**
 * An elliptic cylinder: a ruled quad (two rails and the ruling between
 * them, run both ways at a closed band's seam, or two rulings) whose
 * rails are ellipses, the second the first moved along the rulings. Its
 * rulings' direction and its first rail, or `null`. A round cylinder cut
 * slant at both ends by parallel planes is one too (the plane-move solve
 * reads it as round first).
 * @internal
 */
export function ellipticWallOf(mesh: HalfEdgeMesh, face: Face): { generator: Vector3; rail: EllipseCurve } | null {
    if (face.surface.kind !== 'ruled' || face.innerLoops.length > 0) return null;
    const { railA, railB } = face.surface;
    if (railA.face !== face || railB.face !== face || !railA.twin || !railB.twin) return null;
    const a = railA.curve;
    const b = railB.curve;
    if (a.type !== 'ellipse' || b.type !== 'ellipse') return null;
    const loop = mesh.getFaceHalfEdges(face, 'all');
    if (loop.length !== 4) return null;
    const rulings = loop.filter((he) => he !== railA && he !== railB);
    if (rulings.length !== 2 || rulings.some((he) => !he.twin || he.curve.type !== 'line')) return null;
    const shift = b.center.clone().sub(a.center);
    const size = Math.max(a.axisU.length(), a.axisV.length(), shift.length());
    if (!(shift.length() > ON_SURFACE * size)) return null;
    const generator = shift.clone().normalize();
    // Each ruling runs along the shift (else the face twists).
    for (const he of rulings) {
        const d = he.vertex.position.clone().sub(originOf(he).position);
        if (1 - Math.abs(d.normalize().dot(generator)) > SAME_RATE) return null;
    }
    // Rail B is rail A moved by the shift.
    for (let i = 0; i < PRISM_SAMPLES; i++) {
        const p = pointOnEllipse(a, i / PRISM_SAMPLES).add(shift);
        if (nearestPointOnEllipse(b, p).distance > ON_SURFACE * size) return null;
    }
    return { generator, rail: a };
}

/**
 * Is `wall` (an {@link ellipticWallOf} reading) a round cylinder: every
 * point of its rail one distance from the line through its center along
 * its rulings?
 * @internal
 */
export function isRoundWall(wall: { generator: Vector3; rail: EllipseCurve }): boolean {
    const g = wall.generator;
    const radial = (t: number): number => {
        const d = pointOnEllipse(wall.rail, t).sub(wall.rail.center);
        return d.addScaledVector(g, -d.dot(g)).length();
    };
    const r = radial(0);
    const size = Math.max(wall.rail.axisU.length(), wall.rail.axisV.length());
    for (let i = 1; i < PRISM_SAMPLES; i++) if (Math.abs(radial(i / PRISM_SAMPLES) - r) > ON_SURFACE * size) return false;
    return true;
}

/**
 * An ellipse edge under a move: its center moved by `centerRate · t`
 * and its axes scaled by `1 + scaleRate · t`.
 * @internal
 */
export interface PlaneMoveEllipse {
    halfEdge: HalfEdge;
    curve: EllipseCurve;
    scaleRate: number;
    centerRate: Vector3;
}

const originOf = (he: HalfEdge): Vertex => he.twin!.vertex;

/**
 * The motion of `e` that moves both its ends at their rates: its center's
 * rate (along `g`, the wall's rulings, or none without a wall) and its
 * scaling rate; `'still'` when neither end moves, `null` when they do not
 * move as one such motion.
 */
function motionOf(
    e: EllipseCurve,
    ends: readonly [Vertex, Vertex],
    rates: readonly [Vector3 | undefined, Vector3 | undefined],
    g: Vector3 | null,
): { k: number; center: Vector3 } | 'still' | null {
    if (rates.every((w) => !w || w.lengthSq() === 0)) return 'still';
    let found: { k: number; center: Vector3 } | null = null;
    for (let i = 0; i < 2; i++) {
        const w = rates[i] ?? new Vector3();
        const d = ends[i].position.clone().sub(e.center);
        if (!(d.lengthSq() > 0)) return null;
        // Least squares for w = α·g + k·d (α = 0 without a wall).
        let alpha = 0;
        let k = w.dot(d) / d.lengthSq();
        if (g) {
            const gd = g.dot(d);
            const det = d.lengthSq() - gd * gd;
            if (!(det > SAME_RATE * d.lengthSq())) return null;
            alpha = (d.lengthSq() * g.dot(w) - gd * d.dot(w)) / det;
            k = (d.dot(w) - gd * g.dot(w)) / det;
        }
        const center = g ? g.clone().multiplyScalar(alpha) : new Vector3();
        const tol = SAME_RATE * Math.max(1, w.length());
        if (w.clone().sub(center).addScaledVector(d, -k).length() > tol * Math.max(1, d.length())) return null;
        if (found && (Math.abs(k - found.k) * d.length() > tol || center.distanceTo(found.center) > tol)) return null;
        found = { k, center };
    }
    return found;
}

/**
 * The rulings of the cylinder (round or elliptic) an ellipse edge lies on,
 * read off the faces it bounds; `null` when it bounds none.
 */
function wallRulings(he: HalfEdge, frameOf: (face: Face) => FaceFrame | null): Vector3 | null {
    for (const x of halfEdgesOfEdge(he)) {
        const frame = x.face ? frameOf(x.face) : null;
        if (frame?.kind === 'prism') return frame.generator;
        if (frame?.kind === 'cone' && frame.slope === 0) return frame.axis;
    }
    return null;
}

/**
 * The right cone (slope not nought) an ellipse edge lies on, read off the
 * faces it bounds: its apex and unit axis; `null` when it bounds none.
 */
function coneOf(he: HalfEdge, frameOf: (face: Face) => FaceFrame | null): { apex: Vector3; axis: Vector3 } | null {
    for (const x of halfEdgesOfEdge(he)) {
        const frame = x.face ? frameOf(x.face) : null;
        if (frame?.kind === 'cone' && frame.slope !== 0) {
            return { apex: frame.base.clone().addScaledVector(frame.axis, -frame.radius / frame.slope), axis: frame.axis.clone() };
        }
    }
    return null;
}

/**
 * The motion of a cone's section `e` that moves both its ends at their
 * rates: `w = k·(P − apex) + a·axis`, a homothety about a point of the
 * axis (the section's plane moving: `a = 0`; the cone moving, its apex
 * along the axis: both). The center's rate is `k·(c − apex) + a·axis`;
 * `'still'` when neither end moves, `null` when they do not move so.
 */
function coneMotionOf(
    e: EllipseCurve, ends: readonly [Vertex, Vertex], rates: readonly [Vector3 | undefined, Vector3 | undefined],
    cone: { apex: Vector3; axis: Vector3 },
): { k: number; center: Vector3 } | 'still' | null {
    if (rates.every((w) => !w || w.lengthSq() === 0)) return 'still';
    const g = cone.axis;
    let found: { k: number; a: number } | null = null;
    for (let i = 0; i < 2; i++) {
        const w = rates[i] ?? new Vector3();
        const u = ends[i].position.clone().sub(cone.apex);
        // Least squares for w = k·u + a·g (u is never along the axis on a section).
        const gu = g.dot(u);
        const det = u.lengthSq() - gu * gu;
        if (!(det > SAME_RATE * u.lengthSq())) return null;
        const k = (u.dot(w) - gu * g.dot(w)) / det;
        const a = (u.lengthSq() * g.dot(w) - gu * u.dot(w)) / det;
        const tol = SAME_RATE * Math.max(1, w.length());
        if (w.clone().addScaledVector(u, -k).addScaledVector(g, -a).length() > tol * Math.max(1, u.length())) return null;
        if (found && (Math.abs(k - found.k) * u.length() > tol || Math.abs(a - found.a) > tol)) return null;
        found = { k, a };
    }
    const { k, a } = found!;
    return { k, center: e.center.clone().sub(cone.apex).multiplyScalar(k).addScaledVector(g, a) };
}

/**
 * Every ellipse edge of `faces` whose ends move as one motion of the
 * section (above), and how. Another moving ellipse is left out, for
 * `planArcs` to refuse.
 * @internal
 */
export function planEllipses(
    mesh: HalfEdgeMesh,
    faces: Iterable<Face>,
    rateOf: (v: Vertex) => Vector3 | undefined,
    frameOf: (face: Face) => FaceFrame | null = () => null,
): PlaneMoveEllipse[] {
    const out: PlaneMoveEllipse[] = [];
    const seen = new Set<HalfEdge>();
    for (const face of faces) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (seen.has(he) || !he.twin || he.curve.type !== 'ellipse') continue;
            for (const x of halfEdgesOfEdge(he)) seen.add(x);
            const ends = [originOf(he), he.vertex] as const, rates = [rateOf(originOf(he)), rateOf(he.vertex)] as const;
            const cone = coneOf(he, frameOf);
            const m = cone ? coneMotionOf(he.curve, ends, rates, cone) : motionOf(he.curve, ends, rates, wallRulings(he, frameOf));
            if (m && m !== 'still') out.push({ halfEdge: he, curve: he.curve, scaleRate: m.k, centerRate: m.center });
        }
    }
    return out;
}

/**
 * The curve of a planned ellipse at `t`.
 * @internal
 */
function ellipseAt(e: PlaneMoveEllipse, t: number): EllipseCurve {
    if (t === 0) return e.curve;
    const s = 1 + e.scaleRate * t;
    return { ...e.curve, center: e.curve.center.clone().addScaledVector(e.centerRate, t), axisU: e.curve.axisU.clone().multiplyScalar(s), axisV: e.curve.axisV.clone().multiplyScalar(s) };
}

/**
 * Give both halves of each planned ellipse its curve at `t`.
 * @internal
 */
export function setEllipsesAt(ellipses: readonly PlaneMoveEllipse[] | undefined, t: number): void {
    for (const e of ellipses ?? []) setEdgeCurve(e.halfEdge, ellipseAt(e, t));
}

/**
 * Narrow a feasible range to where every planned ellipse keeps a size.
 * @internal
 */
export function withEllipseLimits(
    limits: { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null },
    ellipses: readonly PlaneMoveEllipse[],
): { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null } {
    let { min, max } = limits;
    for (const e of ellipses) {
        const t = -(1 - COLLAPSED_EDGE) / e.scaleRate;
        if (e.scaleRate === 0 || !Number.isFinite(t) || t === 0) continue;
        const limit: PlaneMoveLimit = { t, reason: 'edge-collapses', faceIds: e.halfEdge.face ? [e.halfEdge.face.id] : [], vertexIds: [e.halfEdge.vertex.id] };
        if (t > 0) { if (!max || t < max.t) max = limit; } else if (!min || t > min.t) min = limit;
    }
    for (const e of ellipses) {
        for (const limit of rimsCross(e, ellipses)) {
            if (limit.t > 0) { if (!max || limit.t < max.t) max = limit; } else if (!min || limit.t > min.t) min = limit;
        }
    }
    return { min, max };
}

/** Points read along a rim to find where it reaches another rim's plane. */
const RIM_SAMPLES = 256;

/**
 * Where the rim of `e` first reaches the plane of another elliptic rim of
 * a face beside it, before and after `t = 0`, as it and that rim move. A
 * rim's points lie on its wall, and so does the other rim, which is where
 * that plane cuts the wall: so the two rims, and the caps they bound,
 * cross there (a cylinder cut slant at both ends, its wall grown until
 * one cap passes the other, (#859)). A rim crossing that plane already is
 * left out.
 */
function rimsCross(e: PlaneMoveEllipse, planned: readonly PlaneMoveEllipse[]): PlaneMoveLimit[] {
    const out: PlaneMoveLimit[] = [];
    const sameEdge = (h: HalfEdge, k: HalfEdge) => h === k || h.twin === k;
    for (const face of [e.halfEdge.face, e.halfEdge.twin?.face]) {
        for (const root of face ? [face.outerLoop, ...face.innerLoops] : []) {
            let h = root;
            do {
                if (h && h.curve.type === 'ellipse' && !sameEdge(h, e.halfEdge)) {
                    const other = planned.find((p) => sameEdge(h!, p.halfEdge));
                    const limit = rimReachesPlane(e, h.curve, other?.centerRate ?? new Vector3(), h);
                    if (limit) out.push(...limit);
                }
                h = h?.next ?? null;
            } while (h && h !== root);
        }
    }
    return out;
}

function rimReachesPlane(e: PlaneMoveEllipse, other: EllipseCurve, otherRate: Vector3, at: HalfEdge): PlaneMoveLimit[] {
    const n = other.axisU.clone().cross(other.axisV).normalize();
    // A point of the rim at t: c + t·w + (1 + k·t)(p − c). Its height over
    // the other plane, which slides at the other rim's rate, is a + b·t.
    const a: number[] = [], b: number[] = [];
    for (let i = 0; i <= RIM_SAMPLES; i++) {
        const p = pointOnEllipse(e.curve, i / RIM_SAMPLES);
        a.push(p.clone().sub(other.center).dot(n));
        b.push(e.centerRate.clone().sub(otherRate).addScaledVector(p.clone().sub(e.curve.center), e.scaleRate).dot(n));
    }
    const side = Math.sign(a[0]);
    if (side === 0 || a.some((x) => Math.sign(x) !== side)) return [];
    let after = Infinity, before = -Infinity;
    for (let i = 0; i < a.length; i++) {
        if (b[i] === 0) continue;
        const t = -a[i] / b[i];
        if (t > 0) after = Math.min(after, t); else before = Math.max(before, t);
    }
    const faceIds = [e.halfEdge.face, e.halfEdge.twin?.face, at.face, at.twin?.face].flatMap((f) => (f ? [f.id] : []));
    const vertexIds = [e.halfEdge.vertex.id, at.vertex.id];
    return [after, before].filter((t) => Number.isFinite(t)).map((t) => ({ t, reason: 'walls-meet' as const, faceIds: [...new Set(faceIds)], vertexIds }));
}

/**
 * Points along a planned ellipse at `t`, as consecutive pairs (for previews).
 * @internal
 */
export function ellipseSegmentsAt(e: PlaneMoveEllipse, t: number): Vector3[] {
    const c = ellipseAt(e, t);
    const steps = Math.max(8, Math.ceil(Math.abs(c.sweepAngle) / (Math.PI / 24)));
    const pairs: Vector3[] = [];
    let previous = pointOnEllipse(c, 0);
    for (let i = 1; i <= steps; i++) {
        const next = pointOnEllipse(c, i / steps);
        pairs.push(previous, next);
        previous = next;
    }
    return pairs;
}
