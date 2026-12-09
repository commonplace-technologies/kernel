/**
 * ADR-101 Phase 4 — the offset curve: a chain of straight edges offset as
 * one, in its plane.
 *
 * The same law as the wall, one dimension down. Each segment of the chain
 * moves one signed distance along its own in-plane normal (to the left of
 * its direction of travel, seen from the side the plane normal points
 * to); the segments stay joined, mitered at the corners; the two ends stay
 * square. It is AutoCAD's Offset, a native edge Offset,
 * and — closed — the frame inset.
 *
 * The solve is the plane solve (`PlaneResolve.solvePlaneVertex`): a
 * segment is the plane through it that contains the chain plane's normal,
 * moving at rate 1; the chain's own plane holds, at rate 0; an end adds
 * the plane square to its segment, also held. So each corner's position
 * is linear in the distance, and the distance at which a segment of the
 * copy shrinks to nothing is closed-form.
 *
 * Pure geometry: points in, points out. The caller draws the copy.
 *
 * **Arcs (2026-10-04).** A piece of the chain may be a circular arc lying
 * in the chain's plane. Its offset is the CONCENTRIC arc (same center,
 * radius `r ∓ d`), which is what an offset of a circle is; an arc is never
 * translated. A chain with an arc in it is planned by {@link planCurved}:
 * the ends stay square to their piece (radial at an arc's end), a corner
 * where the two pieces are tangent moves along their common normal, and
 * any other corner is where the two offset pieces meet (line ∩ line, line
 * ∩ circle, circle ∩ circle), the root nearest the first-order miter. The
 * corners are then not linear in the distance, so the feasible range is
 * found by a scan. A chain of straight edges only is planned exactly as
 * before.
 */
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { LINEAR_REL, WELD_REL } from '../math/ScaleRelativeTolerance';
import type { ArcCurve } from './EdgeCurve';
import { pointOnArc, pointToArcAngle } from '../math/ArcMath';
import { PlaneResolveRejection, solvePlaneVertex, type PlaneRate } from './PlaneResolve';
import { PARAM_RESOLUTION, RESOLUTION_REL, UNIT_ZERO } from '../math/tolerances/basis';
import { CHAIN_TANGENT_DOT_GAP, CHAIN_TOUCH_REL } from '../math/tolerances/halfEdge';

/**
 * An arc piece of a chain, as the planner reads it.
 * @internal
 */
export interface ChainArc {
    /** The piece's own arc (a copy): its basis is the copy's basis. */
    readonly curve: ArcCurve;
    readonly center: Vector3;
    readonly radius: number;
    /**
     * `+1` when the chain runs counter-clockwise about the plane normal
     * along this piece (its left is toward the center, so a positive
     * distance shrinks it), `−1` otherwise. The copy's radius is
     * `radius − sigma · distance`.
     */
    readonly sigma: 1 | -1;
    /** The sense the chain runs about `curve.normal` along this piece. */
    readonly rot: 1 | -1;
    /** `|sweep|`, in (0, 2π). */
    readonly sweep: number;
}

/** What a chain with arcs carries beyond the straight plan. */
interface CurvedChainData {
    /** Per piece: the arc, or `null` for a straight edge. */
    readonly arcs: readonly (ChainArc | null)[];
    /** Per piece: the unit in-plane normal to its left at its start and at its end. */
    readonly leftStart: readonly Vector3[];
    readonly leftEnd: readonly Vector3[];
    /** Per piece: a straight edge's unit direction (zero for an arc). */
    readonly dirs: readonly Vector3[];
    /** Per corner: are the two pieces meeting there tangent (ends: `false`)? */
    readonly tangent: readonly boolean[];
}

/**
 * A planned chain offset: where each corner starts and how it moves per
 * unit distance, and the feasible range of the distance.
 * @internal
 */
export interface EdgeChainOffsetPlan {
    /** The chain's corners, in order. */
    readonly points: readonly Vector3[];
    /**
     * Each corner's displacement per unit distance (with arcs in the
     * chain: its first-order displacement at distance 0).
     */
    readonly rates: readonly Vector3[];
    /**
     * Each segment's in-plane unit normal: the side a positive distance
     * offsets to (an arc's at its midpoint).
     */
    readonly sides: readonly Vector3[];
    /** The unit normal of the chain's plane. */
    readonly normal: Vector3;
    /** The nearest distance below zero at which a copy segment vanishes, or `null`. */
    readonly min: number | null;
    /** The nearest distance above zero at which a copy segment vanishes, or `null`. */
    readonly max: number | null;
    /** Set when a piece of the chain is an arc. */
    readonly curved?: CurvedChainData;
    /**
     * A chain of straight edges: its offset on each side, stretch by
     * stretch, an inner segment that shrinks to nothing dropped
     * (2026-10-25). `rates` is the first stretch's.
     */
    readonly trim?: { readonly ahead: readonly StraightPhase[]; readonly behind: readonly StraightPhase[] };
}

/**
 * Plan the offset of the open chain through `points`, lying in the plane
 * with unit normal `planeNormal`. `arcs[i]`, when given and not `null`,
 * is the arc piece `i` runs along from `points[i]` to `points[i + 1]` (it
 * must lie in the plane); every other piece is straight.
 *
 * @throws {PlaneResolveRejection} `nothing-to-move` for fewer than two
 * points; `unsupported-face` for a zero-length segment, one that leaves
 * the plane, or an arc that does not run between its two corners;
 * `coplanar-neighbor` where the chain doubles back on itself.
 * @internal
 */
export function planEdgeChainOffset(
    points: readonly Vector3[],
    planeNormal: Vector3,
    arcs?: readonly (ArcCurve | null)[],
): EdgeChainOffsetPlan {
    if (points.length < 2) {
        throw new PlaneResolveRejection('nothing-to-move', 'a chain needs at least one edge.');
    }
    if (arcs && arcs.some((a) => a)) return planCurved(points, planeNormal, arcs);
    const normal = planeNormal.clone().normalize();
    const dirs: Vector3[] = [];
    const sides: Vector3[] = [];
    for (let i = 0; i + 1 < points.length; i++) {
        const d = points[i + 1].clone().sub(points[i]);
        const length = d.length();
        if (!(length > 0)) {
            throw new PlaneResolveRejection('unsupported-face', 'an edge of the chain has no length.');
        }
        d.divideScalar(length);
        // In the plane, to within the kernel's planarity band over this edge.
        if (Math.abs(d.dot(normal)) * length > TOLERANCES.facePlanarity) {
            throw new PlaneResolveRejection('unsupported-face', 'the chain does not lie in one plane.');
        }
        dirs.push(d);
        sides.push(new Vector3().crossVectors(normal, d).normalize());
    }

    const last = points.length - 1;
    const all = dirs.map((_, i) => i);
    const rates = straightRates(normal, dirs, sides, last, all);
    if (!rates.ok) {
        throw new PlaneResolveRejection(
            rates.reason,
            rates.reason === 'coplanar-neighbor'
                ? 'the chain doubles back on itself at a corner.'
                : 'two edges of the chain are too nearly in line, in opposite directions, to miter.',
        );
    }
    const base = { points: points.map((p) => p.clone()), dirs, sides, normal };
    const ahead = straightPhases(base, rates.rates, 1);
    const behind = straightPhases(base, rates.rates, -1);
    return {
        points: base.points,
        rates: rates.rates,
        sides,
        normal,
        min: behind.limit,
        max: ahead.limit,
        trim: { ahead: ahead.phases, behind: behind.phases },
    };
}

/**
 * The corner rates of a chain of straight edges when only the segments in
 * `active` are left: corner `k` is where the last active segment before it
 * meets the first active one after it (an end stays square to its
 * segment). `reps[k]` names the first corner of the run `k` belongs to:
 * the corners between two active segments are one point.
 */
function straightRates(
    normal: Vector3,
    dirs: readonly Vector3[],
    sides: readonly Vector3[],
    last: number,
    active: readonly number[],
): { ok: true; rates: Vector3[]; reps: number[] } | { ok: false; reason: PlaneResolveRejection['reason'] } {
    const held: PlaneRate = { normal, rate: 0 };
    const rates: Vector3[] = [];
    const reps: number[] = [];
    let before = -1;
    let ai = 0;
    for (let k = 0; k <= last; k++) {
        while (ai < active.length && active[ai] < k) before = active[ai++];
        const after = ai < active.length ? active[ai] : -1;
        if (k > 0 && before !== k - 1 && reps.length > 0) {
            // Inside a run of vanished segments: the same point as the run's first corner.
            reps.push(reps[k - 1]);
            rates.push(rates[k - 1]);
            continue;
        }
        const planes: PlaneRate[] = [held];
        if (before >= 0) planes.push({ normal: sides[before], rate: 1 });
        if (after >= 0) planes.push({ normal: sides[after], rate: 1 });
        // A free end stays square to its one segment.
        if (k === 0) planes.push({ normal: dirs[0], rate: 0 });
        if (k === last) planes.push({ normal: dirs[last - 1], rate: 0 });
        const solved = solvePlaneVertex(planes);
        if (!solved.ok) return { ok: false, reason: solved.reason };
        reps.push(k);
        rates.push(solved.rate);
    }
    return { ok: true, rates, reps };
}

/**
 * One stretch of a straight chain's offset on one side: from distance
 * `t0` on, corner `k` is at `start[k] + rates[k]·(t − t0)`.
 */
interface StraightPhase {
    readonly t0: number;
    readonly start: readonly Vector3[];
    readonly rates: readonly Vector3[];
}

/**
 * The offset of a chain of straight edges toward `sign`, past the
 * distance where an inner segment of the copy shrinks to nothing: that
 * segment is dropped and its two neighbors run on to meet, as a drafting
 * offset trims a notch narrower than the distance (AutoCAD's Offset and other
 * drafting apps' do). The stretches in
 * order, and the distance where the offset ends (`null`: never): an END
 * segment shrinks to nothing, or the two segments a vanished one leaves
 * do not meet (they are parallel).
 */
function straightPhases(
    chain: { points: readonly Vector3[]; dirs: readonly Vector3[]; sides: readonly Vector3[]; normal: Vector3 },
    rates0: readonly Vector3[],
    sign: 1 | -1,
): { phases: StraightPhase[]; limit: number | null } {
    const { points, dirs, sides, normal } = chain;
    const last = points.length - 1;
    const lengths = dirs.map((_, i) => points[i + 1].distanceTo(points[i]));
    const phases: StraightPhase[] = [];
    let active = dirs.map((_, i) => i);
    let t0 = 0;
    let start = points.map((p) => p.clone());
    let rates = rates0.map((r) => r.clone());
    for (;;) {
        phases.push({ t0, start, rates });
        // Each active segment keeps its direction, so its length is linear
        // in the distance; find the nearest where one vanishes.
        let reach = Infinity;
        let ending = Infinity;
        const at: { i: number; tau: number }[] = [];
        for (const i of active) {
            const len = start[i + 1].clone().sub(start[i]).dot(dirs[i]);
            const change = sign * rates[i + 1].clone().sub(rates[i]).dot(dirs[i]);
            if (!(change < 0)) continue;
            const tau = len / -change;
            at.push({ i, tau });
            if (tau < reach) reach = tau;
            // An end segment, or the last one left, cannot be trimmed: the
            // offset ends inside the collapse band, as before.
            if (i === 0 || i === last - 1 || active.length < 3) {
                const band = (len - lengths[i] * TOLERANCES.planeResolveCollapse) / -change;
                if (band < ending) ending = band;
            }
        }
        if (!Number.isFinite(reach)) return { phases, limit: null };
        const eps = RESOLUTION_REL * Math.max(reach, ...lengths);
        const gone = new Set(at.filter((e) => e.tau <= reach + eps).map((e) => e.i));
        if (ending <= reach + eps || gone.size >= active.length - 1) {
            const end = Number.isFinite(ending) ? ending : reach;
            return { phases, limit: end > 0 ? t0 + sign * end : null };
        }
        const t = t0 + sign * reach;
        const next = active.filter((i) => !gone.has(i));
        const solved = straightRates(normal, dirs, sides, last, next);
        // The two neighbors of a vanished segment do not meet.
        if (!solved.ok) return { phases, limit: t };
        const moved = start.map((p, k) => p.clone().addScaledVector(rates[k], sign * reach));
        start = moved.map((_, k) => moved[solved.reps[k]].clone());
        rates = solved.rates;
        active = next;
        t0 = t;
    }
}

/**
 * The copy's corners at `distance` (fresh vectors, in chain order).
 * @internal
 */
export function edgeChainOffsetPositions(plan: EdgeChainOffsetPlan, distance: number): Vector3[] {
    if (plan.curved) {
        // Inside the feasible range every corner exists; outside it, the
        // first-order corner stands in (the caller has refused already).
        return curvedCorners(plan, plan.curved, distance)
            ?? plan.points.map((p, i) => p.clone().addScaledVector(plan.rates[i], distance));
    }
    if (plan.trim) {
        const phases = distance >= 0 ? plan.trim.ahead : plan.trim.behind;
        let phase = phases[0];
        for (const p of phases) if (Math.abs(p.t0) <= Math.abs(distance)) phase = p;
        return phase.start.map((p, i) => p.clone().addScaledVector(phase.rates[i], distance - phase.t0));
    }
    return plan.points.map((p, i) => p.clone().addScaledVector(plan.rates[i], distance));
}

/**
 * The copy of each arc piece at `distance` (`null` for a straight piece):
 * the concentric arc, with `t = 0` at the copy of the piece's first corner
 * and `t = 1` at the copy of its second. `null` entries throughout for a
 * chain of straight edges.
 * @internal
 */
export function edgeChainOffsetArcs(plan: EdgeChainOffsetPlan, distance: number): (ArcCurve | null)[] {
    const pieces = plan.points.length - 1;
    if (!plan.curved) return new Array<ArcCurve | null>(pieces).fill(null);
    const corners = edgeChainOffsetPositions(plan, distance);
    return plan.curved.arcs.map((a, i) => (a ? copyArc(a, distance, corners[i], corners[i + 1]) : null));
}

/**
 * The copy at `distance` as one polyline, its arcs sampled (for a chain of
 * straight edges, exactly its corners).
 * @internal
 */
export function edgeChainOffsetPolyline(plan: EdgeChainOffsetPlan, distance: number): Vector3[] {
    const corners = edgeChainOffsetPositions(plan, distance);
    if (!plan.curved) return corners;
    const arcs = edgeChainOffsetArcs(plan, distance);
    const out: Vector3[] = [corners[0]];
    arcs.forEach((arc, i) => {
        if (arc) out.push(...sampleArc(arc).slice(1, -1));
        out.push(corners[i + 1]);
    });
    return out;
}

/**
 * The signed distance at which piece `i`'s offset passes through the
 * point `p` (in the plane): for a straight piece the distance square to
 * its line, for an arc the change in radius, each positive to the left
 * of the chain. The difference of two such readings is an offset measured
 * as the polyline measures it.
 * @internal
 */
export function edgeChainOffsetDistanceTo(plan: EdgeChainOffsetPlan, i: number, p: Vector3): number {
    const arc = plan.curved?.arcs[i];
    if (!arc) return plan.sides[i].dot(p) - plan.sides[i].dot(plan.points[i]);
    const r = inPlane(p.clone().sub(arc.center), plan.normal).length();
    return -arc.sigma * (r - arc.radius);
}

/**
 * The unit in-plane direction a positive distance moves piece `i` at the
 * point of it nearest `p` — square to a straight piece, radial on an arc
 * (its midpoint's when `p` is at the center).
 * @internal
 */
export function edgeChainOffsetNormalAt(plan: EdgeChainOffsetPlan, i: number, p: Vector3): Vector3 {
    const arc = plan.curved?.arcs[i];
    if (!arc) return plan.sides[i].clone();
    const radial = inPlane(p.clone().sub(arc.center), plan.normal);
    if (radial.length() <= WELD_REL * arc.radius) return plan.sides[i].clone();
    return radial.normalize().multiplyScalar(-arc.sigma);
}

/**
 * Is `distance` strictly inside the plan's feasible range?
 * @internal
 */
export function edgeChainOffsetFeasible(plan: EdgeChainOffsetPlan, distance: number): boolean {
    if (plan.max !== null && distance >= plan.max) return false;
    if (plan.min !== null && distance <= plan.min) return false;
    return true;
}

/** Do the open segments a–b and c–d cross (in the plane with normal `n`)? Touching at an end counts. */
function segmentsCross(a: Vector3, b: Vector3, c: Vector3, d: Vector3, n: Vector3): boolean {
    const side = (p: Vector3, q: Vector3, r: Vector3): number =>
        new Vector3().crossVectors(q.clone().sub(p), r.clone().sub(p)).dot(n);
    const d1 = side(c, d, a);
    const d2 = side(c, d, b);
    const d3 = side(a, b, c);
    const d4 = side(a, b, d);
    return d1 * d2 <= 0 && d3 * d4 <= 0 && (d1 !== d2 || d3 !== d4);
}

/**
 * Would the strip between the chain and its copy at `distance` cross
 * itself? The copy and the two end connectors are tested against each
 * other and against the chain, wherever they do not already share a
 * corner. (A chain that curls back within the offset distance — the two
 * arms of a narrow U — is the case.)
 * @internal
 */
export function edgeChainOffsetCrosses(plan: EdgeChainOffsetPlan, distance: number): boolean {
    if (plan.curved) return curvedCrosses(plan, plan.curved, distance);
    const copy = edgeChainOffsetPositions(plan, distance);
    const n = plan.points.length;
    // A segment of the copy trimmed away is one corner: its ends share a name.
    const names: string[] = [];
    copy.forEach((p, i) => names.push(i > 0 && p.equals(copy[i - 1]) ? names[i - 1] : `c${i}`));
    type Seg = { a: Vector3; b: Vector3; ends: readonly [string, string] };
    const segs: Seg[] = [];
    for (let i = 0; i + 1 < n; i++) {
        segs.push({ a: plan.points[i], b: plan.points[i + 1], ends: [`o${i}`, `o${i + 1}`] });
        if (names[i] !== names[i + 1]) segs.push({ a: copy[i], b: copy[i + 1], ends: [names[i], names[i + 1]] });
    }
    segs.push({ a: plan.points[0], b: copy[0], ends: ['o0', names[0]] });
    segs.push({ a: plan.points[n - 1], b: copy[n - 1], ends: [`o${n - 1}`, names[n - 1]] });
    for (let i = 0; i < segs.length; i++) {
        for (let j = i + 1; j < segs.length; j++) {
            const s = segs[i];
            const t = segs[j];
            if (s.ends.some((e) => t.ends.includes(e))) continue;
            if (segmentsCross(s.a, s.b, t.a, t.b, plan.normal)) return true;
        }
    }
    return false;
}

// ─── Chains with arcs ────────────────────────────────────────────────

/** Corners whose two pieces' left normals agree this closely are tangent. */
const TANGENT_DOT = 1 - CHAIN_TANGENT_DOT_GAP;

/**
 * A meeting of two offset pieces that misses by less than this (relative
 * to the radius squared: a point ≈ 3e-5·R off the circle) is a touch.
 */
const TOUCH_REL = CHAIN_TOUCH_REL;

/** Samples per radian when an arc is laid out as a polyline. */
const SAMPLES_PER_RADIAN = 64 / Math.PI;

/** A plan before its feasible range is known. */
type PlanBody = Omit<EdgeChainOffsetPlan, 'min' | 'max'>;

/** The part of `v` in the plane with unit normal `n` (mutates `v`). */
function inPlane(v: Vector3, n: Vector3): Vector3 {
    return v.addScaledVector(n, -v.dot(n));
}

/** `θ` brought into (0, 2π] (`rot > 0`) or [−2π, 0) (`rot < 0`). */
function wrapSweep(theta: number, rot: 1 | -1): number {
    const tau = 2 * Math.PI;
    let t = theta % tau;
    if (rot > 0) { if (t <= 0) t += tau; } else if (t >= 0) t -= tau;
    return t;
}

/** The arc piece's left normal at the point `p` on it. */
function arcLeftAt(arc: ChainArc, p: Vector3, n: Vector3): Vector3 {
    return inPlane(p.clone().sub(arc.center), n).normalize().multiplyScalar(-arc.sigma);
}

function planCurved(
    points: readonly Vector3[],
    planeNormal: Vector3,
    arcsIn: readonly (ArcCurve | null)[],
): EdgeChainOffsetPlan {
    const normal = planeNormal.clone().normalize();
    const pieces = points.length - 1;
    const scale = points.reduce((m, p) => Math.max(m, p.distanceTo(points[0])), 0);
    const arcs: (ChainArc | null)[] = [];
    const dirs: Vector3[] = [];
    const sides: Vector3[] = [];
    const leftStart: Vector3[] = [];
    const leftEnd: Vector3[] = [];
    for (let i = 0; i < pieces; i++) {
        const p = points[i];
        const q = points[i + 1];
        const chord = q.distanceTo(p);
        if (!(chord > 0)) {
            throw new PlaneResolveRejection('unsupported-face', 'an edge of the chain has no length.');
        }
        const curve = arcsIn[i] ?? null;
        if (!curve) {
            const d = q.clone().sub(p).divideScalar(chord);
            if (Math.abs(d.dot(normal)) * chord > TOLERANCES.facePlanarity) {
                throw new PlaneResolveRejection('unsupported-face', 'the chain does not lie in one plane.');
            }
            const side = new Vector3().crossVectors(normal, d).normalize();
            arcs.push(null);
            dirs.push(d);
            sides.push(side);
            leftStart.push(side);
            leftEnd.push(side);
            continue;
        }
        // An arc in the plane: its axis is the plane normal, its center
        // lies in the plane, and it runs between its two corners.
        const along = curve.normal.dot(normal);
        const tol = LINEAR_REL * Math.max(1, curve.radius, scale);
        if (1 - Math.abs(along) > PARAM_RESOLUTION || Math.abs(curve.center.clone().sub(points[0]).dot(normal)) > tol) {
            throw new PlaneResolveRejection('unsupported-face', 'an arc of the chain does not lie in the chain\'s plane.');
        }
        const start = pointOnArc(curve, 0);
        const end = pointOnArc(curve, 1);
        let forward: boolean;
        if (start.distanceTo(p) <= tol && end.distanceTo(q) <= tol) forward = true;
        else if (start.distanceTo(q) <= tol && end.distanceTo(p) <= tol) forward = false;
        else throw new PlaneResolveRejection('unsupported-face', 'an arc of the chain does not run between its corners.');
        const sweep = Math.abs(curve.sweepAngle);
        if (!(sweep > 0) || sweep >= 2 * Math.PI) {
            throw new PlaneResolveRejection('unsupported-face', 'an arc of the chain is a full circle.');
        }
        const rot: 1 | -1 = (Math.sign(curve.sweepAngle) || 1) * (forward ? 1 : -1) > 0 ? 1 : -1;
        const sigma: 1 | -1 = rot * along > 0 ? 1 : -1;
        const own: ArcCurve = {
            ...curve,
            center: curve.center.clone(),
            normal: curve.normal.clone(),
            refAxis: curve.refAxis.clone(),
        };
        const arc: ChainArc = { curve: own, center: curve.center.clone(), radius: curve.radius, sigma, rot, sweep };
        arcs.push(arc);
        dirs.push(new Vector3());
        sides.push(arcLeftAt(arc, pointOnArc(curve, 0.5), normal));
        leftStart.push(arcLeftAt(arc, p, normal));
        leftEnd.push(arcLeftAt(arc, q, normal));
    }

    const held: PlaneRate = { normal, rate: 0 };
    const tangent: boolean[] = points.map(() => false);
    const rates: Vector3[] = points.map((_, k) => {
        if (k === 0) return leftStart[0].clone();
        if (k === pieces) return leftEnd[pieces - 1].clone();
        const a = leftEnd[k - 1];
        const b = leftStart[k];
        if (a.dot(b) > TANGENT_DOT) {
            tangent[k] = true;
            return a.clone();
        }
        const solved = solvePlaneVertex([held, { normal: a, rate: 1 }, { normal: b, rate: 1 }]);
        if (!solved.ok) {
            throw new PlaneResolveRejection(
                solved.reason,
                solved.reason === 'coplanar-neighbor'
                    ? 'the chain doubles back on itself at a corner.'
                    : 'two edges of the chain are too nearly in line, in opposite directions, to miter.',
            );
        }
        return solved.rate;
    });

    const curved: CurvedChainData = { arcs, leftStart, leftEnd, dirs, tangent };
    const body: PlanBody = { points: points.map((p) => p.clone()), rates, sides, normal, curved };
    const reach = Math.max(scale, ...arcs.map((a) => (a ? a.radius : 0)));
    return { ...body, min: curvedLimit(body, reach, -1), max: curvedLimit(body, reach, 1) };
}

/**
 * The corners of the copy at `distance`, or `null` where two offset pieces
 * no longer meet or an arc's copy has no radius left.
 */
function curvedCorners(plan: PlanBody, c: CurvedChainData, distance: number): Vector3[] | null {
    const n = plan.normal;
    const pts = plan.points;
    const last = pts.length - 1;
    for (const a of c.arcs) {
        if (a && !(a.radius - a.sigma * distance > 0)) return null;
    }
    const out: Vector3[] = [];
    for (let k = 0; k <= last; k++) {
        const p = pts[k];
        if (k === 0) { out.push(p.clone().addScaledVector(c.leftStart[0], distance)); continue; }
        if (k === last) { out.push(p.clone().addScaledVector(c.leftEnd[last - 1], distance)); continue; }
        if (c.tangent[k]) { out.push(p.clone().addScaledVector(c.leftEnd[k - 1], distance)); continue; }
        // Line ∩ line is exactly the first-order miter.
        const predicted = p.clone().addScaledVector(plan.rates[k], distance);
        const A = c.arcs[k - 1];
        const B = c.arcs[k];
        if (!A && !B) { out.push(predicted); continue; }
        let hits: Vector3[];
        if (A && B) {
            hits = circleCircle(A.center, A.radius - A.sigma * distance, B.center, B.radius - B.sigma * distance, n);
        } else {
            const arc = (A ?? B)!;
            const li = A ? k : k - 1;
            const origin = pts[li].clone().addScaledVector(c.leftStart[li], distance);
            hits = lineCircle(origin, c.dirs[li], arc.center, arc.radius - arc.sigma * distance, n);
        }
        if (hits.length === 0) return null;
        hits.sort((x, y) => x.distanceToSquared(predicted) - y.distanceToSquared(predicted));
        out.push(hits[0]);
    }
    return out;
}

/**
 * Where the line through `o` along unit `u` meets the circle (in the
 * plane), each point put exactly on the circle so a copy arc ends on it.
 */
function lineCircle(o: Vector3, u: Vector3, center: Vector3, R: number, n: Vector3): Vector3[] {
    const w = inPlane(o.clone().sub(center), n);
    const b = u.dot(w);
    let disc = b * b - (w.lengthSq() - R * R);
    if (disc < 0) {
        if (disc < -TOUCH_REL * R * R) return [];
        disc = 0;
    }
    const s = Math.sqrt(disc);
    const onCircle = (t: number) => {
        const q = o.clone().addScaledVector(u, t);
        return center.clone().add(inPlane(q.sub(center), n).setLength(R));
    };
    return s === 0 ? [onCircle(-b)] : [onCircle(-b - s), onCircle(-b + s)];
}

/** Where two circles of one plane meet. */
function circleCircle(c1: Vector3, r1: number, c2: Vector3, r2: number, n: Vector3): Vector3[] {
    const dv = inPlane(c2.clone().sub(c1), n);
    const D = dv.length();
    if (!(D > UNIT_ZERO * Math.max(r1, r2))) return [];
    const a = (r1 * r1 - r2 * r2 + D * D) / (2 * D);
    let h2 = r1 * r1 - a * a;
    if (h2 < 0) {
        if (h2 < -TOUCH_REL * r1 * r1) return [];
        h2 = 0;
    }
    const ex = dv.clone().divideScalar(D);
    const ey = new Vector3().crossVectors(n, ex);
    const base = c1.clone().addScaledVector(ex, a);
    const h = Math.sqrt(h2);
    return h === 0 ? [base] : [base.clone().addScaledVector(ey, h), base.clone().addScaledVector(ey, -h)];
}

/** The concentric copy of `arc` at `distance`, from `q0` (t = 0) to `q1` (t = 1). */
function copyArc(arc: ChainArc, distance: number, q0: Vector3, q1: Vector3): ArcCurve {
    const a0 = pointToArcAngle(arc.curve, q0);
    const a1 = pointToArcAngle(arc.curve, q1);
    return {
        ...arc.curve,
        center: arc.curve.center.clone(),
        normal: arc.curve.normal.clone(),
        refAxis: arc.curve.refAxis.clone(),
        radius: arc.radius - arc.sigma * distance,
        startAngle: a0,
        sweepAngle: wrapSweep(a1 - a0, arc.rot),
    };
}

/** An arc's points, `t = 0` to `t = 1`. */
function sampleArc(arc: ArcCurve): Vector3[] {
    const count = Math.max(2, Math.ceil(Math.abs(arc.sweepAngle) * SAMPLES_PER_RADIAN));
    const out: Vector3[] = [];
    for (let j = 0; j <= count; j++) out.push(pointOnArc(arc, j / count));
    return out;
}

/** Is the copy at `distance` well formed: every corner, no piece reversed or shrunk to nothing? */
function curvedValid(plan: PlanBody, c: CurvedChainData, distance: number): boolean {
    const corners = curvedCorners(plan, c, distance);
    if (!corners) return false;
    const collapse = TOLERANCES.planeResolveCollapse;
    for (let i = 0; i + 1 < corners.length; i++) {
        const arc = c.arcs[i];
        if (!arc) {
            const length = plan.points[i + 1].distanceTo(plan.points[i]);
            if (corners[i + 1].clone().sub(corners[i]).dot(c.dirs[i]) <= collapse * length) return false;
            continue;
        }
        if (!(arc.radius - arc.sigma * distance > collapse * arc.radius)) return false;
        const sweep = Math.abs(copyArc(arc, distance, corners[i], corners[i + 1]).sweepAngle);
        if (!(sweep > collapse * arc.sweep) || Math.abs(sweep - arc.sweep) >= Math.PI) return false;
    }
    return true;
}

/**
 * The nearest distance on side `sign` where the copy stops being well
 * formed, or `null` within `64 × reach`: a scan (fine near zero, then in
 * steps of `reach / 64`), then a bisection.
 */
function curvedLimit(plan: PlanBody, reach: number, sign: 1 | -1): number | null {
    const c = plan.curved!;
    const step = reach / 64;
    const probes: number[] = [];
    for (let t = reach * RESOLUTION_REL; t < step; t *= 2) probes.push(t);
    for (let k = 1; k <= 64 * 64; k++) probes.push(k * step);
    let good = 0;
    for (const t of probes) {
        if (curvedValid(plan, c, sign * t)) { good = t; continue; }
        let bad = t;
        for (let it = 0; it < 60 && bad - good > UNIT_ZERO * reach; it++) {
            const mid = 0.5 * (good + bad);
            if (curvedValid(plan, c, sign * mid)) good = mid; else bad = mid;
        }
        return sign * bad;
    }
    return null;
}

/** {@link edgeChainOffsetCrosses} for a chain with arcs: its pieces laid out as polylines. */
function curvedCrosses(plan: EdgeChainOffsetPlan, c: CurvedChainData, distance: number): boolean {
    const copy = edgeChainOffsetPositions(plan, distance);
    const copyArcs = edgeChainOffsetArcs(plan, distance);
    const last = plan.points.length - 1;
    type Seg = { a: Vector3; b: Vector3; ends: readonly [string, string]; piece: number; copy: boolean };
    const segs: Seg[] = [];
    const lay = (pts: Vector3[], first: string, end: string, prefix: string, piece: number, isCopy: boolean) => {
        for (let j = 0; j + 1 < pts.length; j++) {
            const ka = j === 0 ? first : `${prefix}.${j}`;
            const kb = j + 1 === pts.length - 1 ? end : `${prefix}.${j + 1}`;
            segs.push({ a: pts[j], b: pts[j + 1], ends: [ka, kb], piece, copy: isCopy });
        }
    };
    for (let i = 0; i < last; i++) {
        const arc = c.arcs[i];
        let orig = [plan.points[i], plan.points[i + 1]];
        if (arc) {
            const s = sampleArc(arc.curve);
            orig = s[0].distanceToSquared(plan.points[i]) <= s[s.length - 1].distanceToSquared(plan.points[i]) ? s : s.reverse();
            orig[0] = plan.points[i];
            orig[orig.length - 1] = plan.points[i + 1];
        }
        lay(orig, `o${i}`, `o${i + 1}`, `o${i}`, i, false);
        const arcCopy = copyArcs[i];
        let cp = [copy[i], copy[i + 1]];
        if (arcCopy) {
            cp = sampleArc(arcCopy);
            cp[0] = copy[i];
            cp[cp.length - 1] = copy[i + 1];
        }
        lay(cp, `c${i}`, `c${i + 1}`, `c${i}`, i, true);
    }
    segs.push({ a: plan.points[0], b: copy[0], ends: ['o0', 'c0'], piece: -1, copy: false });
    segs.push({ a: plan.points[last], b: copy[last], ends: [`o${last}`, `c${last}`], piece: -2, copy: false });
    for (let i = 0; i < segs.length; i++) {
        for (let j = i + 1; j < segs.length; j++) {
            const s = segs[i];
            const t = segs[j];
            // An arc never crosses itself, nor its own concentric copy.
            if (s.piece === t.piece && s.piece >= 0 && (s.copy === t.copy || c.arcs[s.piece])) continue;
            if (s.ends.some((e) => t.ends.includes(e))) continue;
            if (segmentsCross(s.a, s.b, t.a, t.b, plan.normal)) return true;
        }
    }
    return false;
}
