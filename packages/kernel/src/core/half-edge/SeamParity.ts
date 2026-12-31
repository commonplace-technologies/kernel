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
 * three, inside, outside and on, and an odd number may meet. So edges that
 * lie on the other solid without their own tolerance are kept where every
 * corner the count comes out odd at is on such a face (ABC 00060051: the
 * upright edge of a hole's wall, on the cutter's wall from the bottom face
 * to the top, both shared).
 *
 * Nor is a stub no longer than its band that hangs from a corner no
 * partnered seam meets dropped: it is one corner solved twice (a rod's
 * circle through a half-cylinder's corner, 7e-7 apart, fuzz hunt
 * fb9ff3ce53), and the stub contraction joins the two.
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

/**
 * What a point is read against: whether it is on a solid's faces, `tube`
 * past the tolerance, and how far it is from the surface of each face the
 * two solids share.
 * @internal
 */
export interface SeamReach { on: (p: Vector3, tube: number) => boolean; shared: ReadonlyArray<(p: Vector3) => number | null> }

/** Points read along an edge between its ends. */
const ON_SAMPLES = 5;

/**
 * `lonely` (those of one operand's `seams` left without a partner) without
 * the groups of joined edges that can be no seams (the module doc): no
 * loop in the group, an even number of partnered seams at each of its
 * corners, and none of `otherLonely` (the other operand's, in `other`)
 * passing one, which would be a cut still to be made there. A group with an
 * edge known exactly, one that lies on the other solid between shared
 * faces, or a cut (a loose wire) is kept whole.
 * @internal
 */
export function withoutUnevenSeams(
    lonely: HalfEdge[], seams: readonly HalfEdge[], other: HalfEdgeMesh, otherLonely: readonly HalfEdge[], { on, shared }: SeamReach, tol: number,
): HalfEdge[] {
    if (lonely.length === 0) return lonely;
    const oneOf = (h: HalfEdge): HalfEdge => (h.id < h.twin!.id ? h : h.twin!);
    const endsOf = (h: HalfEdge): [Vertex, Vertex] => [h.vertex, h.twin!.vertex];
    const alone = new Set(lonely.map(oneOf));
    const lonelyAt = new Map<Vertex, HalfEdge[]>(), partnered = new Map<Vertex, number>();
    for (const h of alone) for (const v of endsOf(h)) lonelyAt.set(v, [...(lonelyAt.get(v) ?? []), h]);
    for (const h of new Set(seams.map(oneOf))) if (!alone.has(h)) for (const v of endsOf(h)) partnered.set(v, (partnered.get(v) ?? 0) + 1);

    const isStub = (h: HalfEdge): boolean => h.vertex.position.distanceTo(h.twin!.vertex.position) <= tol + Math.max(...endsOf(h).map((v) => vertexBand(v)));
    const isTolerant = (h: HalfEdge): boolean => tubeOf(h) + Math.max(...endsOf(h).map((v) => vertexBand(v))) > 0;
    const liesOn = (h: HalfEdge): boolean => sampleHalfEdgeUniform(h, ON_SAMPLES + 2).slice(1, -1).every((p) => on(p, 0));
    const isShared = (v: Vertex): boolean => shared.some((off) => (off(v.position) ?? Infinity) <= tol + vertexBand(v));
    const passes = (v: Vertex): boolean => otherLonely.some((o) => edgeHolds(other, o, v.position, tol + tubeOf(o) + vertexBand(v)));
    const gone = new Set<HalfEdge>(), seen = new Set<HalfEdge>();
    for (const seed of alone) {
        if (seen.has(seed)) continue;
        const group = new Set([seed]), corners = new Set<Vertex>();
        for (const h of group) for (const v of endsOf(h)) { corners.add(v); for (const x of lonelyAt.get(v)!) group.add(x); }
        for (const h of group) seen.add(h);
        if (group.size !== corners.size - 1) continue; // a loop in it
        if (![...group].every((h) => !isDetachedWire(h) && isTolerant(h))) continue;
        // A stub no longer than its band, hanging from a corner no partnered seam meets: one corner solved twice, which
        // the stub contraction joins (`contractSeamStubs`); dropped here, it was left as an edge of no length.
        if ([...group].some((h) => isStub(h) && endsOf(h).some((v) => !partnered.has(v)))) continue;
        const odd = [...corners].filter((v) => [...group].filter((h) => endsOf(h).includes(v)).length % 2 !== 0);
        if ([...group].every(liesOn) && odd.every((v) => partnered.has(v) && isShared(v))) continue;
        if ([...corners].some((v) => (partnered.get(v) ?? 0) % 2 !== 0 || passes(v))) continue;
        for (const h of group) gone.add(h);
    }
    return gone.size > 0 ? lonely.filter((h) => !gone.has(oneOf(h))) : lonely;
}

/**
 * The pairs that divide nothing though both operands have the edge: a run of
 * them, end to end, from one corner an odd number of pairs meet at to
 * another, neither on a shared face. Without it both counts are even, and no
 * other run between the two is as good: it is where an edge of one solid only
 * grazes the other between two cuts that end at it (ABC 0007 00072399: an
 * upright edge of the cutter 2.3e-5 long, a tip of the cut at either end).
 */
function grazingPairs(pairs: readonly SeamPair[], toA: SeamReach, toB: SeamReach, tol: number): Set<SeamPair> {
    const ends = (h: HalfEdge): [Vertex, Vertex] => [h.vertex, h.twin!.vertex];
    const at = new Map<Vertex, SeamPair[]>();
    for (const p of pairs) for (const h of [p.a, p.b]) for (const v of ends(h)) at.set(v, [...(at.get(v) ?? []), p]);
    const isShared = (v: Vertex): boolean => [...toA.shared, ...toB.shared].some((off) => (off(v.position) ?? Infinity) <= tol + vertexBand(v));
    const isOdd = (v: Vertex): boolean => at.get(v)!.length % 2 !== 0;
    /** The run of pairs from `v`, first `p`, through corners two pairs meet at, as far as one of another count. */
    const runFrom = (v: Vertex, p: SeamPair): { run: SeamPair[]; end: Vertex } => {
        const run: SeamPair[] = [];
        let end = v;
        for (let next: SeamPair | undefined = p; next; next = at.get(end)!.length === 2 ? at.get(end)!.find((x) => !run.includes(x)) : undefined) {
            run.push(next);
            end = ends(next.a).find((x) => x !== end) ?? end;
        }
        return { run, end };
    };
    const graze = new Set<SeamPair>();
    for (const v of new Set(pairs.flatMap((p) => ends(p.a)))) {
        const meeting = at.get(v)!;
        if (!isOdd(v) || meeting.length < 3 || isShared(v)) continue;
        const runs = meeting.map((p) => runFrom(v, p)).filter(({ end }) => end !== v && isOdd(end) && at.get(end)!.length >= 3 && !isShared(end));
        if (runs.length !== 1) continue;
        // On B too the run ends at two such corners.
        if ([runs[0].run[0], runs[0].run[runs[0].run.length - 1]].every((p) => ends(p.b).some(isOdd))) for (const p of runs[0].run) graze.add(p);
    }
    return graze;
}

/**
 * `pairSeams`, each pair with its curve (`a`'s), and the seams left without
 * a partner that could be seams ({@link withoutUnevenSeams}). `toA`, `toB`:
 * what a point is read against on each solid. `grazing`: without those that
 * divide nothing ({@link grazingPairs}), once no other way is left to match
 * every seam.
 * @internal
 */
export function pairEvenly(
    a: HalfEdgeMesh, seamA: readonly HalfEdge[], b: HalfEdgeMesh, seamB: readonly HalfEdge[], toA: SeamReach, toB: SeamReach, tol: number, grazing = false,
): { partners: Array<SeamPair & { curve: EdgeCurve }>; lonelyA: HalfEdge[]; lonelyB: HalfEdge[] } {
    const { pairs: all, lonelyA, lonelyB } = pairSeams(a, seamA, b, seamB, tol);
    const graze = grazing ? grazingPairs(all, toA, toB, tol) : new Set<SeamPair>(), pairs = all.filter((p) => !graze.has(p));
    if (graze.size > 0) {
        const none = new Set([...graze].flatMap((p) => [p.a, p.a.twin!, p.b, p.b.twin!]));
        [seamA, seamB] = [seamA.filter((h) => !none.has(h)), seamB.filter((h) => !none.has(h))];
    }
    return {
        partners: pairs.map((x) => ({ a: x.a, b: x.b, curve: x.a.curve, ends: x.ends })),
        lonelyA: withoutUnevenSeams(lonelyA, seamA, b, lonelyB, toB, tol),
        lonelyB: withoutUnevenSeams(lonelyB, seamB, a, lonelyA, toA, tol),
    };
}
