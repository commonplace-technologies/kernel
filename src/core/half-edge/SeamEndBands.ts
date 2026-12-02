/**
 * Step 4b of `imprintSolids`: each charted seam (`patch-intersection`)
 * solved again with its ends on its vertices, within the band each vertex
 * has or borrows from its partner (`lendSeamTubes`). The cut put a curve
 * between two vertices before the seams were paired, when a vertex of the
 * exact solid had no band yet; its partner on the tolerant solid stands
 * off that solid's face as the imported edge it lies on does (ABC
 * 00069286: 1.5e-9 off a NURBS face where the curve crosses an edge almost
 * tangentially, so the solved end is 1e-8 along the curve from the vertex).
 * Validator rule 28 judges the seam in the same band, so this puts on the
 * vertex only an end the validator would read there.
 */
import type { HalfEdge, Vertex } from './HalfEdgeMesh';
import type { PatchIntersectionCurve, RationalBezierCubic } from './EdgeCurve';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { vertexEndBand } from './VertexBand';

interface Pair { a: HalfEdge; b: HalfEdge; curve: unknown }

/**
 * Re-solves each partner's charted seam onto its vertices; returns how
 * many it changed. `lentA`, `lentB`: the tubes each operand's vertices
 * borrow.
 * @internal
 */
export function seamEndsOntoBands(
    partners: readonly Pair[], lentA: ReadonlyMap<Vertex, number>, lentB: ReadonlyMap<Vertex, number>,
): number {
    const impl = patchIntersectionImplOrNull();
    if (!impl) return 0;
    let changed = 0;
    for (const p of partners) {
        for (const [h, lent, other] of [[p.a, lentA, p.b], [p.b, lentB, p.a]] as const) {
            const c = h.curve;
            const o = h.twin?.vertex;
            if (!o || (c.type !== 'patch-intersection' && c.type !== 'rational-bezier-cubic')) continue;
            const out = c.type === 'patch-intersection' ? ontoEnds(impl.slice, c, o, h.vertex, lent)
                : bezierOntoEnds(c, o, h.vertex, lent, other) ?? partnerBezier(c, other.curve, o, h.vertex, lent);
            if (!out) continue;
            h.curve = out;
            if (h.twin!.curve === c) h.twin!.curve = out;
            if (p.curve === c) p.curve = out;
            changed++;
        }
    }
    return changed;
}

/** The band an end of a seam may be moved onto its vertex in. */
const endBand = (v: Vertex, lent: ReadonlyMap<Vertex, number>): number =>
    Math.max(vertexEndBand(v), 2 * (lent.get(v) ?? 0) + (v.tol ?? 0));

/**
 * A Bézier seam with its end controls on its vertices, where each is off
 * by no more than the vertex's band: a copy of the other solid's edge cut
 * at a vertex the imprint solved on this solid's edge (ABC 00069438: a
 * cutter's end-cap rim imprinted on the host patch it lies on, its ends
 * 1e-12 off the host's split vertices). The curve moves by at most the
 * gap (the end control's weight share), well inside the band.
 */
function bezierOntoEnds(
    c: RationalBezierCubic, vA: Vertex, vB: Vertex, lent: ReadonlyMap<Vertex, number>, partner: HalfEdge,
): RationalBezierCubic | null {
    const first = c.controls[0], last = c.controls[3];
    const forward = first.distanceToSquared(vA.position) + last.distanceToSquared(vB.position)
        <= first.distanceToSquared(vB.position) + last.distanceToSquared(vA.position);
    const [v0, v1] = forward ? [vA, vB] : [vB, vA];
    if (first.equals(v0.position) && last.equals(v1.position)) return null;
    // The partner's vertex the sew joins this one to is as far off as the
    // pairing let it be; an end on it is that much off this one (NIST STC
    // 08 AP242-e3: the host's edge copied onto the cutter's cap, ending on
    // the host's vertex, 4.7e-11 from the cutter's own corner).
    const ends = partner.twin ? [partner.twin.vertex, partner.vertex] : [];
    const across = (v: Vertex): number => Math.min(Infinity, ...ends.map((w) => w.position.distanceTo(v.position)));
    const band = (v: Vertex): number => endBand(v, lent) + (Number.isFinite(across(v)) ? across(v) : 0);
    if (first.distanceTo(v0.position) > band(v0) || last.distanceTo(v1.position) > band(v1)) return null;
    return {
        ...c,
        controls: [v0.position.clone(), c.controls[1], c.controls[2], v1.position.clone()] as RationalBezierCubic['controls'],
    };
}

/** The ends of a cubic Bézier, matched to `vA`, `vB`: the larger of the two end gaps. */
function endGap(c: RationalBezierCubic, vA: Vertex, vB: Vertex, lent: ReadonlyMap<Vertex, number>): { off: boolean; fits: boolean } {
    const first = c.controls[0], last = c.controls[3];
    const forward = first.distanceToSquared(vA.position) + last.distanceToSquared(vB.position)
        <= first.distanceToSquared(vB.position) + last.distanceToSquared(vA.position);
    const [v0, v1] = forward ? [vA, vB] : [vB, vA];
    const g0 = first.distanceTo(v0.position), g1 = last.distanceTo(v1.position);
    return { off: g0 > endBand(v0, lent) || g1 > endBand(v1, lent), fits: g0 <= endBand(v0, lent) && g1 <= endBand(v1, lent) };
}

/**
 * The partner's Bézier, where this half's own ends lie past its vertices'
 * bands and the partner's ends on them: the two are one seam (paired by
 * `sameSeam`), cut from the same curve at a crossing the two operands
 * solved apart. Where the curve meets the cut almost tangentially, the
 * crossing slides along the curve (ABC 00060526: a cutter's straight
 * edge along a rim's flat end, the end 7e-10 along the rim from the
 * vertex solved on the host's edge). The sew keeps the partner's curve
 * for the joined edge anyway; this half takes it now, so the operand is
 * read with the curve the result will hold.
 */
function partnerBezier(c: RationalBezierCubic, other: unknown, vA: Vertex, vB: Vertex, lent: ReadonlyMap<Vertex, number>): RationalBezierCubic | null {
    const d = other as RationalBezierCubic;
    if (d === c || d.type !== 'rational-bezier-cubic' || !endGap(c, vA, vB, lent).off || !endGap(d, vA, vB, lent).fits) return null;
    return { ...d, controls: [d.controls[0].clone(), d.controls[1].clone(), d.controls[2].clone(), d.controls[3].clone()], weights: [...d.weights] as RationalBezierCubic['weights'] };
}

type Slice = NonNullable<ReturnType<typeof patchIntersectionImplOrNull>>['slice'];

function ontoEnds(
    slice: Slice, c: PatchIntersectionCurve, vA: Vertex, vB: Vertex, lent: ReadonlyMap<Vertex, number>,
): PatchIntersectionCurve | null {
    const first = c.points[0], last = c.points[c.points.length - 1];
    const forward = first.distanceToSquared(vA.position) + last.distanceToSquared(vB.position)
        <= first.distanceToSquared(vB.position) + last.distanceToSquared(vA.position);
    const [v0, v1] = forward ? [vA, vB] : [vB, vA];
    if (first.equals(v0.position) && last.equals(v1.position)) return null;
    const out = slice(c, 0, 1, [v0.position, v1.position], [endBand(v0, lent), endBand(v1, lent)]);
    if (!out) return null;
    const moved = !out.points[0].equals(first) || !out.points[out.points.length - 1].equals(last);
    return moved ? out : null;
}
