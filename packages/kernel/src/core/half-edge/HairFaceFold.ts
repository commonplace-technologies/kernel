/**
 * Hair faces: a face so thin that its two long sides are one edge at the
 * tolerance. No cut can end inside one and no point of it can be told in
 * from out, so where a solid's surface crosses it, the pieces on its two
 * sides stay joined though one lies inside the other solid and one outside
 * (ABC 00062345: a cutter's wall 3e-8 wide, raised on an edge that short
 * of the imported outline, at a tolerance of 2e-7).
 *
 * Such a face is folded away: its short sides are contracted, its long
 * sides become one edge, and the faces across them are neighbors. Nothing
 * moves by more than the hair face is wide.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { hasRails } from './FaceSurface';
import { edgeHolds } from './ImprintTubes';
import { linkNext, rerootLoops, setHalfEdgeFace, setOutgoing } from './LinkSplice';
import { edgeStoresRadialRing } from './RadialRingCore';
import { writeRingFromThreading } from './VertexRing';
import { collectVertexRing } from './VertexRingWalk';

/** Points read on each long side against the other. */
const SIDE_SAMPLES = 7;
/** Curves solved on two surfaces: the other side's curve is kept over one of these. */
const CHARTED: ReadonlySet<string> = new Set(['patch-intersection', 'surface-intersection']);

/**
 * The two long sides of the triangle `h` is the short side of, when the
 * triangle is a hair face: each lies along the other within `band`, and
 * the faces across them are two others. `null` otherwise.
 * @internal
 */
export function hairSides(mesh: HalfEdgeMesh, h: HalfEdge, band: number): [HalfEdge, HalfEdge] | null {
    const p = h.next, q = p?.next;
    return p && q && p !== h && q !== h && q.next === h ? foldable(mesh, p, q, band) : null;
}

/**
 * Whether the triangle `h` is the short side of stands without it, as a face
 * of two edges: the middle of each long side is clear of the other by more
 * than `band` (the lens a flat cut makes of a ridge, ABC 00068761).
 * @internal
 */
export function standsOnTwoSides(mesh: HalfEdgeMesh, h: HalfEdge, band: number): boolean {
    const p = h.next, q = p?.next;
    if (!p || !q || p === h || q === h || q.next !== h) return false;
    const clear = (x: HalfEdge, y: HalfEdge) => !edgeHolds(mesh, y, sampleHalfEdgeUniform(x, 3, mesh)[1], band);
    return clear(p, q) && clear(q, p);
}

/**
 * The other side of a face at `h` with two sides only, when the face is a
 * hair one within `band` ({@link hairSides}); `null` where there is none.
 * @internal
 */
export function twoSidedAcross(mesh: HalfEdgeMesh, h: HalfEdge, band: number): { side: HalfEdge; across: HalfEdge } | null {
    for (const side of [h, h.twin]) {
        const across = side?.next;
        if (side?.face && across && across !== side && across.next === side && foldable(mesh, side, across, band)) return { side, across };
    }
    return null;
}

/** `p` and `q`, sides of one face, when each lies along the other within `band` and the face can be folded away ({@link canFold}). */
function foldable(mesh: HalfEdgeMesh, p: HalfEdge, q: HalfEdge, band: number): [HalfEdge, HalfEdge] | null {
    if (!(band > 0) || !canFold(p, q)) return null;
    const along = (x: HalfEdge, y: HalfEdge) => sampleHalfEdgeUniform(x, SIDE_SAMPLES, mesh).slice(1, -1).every((s) => edgeHolds(mesh, y, s, band));
    return along(p, q) && along(q, p) ? [p, q] : null;
}

/**
 * Whether the face with the long sides `p` and `q` can go: it has no holes,
 * and the faces across the two are two others.
 * @internal
 */
export function canFold(p: HalfEdge, q: HalfEdge): boolean {
    const f = p.face, x = p.twin?.face, y = q.twin?.face;
    return !!f && f.innerLoops.length === 0 && !!x && !!y && x !== f && y !== f && x !== y
        && !edgeStoresRadialRing(p) && !edgeStoresRadialRing(q);
}

/**
 * A hair face's two sides, the one to keep first: the one with a partner in
 * the other operand (not in `lone`), else the one that is not a charted
 * section.
 * @internal
 */
export function keptSide([p, q]: readonly [HalfEdge, HalfEdge], lone?: ReadonlySet<HalfEdge>): [HalfEdge, HalfEdge] {
    const isLone = (h: HalfEdge): boolean => !!lone && (lone.has(h) || lone.has(h.twin!));
    if (isLone(p) !== isLone(q)) return isLone(p) ? [q, p] : [p, q];
    return CHARTED.has(p.curve.type) && !CHARTED.has(q.curve.type) ? [q, p] : [p, q];
}

/**
 * Take out a hair face left with two sides, `keep` and `drop`: `keep` takes
 * the place of `drop`'s far half on the face across `drop`, so the faces
 * across the two are neighbors over `keep`'s edge, at the larger of the two
 * tolerances.
 * @internal
 */
export function foldTwoSided(mesh: HalfEdgeMesh, keep: HalfEdge, drop: HalfEdge): void {
    const face = keep.face!, far = drop.twin!, other = far.face!, pre = far.prev!, post = far.next!;
    linkNext(pre, keep);
    linkNext(keep, post);
    rerootLoops(other, new Set([far]), keep);
    setHalfEdgeFace([keep], other);
    const tol = Math.max(keep.tol ?? 0, drop.tol ?? 0) || undefined;
    for (const x of [keep, keep.twin!]) { x.paramTrim = undefined; x.tol = tol; }
    for (const v of [keep.vertex, drop.vertex]) if (v.tol !== undefined && v.tol <= (tol ?? 0)) v.tol = undefined; // its edge's covers it
    const s = other.surface;
    const moved = (r: HalfEdge): HalfEdge => (r === far || r === drop ? keep : r);
    if (hasRails(s) && (moved(s.railA) !== s.railA || moved(s.railB) !== s.railB)) other.surface = { ...s, railA: moved(s.railA), railB: moved(s.railB) };
    if (keep.vertex.halfEdge === drop) setOutgoing(keep.vertex, keep.twin!);
    if (drop.vertex.halfEdge === far) setOutgoing(drop.vertex, keep);
    for (const x of [drop, far]) { mesh.spatialIndex.remove(x.id); mesh.halfEdges.delete(x.id); }
    mesh.spatialIndex.remove(face.id);
    mesh.faces.delete(face.id);
    writeRingFromThreading([pre, keep, post, keep.twin!.prev]);
    for (const f of [other, keep.twin!.face!]) { f.isSimpleCache = null; mesh.reindexFace(f); }
    mesh.reindexEdgePair(keep);
}

/**
 * Take out a triangle standing in one face: `h` and `side`, two of its
 * sides, have that face across them and meet at a corner with no other
 * edge. The face takes the triangle in, and the triangle's third side,
 * `base`, bounds it there. Returns whether it went.
 * @internal
 */
export function dropTipFace(mesh: HalfEdgeMesh, base: HalfEdge): boolean {
    const h = base.next, side = h?.next, tip = base.face;
    if (!tip || !h?.twin || !side?.twin || side.next !== base || tip.innerLoops.length > 0) return false;
    const point = h.vertex, first = side.twin, last = h.twin, around = first.face;
    if (!around || around === tip || last.face !== around || first.next !== last) return false;
    if ([h, side].some(edgeStoresRadialRing) || collectVertexRing(point, mesh.loopWalkBound(), 'dropTipFace').length !== 2) return false;
    const s = around.surface;
    if (hasRails(s) && [first, last].some((x) => s.railA === x || s.railB === x)) return false;
    const pre = first.prev!, post = last.next!;
    linkNext(pre, base);
    linkNext(base, post);
    rerootLoops(around, new Set([first, last]), base);
    setHalfEdgeFace([base], around);
    setOutgoing(base.vertex, base.twin!);
    setOutgoing(base.twin!.vertex, base);
    for (const x of [h, side, first, last]) { mesh.spatialIndex.remove(x.id); mesh.halfEdges.delete(x.id); }
    for (const x of [tip, point]) mesh.spatialIndex.remove(x.id);
    mesh.faces.delete(tip.id);
    mesh.vertices.delete(point.id);
    writeRingFromThreading([pre, base, post, base.twin!.prev]);
    for (const f of [around, base.twin!.face]) if (f) { f.isSimpleCache = null; mesh.reindexFace(f); }
    mesh.reindexEdgePair(base);
    return true;
}
