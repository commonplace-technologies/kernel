/**
 * The exact Boolean's seam helpers (ADR-118 slice 3, step 3 "Sew"): which
 * curve a seam keeps when one half is a band's ruling ({@link seamLine}),
 * B's curve ends put on A's vertices once B's seam vertices are replaced
 * ({@link curveEndsOntoMapped}), and the closed-conic tests a closed seam
 * reads ({@link sameClosedConic}, {@link seatOnClosedRail}). Split out of
 * `ExactBoolean.ts` without change.
 * @see ADR-118
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { pointOnArc } from '../math/ArcMath';
import { arcOntoVertices } from '../half-edge/ArcOntoEnds';
import { pointOnEllipse } from '../math/EllipseMath';
import type { HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { hasRails } from '../half-edge/FaceSurface';
import { keepHalfWalkThroughCurve } from '../half-edge/SelfLoopSense';
import { vertexBand } from '../half-edge/TouchBand';

/**
 * The vertex a half-edge leaves from.
 * @internal
 */
export const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/**
 * Is the half a rail of its face (a face with rails)?
 * @internal
 */
export const isRailOf = (h: HalfEdge): boolean => {
    const f = h.face;
    if (!f || !hasRails(f.surface)) return false;
    const s = f.surface;
    return s.railA === h || s.railB === h;
};

/**
 * The two solids' edges along a seam they only touch along (both sides of
 * each kept, ADR-110 ruling 4), put on one curve, as a joined seam's
 * halves are: the join after the build (`joinCoincidentShells`) reads two
 * edges of one kind. A box's edge and a half cylinder's rim arc tangent to
 * it at a corner the two share, the cylinder a jitter of 1e-9 into the box,
 * cross the box's side at two points 3.7e-5 apart: in some frames the
 * imprint cut that stretch as a seam, a line on the box and an arc on the
 * cylinder, 7e-10 apart, and the join refused the pair, so the union was
 * refused in that frame only (fuzz hunt fb9ff3ce53). The curve kept is the
 * one a joined seam keeps: the straight one where a ruling meets it
 * ({@link seamLine}), else a rail's, else A's.
 * @internal
 */
export function touchingSeamOnOneCurve(ha: HalfEdge, hb: HalfEdge): void {
    if (ha.curve === hb.curve || !ha.twin || !hb.twin) return;
    const rail = (h: HalfEdge): boolean => isRailOf(h) || isRailOf(h.twin!);
    const curve = seamLine(ha, hb) ?? seamLine(ha.twin, hb.twin) ?? (rail(hb) && !rail(ha) ? hb.curve : ha.curve);
    for (const h of [ha, ha.twin, hb, hb.twin]) {
        keepHalfWalkThroughCurve(h, h.curve, curve);
        h.curve = curve;
    }
}

/** Points along a seam's curve {@link seamLine} reads. */
const SEAM_LINE_SAMPLES = 9;

/**
 * The straight curve of a seam whose one half is a ruling of a band (a
 * non-rail edge of a ruled face, which must be straight) and whose other
 * half is a curve that runs straight between the same two ends, within the
 * weld or the seam's tolerance: an imported patch's iso line along its
 * extrusion read as an exact `patch-intersection` rim, met by a cut wall's
 * ruling (ABC 00069438). `null` for any other seam, which keeps the curve
 * the rail rule picks.
 * @internal
 */
export function seamLine(x: HalfEdge, y: HalfEdge): EdgeCurve | null {
    const line = x.curve.type === 'line' && isRulingOf(x) ? x : y.curve.type === 'line' && isRulingOf(y) ? y : null;
    if (!line) return null;
    const other = line === x ? y : x;
    if (other.curve.type === 'line') return null;
    const a = originOf(line).position, b = line.vertex.position;
    const ab = b.clone().sub(a);
    const len2 = ab.lengthSq();
    if (!(len2 > 0)) return null;
    const band = Math.max(activeWeldTolerance(), x.tol ?? 0, y.tol ?? 0);
    const q = new Vector3();
    for (const p of sampleHalfEdgeUniform(other, SEAM_LINE_SAMPLES)) {
        const t = Math.min(1, Math.max(0, q.copy(p).sub(a).dot(ab) / len2));
        if (!(q.copy(a).addScaledVector(ab, t).distanceTo(p) <= band)) return null;
    }
    return line.curve;
}

/** Is the half a ruling of a band: on a face with rails, and not one of them? */
const isRulingOf = (h: HalfEdge): boolean => !!h.face && hasRails(h.face.surface) && !isRailOf(h);

/**
 * B's kept Bézier and arc edges onto the vertices they end at once B's
 * seam vertices are replaced by their partners of A. A partner may stand
 * a rounding or two off B's vertex (within the imprint's band), so a
 * curve of B ending there (a cut wall's rail, its end control on B's
 * vertex; a cutter's rim arc, its plane a hair off A's face) would miss
 * its vertex by that much. Each Bézier end control within `cap` of its
 * vertex is put on it; an arc is put through both (`arcOntoVertices`,
 * which leaves it where that would move it by more than a hair: ABC 0007
 * 00073076, a rim arc 1e-10 off the plate's top its partner lies on). A
 * curve shared by two halves is replaced once.
 * @internal
 */
export function curveEndsOntoMapped(halvesOfB: readonly HalfEdge[], mapped: (v: Vertex) => Vertex, cap: number): void {
    const done = new Map<EdgeCurve, EdgeCurve>();
    for (const h of halvesOfB) {
        const c = h.curve;
        const hit = done.get(c);
        if (hit) { h.curve = hit; continue; }
        if (c.type !== 'rational-bezier-cubic' && c.type !== 'bezier-cubic' && c.type !== 'arc') continue;
        const p0 = mapped(originOf(h)).position, p1 = mapped(h.vertex).position;
        const first = c.type === 'arc' ? pointOnArc(c, 0) : c.controls[0];
        const last = c.type === 'arc' ? pointOnArc(c, 1) : c.controls[c.controls.length - 1];
        const forward = first.distanceToSquared(p0) + last.distanceToSquared(p1) <= first.distanceToSquared(p1) + last.distanceToSquared(p0);
        const [e0, e1] = forward ? [p0, p1] : [p1, p0];
        if (first.equals(e0) && last.equals(e1)) continue;
        if (first.distanceTo(e0) > cap || last.distanceTo(e1) > cap) continue;
        let out: EdgeCurve;
        if (c.type === 'arc') {
            out = arcOntoVertices(c, e0, e1);
            if (out === c) continue;
        } else {
            const controls = c.controls.map((p) => p.clone()) as [Vector3, Vector3, Vector3, Vector3];
            controls[0] = e0.clone();
            controls[controls.length - 1] = e1.clone();
            out = { ...c, controls } as EdgeCurve;
        }
        done.set(c, out);
        h.curve = out;
        if (h.twin && h.twin.curve === c) h.twin.curve = out;
    }
}

/** Points per conic `sameClosedConic` compares. */
const SAME_ARC_SAMPLES = 8;

/** A circle's or ellipse's point at `t`, `null` for any other curve. */
const conicPoint = (c: EdgeCurve, t: number): Vector3 | null =>
    c.type === 'arc' ? pointOnArc(c, t) : c.type === 'ellipse' ? pointOnEllipse(c, t) : null;

/**
 * Two closed conics through the same points from the same start, within
 * the weld, walked either way: one circle or ellipse, so each rail reads
 * the same points from either curve object. A closed band pairs its two
 * rails by the way they run round (`resolveRailBFlip`, at any start), so
 * a reversed copy serves as well as the curve itself; only a different
 * start would twist the band. A cutter's end circle laid on a host
 * wall's rail runs the other way round (ABC 00061495).
 * @internal
 */
export function sameClosedConic(c: EdgeCurve, d: EdgeCurve): boolean {
    if (c.type !== d.type || (c.type !== 'arc' && c.type !== 'ellipse')) return false;
    const tol = activeWeldTolerance();
    const along = (reversed: boolean): boolean => {
        for (let i = 0; i < SAME_ARC_SAMPLES; i++) {
            const t = i / SAME_ARC_SAMPLES;
            const p = conicPoint(c, t), q = conicPoint(d, reversed ? 1 - t : t);
            if (!p || !q || !(p.distanceTo(q) <= tol)) return false;
        }
        return true;
    };
    return along(false) || along(true);
}

/**
 * A closed seam that keeps B's curve (a rail of B's band: a cutter's end
 * circle lying on A's flat face) puts A's one vertex on that curve's
 * start. A's rim there is the imprint of B's wall cut by A's plane, so
 * its start can sit a few ulps of the model off the rail's own start
 * (3e-9 on DeepCAD 0057, whose holes are sketched on a slanted face), and
 * the kept curve would not end at the vertex (validator rule: a curve
 * ends at its vertices). Only within the weld tolerance, and only when
 * nothing else of A ends at the vertex: moving it then moves the rim and
 * nothing else.
 * @internal
 */
export function seatOnClosedRail(ca: HalfEdgeMesh, x: HalfEdge, rail: EdgeCurve): void {
    const v = x.vertex;
    const p = conicPoint(rail, 0);
    if (!p) return;
    const gap = p.distanceTo(v.position);
    if (gap === 0 || !(gap <= activeWeldTolerance())) return;
    for (const h of ca.halfEdges.values()) {
        if (h.vertex === v && h !== x && h !== x.twin) return;
    }
    v.position.copy(p);
}

/**
 * How far apart the two ends the imprint paired at a seam may stand
 * (ADR-309 D2): the imprint's band `tol` (the weld while it has none),
 * plus each end's own band (`TouchBand.vertexBand`: its tolerance and
 * trim tubes), summed as Jackson's local tolerances sum.
 * @internal
 */
export function seamEndBand(tol: number | undefined, va: Vertex, vb: Vertex): number {
    return (tol ?? activeWeldTolerance()) + vertexBand(va) + vertexBand(vb);
}

/**
 * ADR-309 D3: the sew's refusal (reason and message) for two vertices the
 * Boolean judged one point at a seam that stand apart past their band.
 * @internal
 */
export function seamContradiction(seam: string, u: Vertex, v: Vertex, gap: number): [{ stage: 'sew'; reason: 'coincidence-contradicts' }, string] {
    return [{ stage: 'sew', reason: 'coincidence-contradicts' }, `At the seam ${seam}, vertices ${u.id} and ${v.id} were judged one point, but stand ${gap} apart.`];
}

/**
 * ADR-309 D3: the sew's refusal for a class of vertices judged one point
 * that reaches past a vertex `v` judged apart from it, nearer to its member
 * `u` than the class is wide.
 * @internal
 */
export function seamReachContradiction(seam: string, u: Vertex, v: Vertex, gap: number): [{ stage: 'sew'; reason: 'coincidence-contradicts' }, string] {
    return [{ stage: 'sew', reason: 'coincidence-contradicts' }, `At the seam ${seam}, the vertices judged one point with ${u.id} reach past ${v.id}, judged apart, ${gap} from it.`];
}

/**
 * ADR-309 D1, D4: whether B's seam half runs the same way as A's, so that
 * its origin is A's origin. The imprint decided it once when it paired the
 * seam (`seamEndsAt`); a difference has since turned B inside out, which
 * turns each of its halves round. A pair the imprint did not mark (built
 * by hand) is read by the shorter sum of end gaps, as before.
 * @internal
 */
export function endsStraight(
    pr: { ends?: 'straight' | 'crossed' }, op: 'union' | 'difference' | 'intersection', a0: Vertex, a1: Vertex, b0: Vertex, b1: Vertex,
): boolean {
    if (pr.ends) return (pr.ends === 'straight') !== (op === 'difference');
    return a0.position.distanceTo(b0.position) + a1.position.distanceTo(b1.position)
        <= a0.position.distanceTo(b1.position) + a1.position.distanceTo(b0.position);
}
