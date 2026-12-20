/**
 * After the solid imprint's cuts (ADR-118 step 3), each Bézier edge's end
 * control points put on its vertices. A cut places a vertex where curves
 * meet, read in floating point; a Bézier the cut ended there may stop a
 * few rounding steps away from it, past the band rule 31 allows an exact
 * curve end (ABC 0007 00075319: a cubic 2.9e-12 and 8.5e-12 from its
 * vertices, against bands of 2.9e-12 and 5e-12, so the push was refused
 * as `imprint:invalid`). An end within the imprint's tolerance of its
 * vertex is moved onto it: the curve moves no farther than that near its
 * end, and the vertex, which other edges share, stays where it is.
 *
 * @module
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { curveEndTolerance } from './CurveEndChecks';

/**
 * Put each Bézier edge's end controls on its vertices where they are off
 * them by more than rule 31's band and at most `tol`; the seams (`skip`,
 * put on their vertices with their partners' bands) are left. Twins share
 * one curve, which is replaced by a copy (a piece's curve may be another
 * operand's too). Returns how many curves were seated.
 * @internal
 */
export function seatBezierEnds(mesh: HalfEdgeMesh, tol: number, skip: ReadonlySet<HalfEdge | null> = new Set()): number {
    let seated = 0;
    const seen = new Set<unknown>();
    for (const h of mesh.halfEdges.values()) {
        const c = h.curve;
        if (!h.twin || seen.has(c) || h.vertex === h.twin.vertex || skip.has(h)) continue;
        seen.add(c);
        if (c.type !== 'bezier-cubic' && c.type !== 'rational-bezier-cubic' && c.type !== 'bezier-general' && c.type !== 'rational-bezier-general') continue;
        const n = c.controls.length - 1;
        if (n < 1) continue;
        const o = h.twin.vertex.position, d = h.vertex.position;
        // The direction rule 31 reads: forward where the curve's start is nearer the origin.
        const [ps, pe] = c.controls[0].distanceToSquared(o) <= c.controls[0].distanceToSquared(d) ? [o, d] : [d, o];
        const band = curveEndTolerance([o, d, ...c.controls] as Vector3[]);
        const gs = c.controls[0].distanceTo(ps), ge = c.controls[n].distanceTo(pe);
        if ((gs <= band && ge <= band) || gs > tol || ge > tol) continue;
        const controls = c.controls.map((p) => p.clone());
        controls[0] = ps.clone();
        controls[n] = pe.clone();
        const copy = { ...c, controls } as typeof c;
        h.curve = copy;
        h.twin.curve = copy;
        seated++;
    }
    return seated;
}
