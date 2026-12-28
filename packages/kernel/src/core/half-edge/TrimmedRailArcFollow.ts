/**
 * ADR-106 Phase 5 — an arc a curved neighbor of an offset `trimmed-rail`
 * face shares with a flat face, ending at a corner the offset moves. The
 * corner slides along that arc's circle (the neighbor meets the plane
 * there), so the arc keeps its circle and its other end and is re-ended
 * at the corner's new place.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { ArcCurve } from './EdgeCurve';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import { pointOnArc } from '../math/ArcMath';
import { collectVertexRing } from './VertexRingWalk';
import * as libm from '../math/fdlibm';

/**
 * An arc ending at a moving corner: which end of its curve (`t = 1`, or `t = 0`) the corner is.
 * @internal
 */
export interface ArcFollower {
    h: HalfEdge;
    base: ArcCurve;
    atEnd: boolean;
}

/**
 * The arcs at `v`, between `neighbor` (a curved face) and a flat face,
 * other than the moved face's own edges.
 * @internal
 */
export function arcFollowersAt(v: Vertex, neighbor: Face, moved: Face, bound: number): ArcFollower[] {
    const out: ArcFollower[] = [];
    let ring: HalfEdge[];
    try { ring = collectVertexRing(v, bound, 'arcFollowersAt'); } catch { return out; }
    for (const out_ of ring) {
        const h = out_.twin!;
        const c = h.curve;
        const faces = [h.face, out_.face];
        if (c.type !== 'arc' || faces.includes(moved) || !faces.includes(neighbor)) continue;
        if (!faces.some((f) => f?.surface.kind === 'planar')) continue;
        const atEnd = pointOnArc(c, 1).distanceToSquared(v.position) < pointOnArc(c, 0).distanceToSquared(v.position);
        out.push({ h, base: { ...c, center: c.center.clone(), normal: c.normal.clone(), refAxis: c.refAxis.clone() }, atEnd });
    }
    return out;
}

/**
 * `f`'s arc re-ended at `p` (on its circle, within `tol`), the same way
 * round; `null` when `p` is off the circle.
 * @internal
 */
export function followArc(f: ArcFollower, p: Vector3, tol: number): ArcCurve | null {
    const c = f.base;
    const r = p.clone().sub(c.center);
    if (Math.abs(r.dot(c.normal)) > tol || Math.abs(r.length() - c.radius) > tol) return null;
    const binormal = c.normal.clone().cross(c.refAxis);
    const theta = libm.atan2(r.dot(binormal), r.dot(c.refAxis));
    // The angle of `p` nearest the old end it replaces.
    const near = (old: number): number => theta + 2 * Math.PI * Math.round((old - theta) / (2 * Math.PI));
    const next: ArcCurve = f.atEnd
        ? { ...c, sweepAngle: near(c.startAngle + c.sweepAngle) - c.startAngle }
        : { ...c, startAngle: near(c.startAngle), sweepAngle: c.startAngle + c.sweepAngle - near(c.startAngle) };
    if (Math.sign(next.sweepAngle) !== Math.sign(c.sweepAngle)) return null;
    return pointOnArc(next, f.atEnd ? 1 : 0).distanceTo(p) <= tol ? next : null;
}
