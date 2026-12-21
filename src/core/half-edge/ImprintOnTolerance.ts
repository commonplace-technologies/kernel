/**
 * ADR-126: a piece of an imported flat face that lies on the other solid's
 * boundary only to its own edges' tolerance (ABC 00064735: a pocket wall of
 * the host, its corners 1.2e-7 off the cutter's coplanar wall). Its sample
 * point stands off the other's face by more than the classifier's band, so
 * it reads `in` or `out`, and both of the seam's sides are kept. Stepping
 * off by twice the tolerance both ways crosses the other's boundary if the
 * piece lies on it.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import type { CoincidenceRecord } from '../bsp/CoincidenceRecord';
import { shellBoundaryTest, type SolidClassification } from './ExactSolidClassify';
import { newellNormal } from './ShortCurvedLoop';
import { onSense, type Classify } from './SolidImprintSense';

/**
 * The tolerance to which the flat piece `face` of `own`, sampled at
 * `point`, lies on `other`'s boundary: its loop's largest edge tolerance
 * when stepping that far twice either way along its normal reads `in` on
 * one side and `out` on the other; 0 otherwise (and for any face that is
 * not flat or carries no tolerance).
 * @internal
 */
export function onWithinTolerance(
    own: HalfEdgeMesh, other: HalfEdgeMesh, face: Face, point: Vector3,
    classify: (mesh: HalfEdgeMesh, p: Vector3) => SolidClassification,
): number {
    if (face.surface.kind !== 'planar') return 0;
    let slack = 0;
    for (const h of own.getFaceHalfEdges(face, 'outer')) slack = Math.max(slack, h.tol ?? 0);
    if (!(slack > 0)) return 0;
    const n = newellNormal(own.getFaceVertices(face, 'outer').map((v) => v.position));
    const len = n.length();
    if (!(len > 0) || !Number.isFinite(len)) return 0;
    n.divideScalar(len);
    const side = (q: Vector3): string | null => {
        const c = classify(other, q);
        return c.kind === 'classified' && c.side !== 'on' ? c.side : null;
    };
    const ahead = side(point.clone().addScaledVector(n, 2 * slack));
    const behind = side(point.clone().addScaledVector(n, -2 * slack));
    return ahead && behind && ahead !== behind ? slack : 0;
}

/**
 * A piece lying on the other solid's boundary to within the imprint's
 * weld everywhere, though its sample stands off it by more than the
 * classifier's band: a strip of a box's side, the plane tangent to a
 * cylinder's wall along the box's corner, between the corner and the
 * line where the wall, a micron out of true, crosses the plane 1.5e-3
 * away. The imprint cut it as coincident with the wall; the classifier
 * read it `in` or `on` by where its sample fell, which turned with the
 * frame, and the sew then found the seam beside it kept on one side
 * only in one frame (fuzz hunt fb9ff3ce53). Its sample and every corner
 * within the weld of the other's boundary, and a sense read stepping off
 * it by the weld: the weld, for the caller to read the piece `on`
 * (`classifyPiece`); 0 otherwise.
 * @internal
 */
export function onWithinWeld(
    own: HalfEdgeMesh, other: HalfEdgeMesh, face: Face,
    s: { point: Vector3; at: [number, number]; clearance: number }, classify: Classify,
): number {
    const weld = classify.weld;
    if (!weld || !(weld.tol > 0) || !weld.on(other, s.point)) return 0;
    // ADR-309 D4: a corner's answer is the coincidence record's, decided once for every piece at it.
    for (const v of own.getFaceVertices(face, 'all')) if (!(weld.vertex ? weld.vertex(other, v) : weld.on(other, v.position))) return 0;
    return onSense(own, other, face, s.point, s.at, Math.max(s.clearance, 4 * weld.tol), classify) ? weld.tol : 0;
}

/**
 * The on test at the imprint's weld `tol` against either operand, each
 * operand read once (`Classify.weld`). A shell that cannot be read is
 * never on. With the Boolean's coincidence `record`, a vertex is read
 * through it (ADR-309 D4): on where the imprint judged it on a face of
 * the other, else tested once and the answer kept.
 * @internal
 */
export function weldOnTest(tol: number, record?: CoincidenceRecord): NonNullable<Classify['weld']> {
    const held = new Map<HalfEdgeMesh, ((p: Vector3) => boolean) | null>();
    const on = (mesh: HalfEdgeMesh, p: Vector3): boolean => {
        let t = held.get(mesh);
        if (t === undefined) {
            const b = shellBoundaryTest(mesh, { tol }, true);
            t = typeof b === 'string' ? null : (q: Vector3) => b.on(q);
            held.set(mesh, t);
        }
        return t ? t(p) : false;
    };
    // A vertex is only ever asked against the other operand, so the record's answer is the vertex's own.
    return record ? { tol, on, vertex: (mesh, v) => record.isOnBoundary(v, () => on(mesh, v.position)) } : { tol, on };
}

/**
 * Whether a region of several pieces, whose sample reads `bare` alone but
 * lies on the other solid to within a tolerance, is read on it: each piece
 * read on its own (`read`). A region on the other solid is bounded by
 * seams everywhere, so each of its pieces reads `on`; where the pieces
 * read `on` and `bare` only, the imprint found no boundary there and the
 * sample's `on` is the tolerance's, not the solids' (a 0.3 mm triangle
 * within the weld of a wall it does not lie on, beside pieces of its own
 * plane read `in`; ABC 0007 73215). True otherwise, so that a refusal or
 * a third side still reaches the caller.
 * @internal
 */
export function regionReadsOn(
    region: readonly Face[], read: (f: Face) => { side?: string; kind?: string }, bare: string,
): boolean {
    let anyBare = false;
    for (const f of region) {
        const r = read(f);
        if (r.kind === 'refused' || (r.side !== 'on' && r.side !== bare)) return true;
        anyBare ||= r.side === bare;
    }
    return !anyBare;
}
