/**
 * Rim slivers: the wall a cutter raises on an edge of the pushed face
 * crosses the face beside that edge a second time, a tolerance or so away.
 *
 * An imported face passes its edge only to the edge's tolerance. A wall
 * swept from the edge leaves it from the edge itself, so where the wall
 * and the face beside it part at a shallow angle, their surfaces cross
 * where the wall has come as far as the face stands off: the tolerance
 * over the sine of the angle from the edge. The strip between is no part
 * of either solid, but it cut a splinter from the part that the cutter's
 * walls met end on, with no edge of the part under them, and the push was
 * refused (ABC 00065233: 28 such crossings, up to 1.3e-5 from edges of
 * tolerance up to 9.2e-6).
 *
 * Such a crossing is the edge, read at its tolerance, and both solids have
 * the edge: it is dropped. The test is the strip, not the crossing's
 * distance, as that grows without bound with the shallowness: every point
 * between the edge and the crossing, on the wall, lies on the face beside
 * the edge to the edge's tolerance. A wall that crosses the face again
 * further on leaves it by more in between, and is cut there.
 * @internal
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import type { ImprintCurve } from './Imprint';
import { imprintCurveSamples } from './ImprintCurvePoint';
import { nearestOnEdge, offFaceOf } from './ImprintTubes';
import { twinEdges } from './ImprintTwinFaces';
import { edgeTube } from './TouchBand';

/** Points read along a crossing, and between each and the edge. */
const CURVE_SAMPLES = 9, STRIP_SAMPLES = 4;

/**
 * Drop from `onA` and `onB` (the curves each face is to be cut by) the
 * crossings of a wall of one operand with a face of the other that are the
 * edge both stand on. Pieces are shared between the two. Not one of
 * `kept`: a cut's way to the edge, laid from its loose end
 * (`ImprintLooseEnds`). Returns how many.
 * @internal
 */
export function dropRimSlivers(
    a: HalfEdgeMesh, b: HalfEdgeMesh, onA: ReadonlyMap<Face, ImprintCurve[]>, onB: ReadonlyMap<Face, ImprintCurve[]>, tol: number, kept: ReadonlySet<ImprintCurve> = new Set(),
): number {
    let dropped = 0;
    for (const [ha, hb] of twinEdges(a, b, tol)) {
        const tube = Math.max(edgeTube(ha), edgeTube(hb));
        const la = onA.get(ha.twin!.face!), lb = onB.get(hb.twin!.face!);
        if (!(tube > 0) || !la || !lb) continue;
        const off = [offFaceOf(a, ha.twin!.face!), offFaceOf(b, hb.twin!.face!)];
        const isEdge = (ic: ImprintCurve): boolean => {
            const pts = imprintCurveSamples(ic, a, CURVE_SAMPLES, 0, 1);
            return !!pts && pts.every((p) => {
                const foot = nearestOnEdge(a, ha, p);
                if (!foot) return false;
                for (let k = 0; k <= STRIP_SAMPLES; k++) {
                    const q = foot.clone().lerp(p, k / STRIP_SAMPLES);
                    if (!off.every((d) => (d?.(q) ?? Infinity) <= tol + tube)) return false;
                }
                return true;
            });
        };
        for (const ic of la.filter((c) => lb.includes(c) && !kept.has(c) && isEdge(c))) {
            la.splice(la.indexOf(ic), 1);
            lb.splice(lb.indexOf(ic), 1);
            dropped++;
        }
    }
    return dropped;
}
