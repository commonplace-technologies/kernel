/**
 * Edges read as seams that divide nothing. An edge of one operand is a
 * seam where it lies on the other's boundary, read at the edge's
 * tolerance. An imported edge that leaves the pushed face's outline at a
 * shallow angle lies within that tolerance of the cutter's end for a
 * stretch, and was taken for a seam as far as its next corner (ABC
 * 00062345: 6.8e-6 long at a tolerance of 8e-7); one that passes through
 * the cutter's wall at such an angle lies on it from the cut on one side
 * to the cut on the other (ABC 0007 00072399: 3.5e-7 long). The other
 * operand has no edge there.
 *
 * Seams part a solid's surface into what lies inside the other solid and
 * what lies outside, so an even number of them meet at every corner. Where
 * the partnered seams already do, a set of further edges could be seams
 * only if it too met every corner evenly, and one with no closed loop in it
 * has a corner it meets once. So none of its edges is a seam.
 *
 * Except beside a face both solids share: there the surface is parted in
 * three, inside, outside and on, and an odd number may meet. So an edge
 * that lies on the other solid without its own tolerance is a seam however
 * the count comes out (ABC 00060051: the upright edge of a hole's wall, on
 * the cutter's wall from the bottom face to the top, both shared).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { edgeHolds, tubeOf } from './ImprintTubes';
import { pairSeams, type SeamPair } from './SeamPairing';
import { vertexBand } from './TouchBand';
import { isDetachedWire } from './VertexRing';

/** Is a point on a solid's faces, `tube` past the tolerance? */
type OnFaces = (p: Vector3, tube: number) => boolean;

/** Points read along an edge between its ends. */
const ON_SAMPLES = 5;

/**
 * `lonely` (those of one operand's `seams` left without a partner) without
 * the groups of joined edges that can be no seams (the module doc): no
 * loop in the group, an even number of partnered seams at each of its
 * corners, and none of `otherLonely` (the other operand's, in `other`)
 * passing one, which would be a cut still to be made there. A group with an
 * edge known exactly, one on the other solid's faces (`on`) without the
 * help of its tolerance, or a cut (a loose wire) is kept whole.
 * @internal
 */
export function withoutUnevenSeams(
    lonely: HalfEdge[], seams: readonly HalfEdge[], other: HalfEdgeMesh, otherLonely: readonly HalfEdge[], on: OnFaces, tol: number,
): HalfEdge[] {
    if (lonely.length === 0) return lonely;
    const oneOf = (h: HalfEdge): HalfEdge => (h.id < h.twin!.id ? h : h.twin!);
    const endsOf = (h: HalfEdge): [Vertex, Vertex] => [h.vertex, h.twin!.vertex];
    const alone = new Set(lonely.map(oneOf));
    const lonelyAt = new Map<Vertex, HalfEdge[]>(), partnered = new Map<Vertex, number>();
    for (const h of alone) for (const v of endsOf(h)) lonelyAt.set(v, [...(lonelyAt.get(v) ?? []), h]);
    for (const h of new Set(seams.map(oneOf))) if (!alone.has(h)) for (const v of endsOf(h)) partnered.set(v, (partnered.get(v) ?? 0) + 1);

    const isTolerant = (h: HalfEdge): boolean => tubeOf(h) + Math.max(...endsOf(h).map((v) => vertexBand(v))) > 0;
    const liesOn = (h: HalfEdge): boolean => sampleHalfEdgeUniform(h, ON_SAMPLES + 2).slice(1, -1).every((p) => on(p, 0));
    const passes = (v: Vertex): boolean => otherLonely.some((o) => edgeHolds(other, o, v.position, tol + tubeOf(o) + vertexBand(v)));
    const gone = new Set<HalfEdge>(), seen = new Set<HalfEdge>();
    for (const seed of alone) {
        if (seen.has(seed)) continue;
        const group = new Set([seed]), corners = new Set<Vertex>();
        for (const h of group) for (const v of endsOf(h)) { corners.add(v); for (const x of lonelyAt.get(v)!) group.add(x); }
        for (const h of group) seen.add(h);
        if (group.size !== corners.size - 1) continue; // a loop in it
        if (![...group].every((h) => !isDetachedWire(h) && isTolerant(h) && !liesOn(h))) continue;
        if ([...corners].some((v) => (partnered.get(v) ?? 0) % 2 !== 0 || passes(v))) continue;
        for (const h of group) gone.add(h);
    }
    return gone.size > 0 ? lonely.filter((h) => !gone.has(oneOf(h))) : lonely;
}

/**
 * `pairSeams`, each pair with its curve (`a`'s), and the seams left without
 * a partner that could be seams ({@link withoutUnevenSeams}). `onA`, `onB`:
 * the test of a point against each solid's faces.
 * @internal
 */
export function pairEvenly(
    a: HalfEdgeMesh, seamA: readonly HalfEdge[], b: HalfEdgeMesh, seamB: readonly HalfEdge[], onA: OnFaces, onB: OnFaces, tol: number,
): { partners: Array<SeamPair & { curve: EdgeCurve }>; lonelyA: HalfEdge[]; lonelyB: HalfEdge[] } {
    const { pairs, lonelyA, lonelyB } = pairSeams(a, seamA, b, seamB, tol);
    return {
        partners: pairs.map((x) => ({ a: x.a, b: x.b, curve: x.a.curve, ends: x.ends })),
        lonelyA: withoutUnevenSeams(lonelyA, seamA, b, lonelyB, onB, tol),
        lonelyB: withoutUnevenSeams(lonelyB, seamB, a, lonelyA, onA, tol),
    };
}
