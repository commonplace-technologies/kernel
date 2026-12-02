/**
 * ADR-101 — the ends of a plane move's feasible range that are not edge
 * or area events of its straight-edged loops (`PlaneResolve.ts` measures
 * those): an arc whose radius reaches nothing, a flat ring whose radii
 * meet, a corner whose curved path ends. Also the arcs between such
 * corners, which keep their axis and radius rate and re-read their angles
 * from their ends.
 */
import { Vector3 } from 'three';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { PlaneMoveLimit } from './PlaneResolve';
import type { PlaneMoveArc } from './PlaneResolveFrames';
import { isArc, type ArcCurve } from './EdgeCurve';
import { halfEdgesOfEdge } from './RadialRingCore';
import { pointOnArc } from '../math/ArcMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { cornerPathAt, type CornerPath } from './PlaneResolvePaths';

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
 * the range where it reaches nothing.
 * @internal
 */
export function withArcLimits(
    limits: { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null },
    arcs: readonly PlaneMoveArc[],
): { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null } {
    let { min, max } = limits;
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
    return Math.atan2(r.dot(binormal), r.dot(arc.refAxis));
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
