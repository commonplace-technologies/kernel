/**
 * A cut that stops in the middle of a face, continued on the face next door
 * (`SolidImprint.ts`, step 2).
 *
 * Where a face of one solid cuts across an edge of the other, it leaves one
 * of the edge's two faces and enters the other, so on the cutting face two
 * curves meet at that point, one from each. Where the second is very short
 * (the cutting face clips a corner of a freeform face, or leaves it again a
 * hair further on), the marching method's seeds step over it: they are a
 * fraction of the faces' size apart. The first curve is then a loose line on
 * the cutting face, which divides nothing, and the Boolean is refused
 * (`classify:seams-do-not-divide`; ABC-0007 00077087, a missing curve 43 um
 * long on faces 20 mm across, and 00075934, one of 10 um).
 *
 * The end of the first curve is a point of the second. So each loose end on
 * an edge is followed: the edge's other face and the cutting face are solved
 * again through that point alone (`FaceFaceCurvesOptions.through`), and the
 * curve that starts there is laid on both.
 *
 * Only where the edge passes through the cutting face: it leaves the face by
 * more than the tolerance on either side of the point. An edge that stays
 * within it to its end only touches the face (a box tilted 1e-7 against the
 * corner edge of a round wall), and a cut from there would join two solids
 * that touch.
 *
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { faceFaceCurves } from '../math/FaceIntersection';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { clipToFacesOf, imprintCurveOfFaceCurve, loopCurve, onImprintEdgeInterior, type ImprintCurve } from './Imprint';
import { imprintCurvePoint } from './ImprintCurvePoint';
import { nearestParam } from './ImprintEndBridge';
import { offFaceOf } from './ImprintTubes';
import { splitAtTouchedCorners } from './ImprintTouchSplit';
import { loopEdges } from './TangentContact';

/** Welds within which two cuts' ends are one point. */
const END_WELDS = 4;

type Curves = Map<Face, ImprintCurve[]>;

/** Is `p` a corner of `face` or on one of its edges? */
function onOutline(mesh: HalfEdgeMesh, edges: readonly HalfEdge[], p: Vector3, tol: number): boolean {
    return edges.some((h) => h.vertex.position.distanceTo(p) <= tol || onImprintEdgeInterior(mesh, h, p, tol));
}

/** Points read along an edge to either side of a loose end. */
const EDGE_SAMPLES = 8;

/** Does the edge `h` pass through `face` at `p`: farther than `tol` from it somewhere to either side? */
function passesThrough(on: HalfEdgeMesh, h: HalfEdge, mesh: HalfEdgeMesh, face: Face, p: Vector3, tol: number): boolean {
    const at = imprintCurvePoint(loopCurve(on, h), on), off = offFaceOf(mesh, face);
    if (!at || !off) return false;
    const { t } = nearestParam(at, p);
    return [0, 1].every((end) => Array.from({ length: EDGE_SAMPLES }, (_, i) => at(t + (end - t) * (i + 1) / EDGE_SAMPLES)).some((q) => (off(q) ?? 0) > tol));
}

/**
 * Lay the curves that continue the loose ends of `onA` and `onB` (each
 * face's cuts; a cut both its faces hold is one object in the two lists).
 * Returns the curves laid.
 * @internal
 */
export function continueLooseEnds(a: HalfEdgeMesh, b: HalfEdgeMesh, onA: Curves, onB: Curves, faces: ReadonlyMap<string, Face>, tol: number): Set<ImprintCurve> {
    const near = END_WELDS * tol;
    const laid = new Set<ImprintCurve>();
    for (const [mesh, on, other, onOther] of [[a, onA, b, onB], [b, onB, a, onA]] as const) {
        const holder = new Map<ImprintCurve, Face>(); // the other solid's face of each cut
        for (const [f, list] of onOther) for (const c of list) holder.set(c, f);
        for (const [face, list] of [...on]) {
            const outline = loopEdges({ mesh, face });
            // A continuation's own far end may be loose in turn: read as the list grows.
            for (let i = 0; i < list.length; i++) {
                const c = list[i], from = holder.get(c);
                if (!from || c.start.distanceTo(c.end) <= tol) continue;
                for (const p of [c.start, c.end]) {
                    if (list.some((x) => x !== c && (x.start.distanceTo(p) <= near || x.end.distanceTo(p) <= near))) continue;
                    if (onOutline(mesh, outline, p, tol)) continue;
                    const edge: HalfEdge | undefined = loopEdges({ mesh: other, face: from }).find((h) => onImprintEdgeInterior(other, h, p, tol));
                    const next: Face | null | undefined = edge?.twin?.face;
                    if (!edge || !next || next === from || !passesThrough(other, edge, mesh, face, p, tol)) continue;
                    const r = faceFaceCurves(next, face, { faces, through: { point: p, band: tol } });
                    if (r.kind !== 'intersection') continue;
                    const pair = [{ mesh: other, face: next }, { mesh, face }];
                    let left = r.curves.flatMap((fc) => {
                        const ic = imprintCurveOfFaceCurve(fc, next, face, faces);
                        return ic ? clipToFacesOf(other, ic, pair).flatMap((x) => splitAtTouchedCorners(other, x, pair, tol)) : [];
                    }).filter((q) => q.start.distanceTo(q.end) > tol);
                    // The pieces that run on from `p`, one from the other's end.
                    const reached = [p];
                    for (let grew = true; grew;) {
                        const on = left.filter((q) => reached.some((x) => x.distanceTo(q.start) <= near || x.distanceTo(q.end) <= near));
                        left = left.filter((q) => !on.includes(q));
                        grew = on.length > 0;
                        for (const q of on) {
                            reached.push(q.start, q.end);
                            list.push(q);
                            const l = onOther.get(next);
                            if (l) l.push(q); else onOther.set(next, [q]);
                            holder.set(q, next);
                            laid.add(q);
                        }
                    }
                }
            }
        }
    }
    return laid;
}
