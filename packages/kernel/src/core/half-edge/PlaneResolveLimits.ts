/**
 * ADR-101 — the ends of a plane move's feasible range that are not edge
 * or area events of its straight-edged loops (`PlaneResolve.ts` measures
 * those): an arc whose radius reaches nothing, a flat ring whose radii
 * meet, a corner whose curved path ends. Also the arcs between such
 * corners, which keep their axis and radius rate and re-read their angles
 * from their ends.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { PlaneMoveArc } from './PlaneResolveFrames';
import { isArc, type ArcCurve } from './EdgeCurve';
import { halfEdgesOfEdge } from './RadialRingCore';
import { pointOnArc } from '../math/ArcMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { cornerPathAt, type CornerPath } from './PlaneResolvePaths';
import * as libm from '../math/fdlibm';

/**
 * The end of the feasible range on one side of `t = 0`.
 * @internal
 */
export interface PlaneMoveLimit {
    /** The parameter at which the event happens. Feasible `t` lies strictly inside. */
    t: number;
    reason: 'edge-collapses' | 'face-inverts' | 'walls-meet' | 'needs-new-edge';
    faceIds: readonly string[];
    vertexIds: readonly string[];
    /**
     * The event is a corner on a curved path running round onto the far
     * end of an arc (`withArcSweepLimits`): past it the faces on that arc
     * would cross themselves. A push carves instead.
     */
    arcRunsOut?: true;
    /**
     * The event is a straight edge with a corner on a curved path
     * collapsing (`withCurvedEdgeLimits`). Past it the move is no valid
     * solid, as when the move fails validation: a push takes the same
     * fallback, not a refusal.
     */
    curvedEdge?: true;
}

/** An edge has collapsed when it is this fraction of its starting length. */
const COLLAPSED_EDGE = TOLERANCES.planeResolveCollapse;

type Limits = { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null };

/** Keep the nearer of `limit` and the current end on its side. */
function nearer(limits: Limits, limit: PlaneMoveLimit): Limits {
    const { min, max } = limits;
    if (limit.t > 0) return { min, max: !max || limit.t < max.t ? limit : max };
    return { min: !min || limit.t > min.t ? limit : min, max };
}

/**
 * Real roots of `a t² + b t + c = 0` (a linear equation when `a` vanishes).
 * @internal
 */
export function quadraticRoots(a: number, b: number, c: number): number[] {
    const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
    if (scale === 0) return [];
    // A coefficient within a few ulps of nothing, relative to the others.
    const negligible = 64 * FLOAT64_EPSILON * scale;
    if (Math.abs(a) <= negligible) {
        return Math.abs(b) <= negligible ? [] : [-c / b];
    }
    const disc = b * b - 4 * a * c;
    if (disc < 0) return [];
    const s = Math.sqrt(disc);
    // The numerically stable pair.
    const q = -0.5 * (b + (b >= 0 ? s : -s));
    const roots = [q / a];
    if (q !== 0) roots.push(c / q);
    return roots;
}


/**
 * Narrow a feasible range by the arcs: an arc whose radius shrinks ends
 * the range where it reaches nothing, and an arc with an end on a curved
 * path ends it where that end runs round onto the other one
 * (`withArcSweepLimits`).
 * @internal
 */
export function withArcLimits(
    limits: { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null },
    arcs: readonly PlaneMoveArc[],
): { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null } {
    let { min, max } = withArcSweepLimits(limits, arcs);
    for (const arc of arcs) {
        if (arc.radiusRate === 0) continue;
        const t = -arc.curve.radius * (1 - COLLAPSED_EDGE) / arc.radiusRate;
        if (!Number.isFinite(t) || t === 0) continue;
        const limit: PlaneMoveLimit = {
            t,
            reason: 'edge-collapses',
            faceIds: arc.halfEdge.face ? [arc.halfEdge.face.id] : [],
            vertexIds: [arc.halfEdge.vertex.id],
        };
        if (t > 0) { if (!max || t < max.t) max = limit; }
        else if (!min || t > min.t) min = limit;
    }
    return { min, max };
}

/**
 * Narrow a feasible range by the flat rings among `faces`: a face whose
 * hole is a full circle, bounded outside by an arc about the same center,
 * ends the range where the two radii meet. (A ring drawn without a seam
 * has no edge across it to collapse.)
 * @internal
 */
export function withRingLimits(
    mesh: HalfEdgeMesh,
    limits: { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null },
    faces: Iterable<Face>,
    arcs: readonly PlaneMoveArc[],
): { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null } {
    let { min, max } = limits;
    const planned = new Map<HalfEdge, PlaneMoveArc>();
    for (const arc of arcs) {
        for (const x of halfEdgesOfEdge(arc.halfEdge)) planned.set(x, arc); // every use (ADR-110)
    }
    for (const face of faces) {
        for (const hole of face.innerLoops) {
            if (!isArc(hole.curve) || hole.twin?.vertex !== hole.vertex) continue;
            const inner = hole.curve;
            for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
                const outer = he.curve;
                if (!isArc(outer)) continue;
                const size = Math.max(inner.radius, outer.radius);
                if (outer.center.distanceTo(inner.center) > TOLERANCES.facePlanarity * size) continue;
                const gap = outer.radius - inner.radius;
                const closing = (planned.get(he)?.radiusRate ?? 0) - (planned.get(hole)?.radiusRate ?? 0);
                if (!(gap > 0) || closing === 0) continue;
                const t = -gap * (1 - COLLAPSED_EDGE) / closing;
                if (!Number.isFinite(t) || t === 0) continue;
                const limit: PlaneMoveLimit = { t, reason: 'edge-collapses', faceIds: [face.id], vertexIds: [hole.vertex.id] };
                if (t > 0) { if (!max || t < max.t) max = limit; }
                else if (!min || t > min.t) min = limit;
            }
        }
    }
    return { min, max };
}

/**
 * Narrow a feasible range by the corners on curved paths: each path ends
 * where its line stops crossing the wall, and the corners on the two
 * sides of the flat meet there (the edge between them reaches nothing
 * when the discriminant does, as its length is proportional to the
 * discriminant's root).
 * @internal
 */
export function withPathLimits(limits: Limits, paths: ReadonlyMap<Vertex, CornerPath>): Limits {
    let out = limits;
    for (const [v, path] of paths) {
        const [d0, d1, d2] = path.discriminant;
        for (const t of quadraticRoots(d2, d1, d0 * (1 - COLLAPSED_EDGE * COLLAPSED_EDGE))) {
            if (!Number.isFinite(t) || t === 0) continue;
            out = nearer(out, { t, reason: 'edge-collapses', faceIds: [], vertexIds: [v.id] });
        }
    }
    return out;
}

/** The angle of `p` about an arc's center, in its frame. */
function angleOn(arc: ArcCurve, p: Vector3): number {
    const r = p.clone().sub(arc.center);
    const binormal = new Vector3().crossVectors(arc.normal, arc.refAxis);
    return libm.atan2(r.dot(binormal), r.dot(arc.refAxis));
}

/**
 * For an arc with an end on a curved path: where its parameter-0 and
 * parameter-1 ends are at `t`, so its angles can be re-read (`arcAt`).
 * Empty for any other arc.
 * @internal
 */
export function arcEndsAt(
    arc: ArcCurve,
    from: Vertex,
    to: Vertex,
    paths: readonly [CornerPath | undefined, CornerPath | undefined],
    rates: readonly [Vector3 | undefined, Vector3 | undefined],
): Pick<PlaneMoveArc, 'endsAt'> {
    if (!paths[0] && !paths[1]) return {};
    const p0 = pointOnArc(arc, 0);
    const fromFirst = p0.distanceToSquared(from.position) <= p0.distanceToSquared(to.position);
    const origins = [from.position.clone(), to.position.clone()] as const;
    const at = (i: 0 | 1, t: number): Vector3 => {
        const path = paths[i];
        return (path && cornerPathAt(path, t)) || origins[i].clone().addScaledVector(rates[i] ?? new Vector3(), t);
    };
    return {
        endsAt: (t) => (fromFirst ? [at(0, t), at(1, t)] : [at(1, t), at(0, t)]),
    };
}

/**
 * Re-read an arc's start and sweep from where its ends are, keeping the
 * sweep within half a turn of what it was.
 * @internal
 */
export function arcAnglesFrom(arc: ArcCurve, start: Vector3, end: Vector3): { startAngle: number; sweepAngle: number } {
    const startAngle = angleOn(arc, start);
    let sweepAngle = angleOn(arc, end) - startAngle;
    const turn = 2 * Math.PI;
    sweepAngle += turn * Math.round((arc.sweepAngle - sweepAngle) / turn);
    return { startAngle, sweepAngle };
}

/** Samples per side when looking for where an arc's sweep runs out. */
const SWEEP_SAMPLES = 64;
/** Bisection steps once the sweep's end is bracketed. */
const SWEEP_BISECTIONS = 60;

/**
 * The fraction of its planned sweep an arc with an end on a curved path
 * keeps at `t`: its angles re-read from where its ends are (`arcAt`'s
 * reading), about its center and radius at `t`.
 */
function sweepKeptAt(arc: PlaneMoveArc, t: number): number {
    const [start, end] = arc.endsAt!(t);
    const curve: ArcCurve = { ...arc.curve, center: arc.curve.center.clone().addScaledVector(arc.centerRate, t) };
    return arcAnglesFrom(curve, start, end).sweepAngle / arc.curve.sweepAngle;
}

/**
 * Narrow a feasible range by the arcs with an end on a curved path. Such
 * an end slides round the wall's axis (a ring sector's end face moved
 * square to itself: its corners slide along the round walls), and the
 * arc's other end, a corner where the wall's facets meet, stays put or
 * slides less; past the parameter where they meet, the arc would run
 * backwards and the cap beside it would cross itself (fuzz hunt bucket
 * e0f20209cb). The topology never changes in a plane move, so that is an
 * end of the range, as a straight edge shrinking to nothing is; it is
 * marked `arcRunsOut` so a push takes its carve there instead.
 *
 * The sweep is not a polynomial in `t` (the ends move on conics), so its
 * end is found by sampling each side out to the nearer of the range's
 * current end there and a bound of several radii (a corner held by a
 * plane moving at unit rate reaches any point of the arc's circle well
 * within it), then bisecting.
 * @internal
 */
function withArcSweepLimits(limits: Limits, arcs: readonly PlaneMoveArc[]): Limits {
    let out = limits;
    for (const arc of arcs) {
        if (!arc.endsAt || !(Math.abs(arc.curve.sweepAngle) > 0)) continue;
        const reach = 8 * arc.curve.radius;
        for (const side of [1, -1] as const) {
            const end = side > 0 ? out.max : out.min;
            const bound = end ? Math.min(Math.abs(end.t), reach) : reach;
            if (!(bound > 0)) continue;
            const kept = (t: number): number => sweepKeptAt(arc, t) - COLLAPSED_EDGE;
            let lo = 0;
            let past: number | null = null;
            for (let i = 1; i <= SWEEP_SAMPLES; i++) {
                const t = (side * bound * i) / SWEEP_SAMPLES;
                const k = kept(t);
                if (!Number.isFinite(k)) break;
                if (k <= 0) { past = t; break; }
                lo = t;
            }
            if (past === null) continue;
            let hi = past;
            for (let i = 0; i < SWEEP_BISECTIONS; i++) {
                const mid = (lo + hi) / 2;
                if (mid === lo || mid === hi) break;
                if (kept(mid) <= 0) hi = mid; else lo = mid;
            }
            out = nearer(out, {
                t: hi,
                reason: 'edge-collapses',
                faceIds: arc.halfEdge.face ? [arc.halfEdge.face.id] : [],
                vertexIds: [arc.halfEdge.vertex.id],
                arcRunsOut: true,
            });
        }
    }
    return out;
}

/** Samples per side when looking for where a straight edge with a corner on a curved path collapses. */
const EDGE_SAMPLES = 64;

/**
 * Narrow a feasible range by the straight edges with a corner on a curved
 * path. The closed-form edge events (`PlaneResolve.ts`) read corners that
 * move on lines and skip these, and the path's own end
 * (`withPathLimits`) only marks where its two flats' corners meet. A
 * straight edge from such a corner to one held by flat faces alone can
 * still shrink to nothing first: a pocket's flat side moved toward the
 * end face beside it slides one corner along that end and the other
 * round the pocket's curved floor, and past where they meet the side
 * runs backwards (fuzz hunt bucket b5d2da1859: the move then added a
 * wedge outside the solid). The topology never changes in a plane move,
 * so that is an end of the range.
 *
 * Read as the edge's length along its own starting direction, which
 * passes through zero where the two corners pass each other; found by
 * sampling each side out to the nearer of the range's current end there
 * and a bound of several edge or path sizes, then bisecting.
 * @internal
 */
export function withCurvedEdgeLimits(
    mesh: HalfEdgeMesh,
    limits: Limits,
    faces: Iterable<Face>,
    rateOf: (v: Vertex) => Vector3 | undefined,
    paths: ReadonlyMap<Vertex, CornerPath>,
): Limits {
    // Where a corner is at `t`: on its path (null past the path's end) or its line.
    const at = (v: Vertex) => {
        const path = paths.get(v);
        const origin = v.position.clone();
        const rate = rateOf(v) ?? new Vector3();
        return (t: number): Vector3 | null => (path ? cornerPathAt(path, t) : origin.clone().addScaledVector(rate, t));
    };
    if (paths.size === 0) return limits;
    let out = limits;
    const seen = new Set<HalfEdge>();
    for (const face of faces) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            const from = he.twin?.vertex ?? he.prev?.vertex;
            const to = he.vertex;
            if (!from || seen.has(he) || he.curve.type !== 'line') continue;
            for (const x of halfEdgesOfEdge(he)) seen.add(x);
            if (!paths.has(from) && !paths.has(to)) continue;
            const pa = at(from);
            const pb = at(to);
            const d0 = to.position.clone().sub(from.position);
            const len2 = d0.lengthSq();
            if (!(len2 > 0)) continue;
            const kept = (t: number): number => {
                const a = pa(t);
                const b = pb(t);
                return a && b ? b.sub(a).dot(d0) / len2 - COLLAPSED_EDGE : Number.NaN;
            };
            const size = Math.max(Math.sqrt(len2), ...[from, to].map((v) => paths.get(v)?.frame.radius ?? 0));
            const reach = 8 * size;
            for (const side of [1, -1] as const) {
                const end = side > 0 ? out.max : out.min;
                const bound = end ? Math.min(Math.abs(end.t), reach) : reach;
                if (!(bound > 0)) continue;
                let lo = 0;
                let past: number | null = null;
                for (let i = 1; i <= EDGE_SAMPLES; i++) {
                    const t = (side * bound * i) / EDGE_SAMPLES;
                    const k = kept(t);
                    if (!Number.isFinite(k)) break;
                    if (k <= 0) { past = t; break; }
                    lo = t;
                }
                if (past === null) continue;
                let hi = past;
                for (let i = 0; i < SWEEP_BISECTIONS; i++) {
                    const mid = (lo + hi) / 2;
                    if (mid === lo || mid === hi) break;
                    if (kept(mid) <= 0) hi = mid; else lo = mid;
                }
                out = nearer(out, { t: hi, reason: 'edge-collapses', faceIds: [face.id], vertexIds: [from.id, to.id], curvedEdge: true });
            }
        }
    }
    return out;
}
