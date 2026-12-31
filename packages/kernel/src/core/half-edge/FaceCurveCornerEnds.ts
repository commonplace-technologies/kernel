/**
 * A section curve's end put on a corner of either face where the solve
 * stopped it short of that corner (`Imprint.ts`, `imprintCurveOfFaceCurve`).
 *
 * Where an edge of one face is tangent to an edge of the other at a corner
 * (a cone's rim touching the straight foot of a twisted side at the side's
 * corner), the curve the two surfaces share reaches both faces' edges only
 * at that corner, and the solve, near-singular there, stops it up to
 * √(2 · d · size) short, `d` how far the stop is from where it should be
 * (fuzz hunt fb9ff3ce53, run 110: 6.9e-3 short, 2.3e-5 off one surface in
 * one order of the operands; on both surfaces but 8e-5 above the faces'
 * feet in the other). Either way no exact edge followed: the curve had no
 * chart, or its cut ended inside the other face and divided nothing. The
 * corner, on both surfaces, is the curve's true end.
 *
 * An end is moved only when it is plainly not one: off a surface by more
 * than the chart's band, or on both but on no edge of either face (a curve
 * that is not closed ends on a face's edge).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { type RailPairValue, projectToRailPair } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { prepareRuledPair } from '../math/RuledRuledIntersection';
import { nearestPointOnArc } from '../math/ArcMath';
import type { Face, HalfEdge } from './HalfEdgeMesh';

/** Every half-edge of a face's loops. */
function loopEdges(f: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const start of [f.outerLoop, ...f.innerLoops]) {
        let h = start;
        while (h) {
            out.push(h);
            h = h.next;
            if (h === start || out.length > 1_000_000) break;
        }
    }
    return out;
}

/** How far `p` is from the edge `h` ends (its curve a line or an arc), or `null` for any other curve. */
function distanceToEdge(h: HalfEdge, p: Vector3): number | null {
    const c = h.curve;
    if (c.type === 'arc') return nearestPointOnArc(c, p).distance;
    if (c.type !== 'line') return null;
    const o = h.twin?.vertex ?? h.prev?.vertex;
    if (!o) return null;
    const a = o.position, b = h.vertex.position, ab = b.clone().sub(a);
    const t = Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), Number.MIN_VALUE)));
    return a.clone().addScaledVector(ab, t).distanceTo(p);
}

/**
 * `point` with each end that is plainly not where the curve ends moved to
 * the nearest corner of `a` or `b` that lies on both surfaces, within
 * √(2 · d · size) twice over of it; `point` itself when neither end moves.
 * @internal
 */
export function endsOnCorners(point: (s: number) => Vector3, s0: RailPairValue, s1: RailPairValue, a: Face, b: Face): (s: number) => Vector3 {
    const scale = prepareRuledPair(s0, s1).scale, tol = TOLERANCES.railSurfaceIncidenceRel * scale;
    const off = (p: Vector3) => Math.max(projectToRailPair(s0, p).dist, projectToRailPair(s1, p).dist);
    const edges = [...loopEdges(a), ...loopEdges(b)];
    const moved = [0, 1].map((s) => {
        const p = point(s);
        const gaps = edges.map((h) => distanceToEdge(h, p));
        // On an edge we cannot measure: left as it is.
        if (gaps.some((g) => g === null)) return null;
        const d = Math.max(tol, off(p), Math.min(...(gaps as number[])));
        const lens = 2 * Math.sqrt(2 * d * scale);
        let best: Vector3 | null = null;
        for (const h of edges) {
            const c = h.vertex.position;
            if (c.distanceTo(p) > 0 && c.distanceTo(p) <= lens && off(c) <= tol && (!best || c.distanceTo(p) < best.distanceTo(p))) best = c;
        }
        return best;
    });
    if (!moved[0] && !moved[1]) return point;
    return (s) => (s === 0 && moved[0] ? moved[0].clone() : s === 1 && moved[1] ? moved[1].clone() : point(s));
}
