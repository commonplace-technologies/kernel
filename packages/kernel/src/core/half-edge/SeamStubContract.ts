/**
 * Seam stubs (`SolidImprint.ts`, step 4): a seam edge of one operand that
 * the other operand has only a vertex for.
 *
 * Two cuts that meet at a corner each solve it from their own faces, and
 * each lands within the band of the true point, so the two can end up to
 * two bands apart. Where one operand's cuts end on a shared edge at two
 * vertices and the other's at one, the first has a seam edge a band or two
 * long the second has no edge for, and the seam is refused as unpartnered
 * (ABC 0007-00070489: three planes, one flat only to 9e-9, meeting at a
 * corner two cuts ended 1.9e-8 apart at a band of 1.5e-8).
 *
 * Length alone cannot tell such a stub from a real short seam: a box's
 * foot a band or two below a cube's top makes seams that short on both
 * operands (`ExactBoolean.shortSeam.test.ts`). The other operand decides:
 * a stub is an edge left without a partner whose two ends both lie within
 * the band of ONE seam vertex of the other operand. It is contracted to
 * its end nearer that vertex, and the edges at its other end follow.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { foldTwoSided, hairSides, keptSide, standsOnTwoSides, twoSidedAcross } from './HairFaceFold';
import { arcOntoVertices } from './ArcOntoEnds';
import { pointOnArc } from '../math/ArcMath';
import { collectVertexFans, edgeStoresRadialRing } from './RadialRingCore';
import { spliceOutEdge } from './BendEdits';
import { edgeHolds, tubeOf } from './ImprintTubes';
import { arcOntoEnds } from './ChartOntoEnds';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { vertexBand, vertexTolerance } from './TouchBand';
import { setVertexTolerance } from './ToleranceOps';
import { rigidSpan } from './BooleanScale';
import { isDetachedWire, removeFromRing, spliceRings } from './VertexRing';
import { collectVertexRing } from './VertexRingWalk';
import { retargetEnd, setOutgoing } from './LinkSplice';
import { hasRails } from './FaceSurface';
import { isEffectivelyPlanar } from './RuledSurface';

const originOf = (h: HalfEdge): Vertex => h.twin!.vertex;

/**
 * Contract each of `lonely` (seam edges of `mesh` left without a partner)
 * whose ends both lie within the band of one end of an edge of `others`
 * (the other operand's seam). `seams` are `mesh`'s own seam edges. A
 * stub between flat faces, or a loose one, reads that end's `vertexBand`,
 * the band the imprint read; a stub on a curved face reads its tolerance.
 * A longer one goes where the `partners` say its ends are one corner.
 * Returns how many were contracted.
 * @internal
 */
export function contractSeamStubs(
    mesh: HalfEdgeMesh, lonely: readonly HalfEdge[], seams: readonly HalfEdge[], others: readonly HalfEdge[], tol: number,
    partners: ReadonlyArray<{ a: HalfEdge; b: HalfEdge }> = [],
): number {
    const ends = new Set<Vertex>();
    for (const o of others) { ends.add(o.vertex); if (o.twin) ends.add(o.twin.vertex); }
    const seam = new Set<HalfEdge>();
    for (const x of seams) { seam.add(x); if (x.twin) seam.add(x.twin); }
    const lone = new Set<HalfEdge>(lonely), partner = new Map<HalfEdge, HalfEdge>();
    for (const p of partners) { partner.set(p.a, p.b); if (p.a.twin) partner.set(p.a.twin, p.b); }
    let n = 0;
    for (const h of lonely) {
        if (mesh.halfEdges.get(h.id) !== h || !h.twin) continue;
        const a = originOf(h), b = h.vertex;
        const band = tol + tubeOf(h);
        // The band the imprint read when it put cuts' ends on the vertex (`vertexBand`): a tolerant edge's two faces cut at two
        // points that far apart are one vertex there (ABC 00068663: a box across a thread's patch seam, 1.02e-5 at a vertex
        // tolerance of 7.2e-6). Only between flat faces, or on a loose cut: a curved face's stub is a trimmed rim whose corner
        // `snapTolerantCorners` moves onto the crossing instead (ABC 0007 00070288).
        const flat = [h.face, h.twin.face].every((f) => !f || f.surface.kind === 'planar');
        const reachOf = (v: Vertex) => (flat ? vertexBand(v) : vertexTolerance(v));
        const short = a.position.distanceTo(b.position);
        const near = [...ends].filter((v) => a.position.distanceTo(v.position) <= band + reachOf(v)
            && b.position.distanceTo(v.position) <= band + reachOf(v));
        // A stub no longer than two bands is the whole of what its neighbor seams miss their partners by (ABC 0007 00075507:
        // 3.88e-8 at a band of 3.84e-8): failing both ways at the band, either end is read to the band and the stub.
        const read = near.length === 0 ? null : keptEnd(mesh, h, seam, others, near, lone, tol) ?? (short <= 2 * band ? keptEnd(mesh, h, seam, others, near, lone, tol + short) : null);
        const end = read ? { keep: read, reach: Math.max(...near.map((v) => reachOf(v))) } : partnersEnd(mesh, h, seam, partner, tol);
        if (!end) continue;
        const { keep, reach } = end;
        const drop = keep === a ? b : a, cap = 2 * band + reach, moved = keep.position.distanceTo(drop.position);
        if (!contractEdge(mesh, h, keep, drop, cap, lone) && !contractWire(mesh, h, keep, drop, cap)) continue;
        // Curves that ended at `drop` and were not moved hold `keep` only to that far.
        if (moved > 2 * band) setVertexTolerance(keep, Math.max(vertexTolerance(keep), moved));
        n++;
    }
    return n;
}

/**
 * Contract each pair of partnered seam edges whose ends the partners say
 * are one corner. Every partner maps its edge's two ends onto the other
 * operand's; where that mapping is not one to one (a vertex of A matched
 * to two vertices of B, which a short edge of B joins, and the like) the
 * vertices it joins are one corner solved twice, and the short edges
 * between them on both operands are contracted (ABC 00062647: four seams
 * meeting within 2.5e-7, two Béziers ending at one vertex of A and at two
 * of B, a line at one of B and two of A). A real short seam maps one to
 * one and is kept (`ExactBoolean.shortSeam.test.ts`). Returns how many
 * edges were contracted.
 * @internal
 */
export function contractCrossedSeams(
    a: HalfEdgeMesh, b: HalfEdgeMesh, partners: ReadonlyArray<{ a: HalfEdge; b: HalfEdge }>,
    lonely: { a: readonly HalfEdge[]; b: readonly HalfEdge[] }, tol: number,
): number {
    const parent = new Map<Vertex, Vertex>();
    const find = (v: Vertex): Vertex => {
        let r = v;
        while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
        parent.set(v, r);
        return r;
    };
    const union = (x: Vertex, y: Vertex) => { const rx = find(x), ry = find(y); if (rx !== ry) parent.set(rx, ry); };
    const mapped = new Set<Vertex>();
    for (const p of partners) {
        const a0 = originOf(p.a), a1 = p.a.vertex, b0 = originOf(p.b), b1 = p.b.vertex;
        const forward = a0.position.distanceTo(b0.position) + a1.position.distanceTo(b1.position)
            <= a0.position.distanceTo(b1.position) + a1.position.distanceTo(b0.position);
        union(a0, forward ? b0 : b1);
        union(a1, forward ? b1 : b0);
        for (const v of [a0, a1, b0, b1]) mapped.add(v);
    }
    // A lonely short edge goes too where its ends are one corner, or where
    // one end has no partnered seam at all (a third solution of the corner
    // between two others: ABC 0007-00070489, A's ends at three points
    // within 2.6e-8 where B's are at one); that end goes into the other.
    const edges: Array<[HalfEdgeMesh, HalfEdge]> = [
        ...partners.flatMap((p) => [[a, p.a], [b, p.b]] as Array<[HalfEdgeMesh, HalfEdge]>),
        ...lonely.a.map((h) => [a, h] as [HalfEdgeMesh, HalfEdge]),
        ...lonely.b.map((h) => [b, h] as [HalfEdgeMesh, HalfEdge]),
    ];
    // A lonely short edge whose ends lie in the same two corners as a
    // partnered edge of its own operand is a second copy of that seam,
    // which no partner can take: its two corners are one, solved twice
    // (fuzz hunt fb9ff3ce53 moved: a cone's base circle crossing a box's
    // edge 3.7e-6 from the box's corner, at a weld of 3.6e-6; B cut the
    // circle's last piece once from each of the corner's two faces).
    const short = (h: HalfEdge) => originOf(h).position.distanceTo(h.vertex.position)
        <= 2 * (tol + tubeOf(h) + Math.max(vertexTolerance(originOf(h)), vertexTolerance(h.vertex)));
    for (const [mesh, side] of [[a, lonely.a], [b, lonely.b]] as const) {
        const ends = partners.map((p) => (mesh === a ? p.a : p.b)).filter(short).map((p) => [find(originOf(p)), find(p.vertex)]);
        for (const h of side) {
            const v0 = originOf(h), v1 = h.vertex;
            if (!mapped.has(v0) || !mapped.has(v1) || !short(h)) continue;
            const r0 = find(v0), r1 = find(v1);
            if (r0 !== r1 && ends.some(([x, y]) => (x === r0 && y === r1) || (x === r1 && y === r0))) union(v0, v1);
        }
    }
    let n = 0;
    for (let pass = 0; pass < 3; pass++) {
        let made = 0;
        for (const [mesh, h] of edges) {
            if (mesh.halfEdges.get(h.id) !== h || !h.twin) continue;
            const v0 = originOf(h), v1 = h.vertex;
            if (v0 === v1) continue;
            const cap = 2 * (tol + tubeOf(h) + Math.max(vertexTolerance(v0), vertexTolerance(v1)));
            if (v0.position.distanceTo(v1.position) > cap) continue;
            const one = mapped.has(v0) && mapped.has(v1) && find(v0) === find(v1);
            const keep = one ? (bent(mesh, v1, find) > bent(mesh, v0, find) ? v1 : v0)
                : mapped.has(v0) && !mapped.has(v1) ? v0 : mapped.has(v1) && !mapped.has(v0) ? v1 : null;
            if (!keep) continue;
            if (contractEdge(mesh, h, keep, keep === v0 ? v1 : v0, cap)) made++;
        }
        n += made;
        if (made === 0) break;
    }
    return n;
}

/**
 * How much contracting onto another corner would bend at `v`: the curved
 * edges of `v` going on to another corner, whose end would have to move
 * (a surface intersection counts twice: only an arc or a Bézier is put
 * on a moved end). The end that bends less is the one to drop.
 */
function bent(mesh: HalfEdgeMesh, v: Vertex, find: (v: Vertex) => Vertex): number {
    let n = 0;
    for (const fan of collectVertexFans(v, mesh.halfEdges.size + 1, 'contractSeamStub')) {
        for (const o of fan) if (o.curve.type !== 'line' && find(o.vertex) !== find(v)) n += o.curve.type === 'surface-intersection' ? 2 : 1;
    }
    return n;
}

/**
 * The end of the stub `h` to keep where the seams beside it say so: every
 * other seam edge at the end that goes has a partner, and those partners
 * end at one vertex of the other operand, where a partner of a seam edge at
 * the kept end ends too. A cut that enters a tolerant edge's band at a
 * slant ends up to twice the band from the edge's corner, on one operand
 * only (ABC 00069286; ABC 0007 00072291: 1.3e-6 at a tolerance of 1.1e-6).
 * `reach` is twice that vertex's tolerance. `null` when the partners do not
 * say.
 */
function partnersEnd(mesh: HalfEdgeMesh, h: HalfEdge, seam: ReadonlySet<HalfEdge>, partner: ReadonlyMap<HalfEdge, HalfEdge>, tol: number): { keep: Vertex; reach: number } | null {
    /** The vertices the partners of the seam edges at `v` end at, `null` where one has none. */
    const at = (v: Vertex): Array<Vertex | null> => collectVertexRing(v, mesh.halfEdges.size + 1, 'partnersEnd')
        .filter((o) => o !== h && o !== h.twin && (seam.has(o) || (!!o.twin && seam.has(o.twin))))
        .map((o) => {
            const x = partner.get(o);
            if (!x) return null;
            const [x0, x1] = [originOf(x), x.vertex], d = (p: Vertex, q: Vertex) => p.position.distanceTo(q.position);
            return d(v, x0) + d(o.vertex, x1) <= d(v, x1) + d(o.vertex, x0) ? x0 : x1;
        });
    const length = originOf(h).position.distanceTo(h.vertex.position);
    for (const [keep, drop] of [[originOf(h), h.vertex], [h.vertex, originOf(h)]]) {
        const [v, ...rest] = at(drop);
        if (!v || rest.some((x) => x !== v) || !at(keep).includes(v)) continue;
        const reach = 2 * vertexTolerance(v);
        if (keep.position.distanceTo(v.position) <= 2 * tol && length <= 2 * tol + reach) return { keep, reach };
    }
    return null;
}

/**
 * The end of the stub `h` to keep: the one at which every other seam edge
 * of the end that goes still finds an edge of `others` joining its two
 * ends (the other operand's corner is where the kept end is; ABC
 * 0007-00070489: kept the wrong way, the stub's neighbor seam lands two
 * bands from its partner's end). `null` when neither end does.
 */
function keptEnd(mesh: HalfEdgeMesh, h: HalfEdge, seam: ReadonlySet<HalfEdge>, others: readonly HalfEdge[], near: readonly Vertex[], lone: ReadonlySet<HalfEdge>, tol: number): Vertex | null {
    const a = originOf(h), b = h.vertex;
    const bound = mesh.halfEdges.size + 1;
    const fails = (keep: Vertex, drop: Vertex): number => {
        let n = 0;
        for (const fan of collectVertexFans(drop, bound, 'contractSeamStub')) {
            for (const o of fan) {
                if (o === h || o === h.twin || !o.twin || (!seam.has(o) && !seam.has(o.twin)) || lone.has(o) || lone.has(o.twin)) continue;
                const far = o.vertex.position;
                const found = others.some((x) => {
                    const band = tol + Math.max(tubeOf(o), tubeOf(x));
                    const x0 = originOf(x).position, x1 = x.vertex.position;
                    return (keep.position.distanceTo(x0) <= band && far.distanceTo(x1) <= band)
                        || (keep.position.distanceTo(x1) <= band && far.distanceTo(x0) <= band);
                });
                if (!found) n++;
            }
        }
        return n;
    };
    const fa = fails(a, b), fb = fails(b, a);
    if (fa > 0 && fb > 0) return null;
    if (fa !== fb) return fa < fb ? a : b;
    const off = (v: Vertex) => near.reduce((d, n) => Math.min(d, n.position.distanceTo(v.position)), Infinity);
    return off(a) <= off(b) ? a : b;
}

/**
 * Contract the edge of `h` (between `keep` and `drop`) to `keep`: every
 * edge of `drop` ends at `keep`, the edge's two halves leave their faces'
 * loops, and `drop` goes. The faces keep their surfaces; a curve that
 * ended at `drop` is put on `keep` (an end control moved, an arc through
 * both ends) when it is within `cap`. Declines (changing nothing) for a
 * wire, an edge with other uses, an edge whose two sides are one face, or
 * a face left with fewer than three edges, unless its two sides stand apart
 * (a lens), or that face is a hair one: it is folded away
 * (`HairFaceFold.ts`), a side among `lone` (seams with no partner) into one
 * that is not.
 * @internal
 */
export function contractEdge(mesh: HalfEdgeMesh, h: HalfEdge, keep: Vertex, drop: Vertex, cap: number, lone?: ReadonlySet<HalfEdge>): boolean {
    const t = h.twin;
    if (!t || !h.face || !t.face || h.face === t.face || edgeStoresRadialRing(h)) return false;
    if (!h.prev || !h.next || !t.prev || !t.next) return false;
    const hairs: Array<[HalfEdge, HalfEdge]> = [];
    for (const x of [h, t]) {
        if (mesh.getFaceHalfEdges(x.face!).length >= 4) continue;
        const sides = hairSides(mesh, x, cap);
        if (sides) hairs.push(sides);
        else if (!standsOnTwoSides(mesh, x, cap)) return false;
    }
    const bound = mesh.halfEdges.size + 1;
    const keepFans = collectVertexFans(keep, bound, 'contractSeamStub');
    const dropFans = collectVertexFans(drop, bound, 'contractSeamStub');
    if (keepFans.length !== 1 || dropFans.length !== 1) return false;
    const keepOut = keepFans[0], dropOut = dropFans[0];
    // A wire at either end keeps its own place in the ring; merging two
    // rings around one is not done here.
    if ([...keepOut, ...dropOut].some((o) => !o.face && !o.twin?.face)) return false;
    // The two halves of the edge, by which end they leave.
    const out = keepOut.includes(h) ? h : t;
    const back = out === h ? t : h;
    if (!keepOut.includes(out) || !dropOut.includes(back)) return false;
    // A face whose rail this edge is would be left naming an edge no longer in the mesh. Between two
    // straight rails lying in one plane the face is that plane, and is tagged so (a turned top 2e-6
    // over the plane of its foot, cut across by a box's side: https://github.com/commonplace-technologies/kernel/issues/1145).
    // Any other is left as it was (declining it refuses pushes that build today: ABC 00062345).
    const railFaces = [h, t].filter((x) => hasRails(x.face!.surface) && (x.face!.surface.railA === x || x.face!.surface.railB === x)
        && isEffectivelyPlanar(mesh, x.face!)).map((x) => x.face!);
    const moved: HalfEdge[] = [];
    for (const o of dropOut) if (o !== back && o.twin) moved.push(o, o.twin);
    const outgoing = spliceOutEdge(mesh, out, keepOut, dropOut);
    if (!outgoing) return false;
    for (const f of railFaces) f.surface = { kind: 'planar' };
    for (const face of [h.face, t.face]) face.isSimpleCache = null;
    absorbTolerance(keep, drop);
    curveEndsOntoVertices(moved, cap);
    // A trim is read only while its ends map onto the half-edge's vertices
    // and meet its neighbors': at the kept corner they no longer do.
    for (const o of outgoing) { o.paramTrim = undefined; if (o.twin) o.twin.paramTrim = undefined; }
    mesh.spatialIndex.update({ id: keep.id, position: keep.position, type: 'vertex' });
    const faces = new Set<NonNullable<HalfEdge['face']>>();
    for (const o of outgoing) {
        for (const x of [o, o.twin]) {
            if (!x?.twin) continue;
            mesh.spatialIndex.update({ id: x.id, position: x.twin.vertex.position, type: 'edge', start: x.twin.vertex.position, end: x.vertex.position });
            if (x.face) { x.face.isSimpleCache = null; faces.add(x.face); }
        }
    }
    for (const f of faces) mesh.reindexFace(f);
    for (const sides of hairs) foldTwoSided(mesh, ...keptSide(sides, lone));
    return true;
}

/**
 * Fold away every wall of `mesh` no wider than `tol`: a face of four edges
 * whose two short sides are across from each other, as a cutter raises on
 * an edge that short. None of a solid that is as thin itself (a push a hair
 * long). Returns how many went.
 * @internal
 */
export function foldHairWalls(mesh: HalfEdgeMesh, tol: number): number {
    const isShort = (h: HalfEdge) => originOf(h).position.distanceTo(h.vertex.position) <= tol
        && sampleHalfEdgeUniform(h, 3, mesh).every((p) => p.distanceTo(h.vertex.position) <= tol);
    /** A hair wall's two short sides, or `null`. */
    const shortSides = (f: Face): [HalfEdge, HalfEdge] | null => {
        const loop = mesh.getFaceHalfEdges(f, 'all');
        if (loop.length !== 4 || loop.some((h) => !h.twin?.face)) return null;
        const [x, y] = isShort(loop[0]) ? [loop[0], loop[2]] : [loop[1], loop[3]];
        return isShort(x) && isShort(y) ? [x, y] : null;
    };
    let n = 0;
    for (const f of [...mesh.faces.values()]) {
        const sides = shortSides(f);
        if (!sides) continue;
        const [x, y] = sides;
        // Beside another hair wall across a short side: the solid itself is that thin (a push a hair long).
        if (sides.some((h) => shortSides(h.twin!.face!))) continue;
        // The short sides' far sides lose an edge each, and must keep three.
        if ([x, y].some((h) => mesh.getFaceHalfEdges(h.twin!.face!, 'all').length < 4)) continue;
        if (isShort(x.next!) || isShort(y.next!)) continue;
        // The same long side kept at both ends.
        if (contractEdge(mesh, x, originOf(x), x.vertex, 2 * tol) && contractEdge(mesh, y, y.vertex, originOf(y), 2 * tol)) n++;
    }
    return n;
}

/**
 * {@link contractEdge} for a loose wire between two vertices holding only
 * loose wires (a cut not yet dividing its face): the wire goes, the wires
 * at `drop` end at `keep` and join its ring, and `drop` goes. Declines,
 * changing nothing, for anything else.
 * @internal
 */
export function contractWire(mesh: HalfEdgeMesh, h: HalfEdge, keep: Vertex, drop: Vertex, cap: number): boolean {
    const t = h.twin;
    if (!t || !isDetachedWire(h)) return false;
    const bound = mesh.halfEdges.size + 1;
    const keepRing = collectVertexRing(keep, bound, 'contractWire'), dropRing = collectVertexRing(drop, bound, 'contractWire');
    if (![...keepRing, ...dropRing].every((o) => isDetachedWire(o))) return false;
    const out = originOf(h) === keep ? h : t, back = out === h ? t : h;
    if (!keepRing.includes(out) || !dropRing.includes(back)) return false;
    removeFromRing(out); removeFromRing(back);
    const stay = keepRing.filter((o) => o !== out), moved = dropRing.filter((o) => o !== back);
    for (const o of moved) retargetEnd(o.twin!, keep);
    if (stay.length > 0 && moved.length > 0) spliceRings(stay[0], moved[0]);
    setOutgoing(keep, stay[0] ?? moved[0] ?? null);
    for (const x of [h, t]) { mesh.spatialIndex.remove(x.id); mesh.halfEdges.delete(x.id); }
    mesh.spatialIndex.remove(drop.id);
    mesh.vertices.delete(drop.id);
    absorbTolerance(keep, drop);
    curveEndsOntoVertices(moved.flatMap((o) => [o, o.twin!]), cap);
    for (const o of moved) {
        o.paramTrim = undefined; o.twin!.paramTrim = undefined;
        mesh.spatialIndex.update({ id: o.id, position: keep.position, type: 'edge', start: keep.position, end: o.vertex.position });
        mesh.spatialIndex.update({ id: o.twin!.id, position: o.vertex.position, type: 'edge', start: o.vertex.position, end: keep.position });
    }
    return true;
}

/** The kept corner holds the dropped one's tolerance too. */
function absorbTolerance(keep: Vertex, drop: Vertex): void {
    if (drop.tol !== undefined) keep.tol = Math.max(keep.tol ?? 0, drop.tol);
}

/**
 * Each Bézier or arc of `halves` put on the vertices it now ends at, within `cap`.
 * @internal
 */
export function curveEndsOntoVertices(halves: readonly HalfEdge[], cap: number): void {
    const done = new Map<EdgeCurve, EdgeCurve>();
    for (const h of halves) {
        const c = h.curve;
        const hit = done.get(c);
        if (hit) { h.curve = hit; continue; }
        if (c.type !== 'rational-bezier-cubic' && c.type !== 'bezier-cubic' && c.type !== 'arc') continue;
        const p0 = originOf(h).position, p1 = h.vertex.position;
        const first: Vector3 = c.type === 'arc' ? pointOnArc(c, 0) : c.controls[0];
        const last: Vector3 = c.type === 'arc' ? pointOnArc(c, 1) : c.controls[c.controls.length - 1];
        const forward = first.distanceToSquared(p0) + last.distanceToSquared(p1) <= first.distanceToSquared(p1) + last.distanceToSquared(p0);
        const [e0, e1] = forward ? [p0, p1] : [p1, p0];
        if (first.equals(e0) && last.equals(e1)) continue;
        if (first.distanceTo(e0) > cap || last.distanceTo(e1) > cap) continue;
        let next: EdgeCurve;
        if (c.type === 'arc') {
            next = arcOntoVertices(c, e0, e1, cap);
            if (next === c) continue;
        } else {
            const controls = c.controls.map((p) => p.clone()) as [Vector3, Vector3, Vector3, Vector3];
            controls[0] = e0.clone();
            controls[controls.length - 1] = e1.clone();
            next = { ...c, controls } as EdgeCurve;
        }
        done.set(c, next);
        h.curve = next;
        if (h.twin && h.twin.curve === c) h.twin.curve = next;
    }
}

/**
 * Whether the seam edges left without a partner are a touch at a point,
 * not a cut: all on one operand (`lonely`, of `mesh`), none on the other,
 * no slit, and no wider than a tangency the band can hide (a lens
 * `sqrt(2 tol D)` across, `D` the operand's diameter (`rigidSpan`, the same
 * in every frame; its box diagonal was not): a surface curved
 * at radius `D` or tighter, the band deep), and every chord across them
 * still on the other operand's boundary (`onOther`). The two solids only
 * touch there, at a tangency the imprint solved as a loop of edges on one
 * operand and as nothing on the other (fuzz hunt fb9ff3ce53: two crossed
 * cylinders tangent at a point, one's end cap through it, 7e-10 into each
 * other, a loop 5e-5 across). In other frames the same touch is read as a
 * line the solids touch along, kept as an unshared touch; here the result
 * would be pinched there (ADR-110 ruling 5: two pieces at a curved
 * tangency are refused). A real cut, however small, has a chord through
 * the other solid's inside; a line contact is longer, or a slit.
 * @internal
 */
export function seamsOnlyTouch(lonely: readonly HalfEdge[], others: readonly HalfEdge[], onOther: (p: Vector3) => boolean, tol: number, mesh: HalfEdgeMesh): boolean {
    if (lonely.length === 0 || others.length > 0) return false;
    // Both halves of one edge: a slit a line contact ends in (two cylinders' walls touching along a line,
    // one's flat end across it), which the solids keep joined, not a lens of surface.
    const set = new Set(lonely);
    if (lonely.some((h) => h.twin && set.has(h.twin))) return false;
    const wide = Math.sqrt(2 * tol * rigidSpan([mesh]));
    const pts = lonely.flatMap((h) => sampleHalfEdgeUniform(h, 5));
    for (let i = 0; i < pts.length; i++) {
        for (let j = i; j < pts.length; j++) {
            if (pts[i].distanceTo(pts[j]) > wide || !onOther(pts[i].clone().add(pts[j]).multiplyScalar(0.5))) return false;
        }
    }
    return true;
}

/**
 * Take out seams left on one operand only where they are a touch at a
 * point (`seamsOnlyTouch`) and every one is a detached wire: a chord the
 * imprint cut across a face where the other solid's curved edge is
 * tangent to it, a band deep, with nothing under it on the other. The two
 * solids only touch there, and a touch is kept and not shared (ADR-034
 * property 4, decided 2026-12-09): each solid keeps its own boundary,
 * which the wire does not divide. Left in, the wire found no partner and
 * the Boolean was refused in one order (fuzz hunt 4293349a53: a
 * cylinder's rim tangent to a sloped face at its top, 1e-9 into it, cut
 * as a chord 2e-4 long on the face and as nothing on the rim), while the
 * other order kept the two solids touching. Returns how many went.
 * @internal
 */
export function dropTouchWires(mesh: HalfEdgeMesh, lonely: readonly HalfEdge[], others: readonly HalfEdge[], onOther: (p: Vector3) => boolean, tol: number): number {
    if (!lonely.every((h) => isDetachedWire(h) && h.twin) || !seamsOnlyTouch(lonely, others, onOther, tol, mesh)) return 0;
    for (const h of lonely) {
        if (mesh.halfEdges.get(h.id) !== h) continue;
        const ends = [h.vertex, h.twin!.vertex];
        mesh.deleteEntities(new Set([h.id, h.twin!.id]));
        for (const v of ends) if (mesh.vertices.get(v.id) === v && !v.halfEdge) mesh.killVertex(v);
    }
    return lonely.length;
}

/**
 * Drop the loose wires among `lonely` (seams of `mesh` with no partner)
 * that lie end to end along a seam of the other solid (`other`) that has
 * a partner already (`paired`): a second copy of a cut the sew has (ABC
 * 00066670: a thread edge laid on a pushed slab's wall both as the edge's
 * copy and as the flank's crossing with the wall, the two only partly
 * overlapping, so neither covered the other when the pieces were sorted).
 * A wire bounds no face, so the cut loses nothing. Returns how many went.
 * @internal
 */
export function dropPairedCopies(mesh: HalfEdgeMesh, lonely: readonly HalfEdge[], other: HalfEdgeMesh, paired: readonly HalfEdge[], tol: number): number {
    let n = 0;
    for (const h of lonely) {
        if (mesh.halfEdges.get(h.id) !== h || !h.twin) continue;
        // Two copies of one cut, each within its band of the true curve, lie within both bands of each other.
        const isPaired = (x: HalfEdge): boolean => {
            const pts = sampleHalfEdgeUniform(x, COPY_SAMPLES, mesh);
            return paired.some((o) => pts.every((p) => edgeHolds(other, o, p, 2 * tol + tubeOf(x) + tubeOf(o))));
        };
        if (!isDetachedWire(h)) {
            // A face between the copy and the paired cut, as wide as the two are apart, is no face (`HairFaceFold.ts`).
            const hair = twoSidedAcross(mesh, h, 2 * tol + tubeOf(h) + Math.max(vertexTolerance(originOf(h)), vertexTolerance(h.vertex)));
            if (hair && isPaired(hair.across)) { foldTwoSided(mesh, hair.across, hair.side); n++; }
            continue;
        }
        if (!isPaired(h)) continue;
        const ends = [h.vertex, h.twin.vertex];
        mesh.deleteEntities(new Set([h.id, h.twin.id]));
        for (const v of ends) if (mesh.vertices.get(v.id) === v && !v.halfEdge) mesh.killVertex(v);
        n++;
    }
    return n;
}

/** Samples along a loose wire read against a paired seam by {@link dropPairedCopies}. */
const COPY_SAMPLES = 9;

/**
 * Move a tolerant corner of one operand onto the crossing the other
 * operand found within its band, and contract the other's stub to it. A
 * seam edge of `ma` left without a partner runs from a corner held to a
 * band (its standoff) to a far end; `mb` cut the same seam in two: a short
 * line from its copy of the corner to the true crossing, then the rest of
 * the seam from the crossing to the far end. The corner lies past the
 * crossing, so a face bounded by both doubles back on itself (ABC 0007
 * 00070288: a host rim corner held to 9.8e-6, 4.97e-6 past the crossing
 * with the cutter's wall). The corner moves onto the crossing, its
 * tolerance grows by the move, and the stub goes. Returns how many corners
 * moved.
 * @internal
 */
export function snapTolerantCorners(
    ma: HalfEdgeMesh, lonelyA: readonly HalfEdge[], mb: HalfEdgeMesh, lonelyB: readonly HalfEdge[], tol: number,
): number {
    let n = 0;
    for (const e of lonelyA) {
        if (ma.halfEdges.get(e.id) !== e || !e.twin) continue;
        for (const [end, far] of [[originOf(e), e.vertex], [e.vertex, originOf(e)]] as const) {
            const reach = vertexBand(end);
            if (reach <= tol) continue;
            const stub = lonelyB.find((s) => mb.halfEdges.get(s.id) === s && s.curve.type === 'line' && s.twin
                && Math.min(originOf(s).position.distanceTo(end.position), s.vertex.position.distanceTo(end.position)) <= tol
                && originOf(s).position.distanceTo(s.vertex.position) <= reach);
            if (!stub) continue;
            const copy = originOf(stub).position.distanceTo(end.position) <= tol ? originOf(stub) : stub.vertex;
            const crossing = copy === stub.vertex ? originOf(stub) : stub.vertex;
            const rest = lonelyB.some((r) => r !== stub && (originOf(r) === crossing || r.vertex === crossing)
                && (originOf(r) === crossing ? r.vertex : originOf(r)).position.distanceTo(far.position) <= tol);
            if (!rest) continue;
            const moved = end.position.distanceTo(crossing.position);
            if (!contractEdge(mb, stub, crossing, copy, 2 * reach)) continue;
            end.position.copy(crossing.position);
            setVertexTolerance(end, vertexTolerance(end) + moved);
            n++;
            break;
        }
    }
    return n;
}

/**
 * Whether `h` runs along another edge from one of its ends: a longer edge
 * leaving that end holds every sample of `h` within the two edges' bands,
 * and `h` is longer than twice that band (any edge holds one shorter than
 * its band: the piece of a cut across a sliver narrower than the band,
 * Thingi10K 61201). Two curves leaving a corner tangent to each other stay
 * that close over a length the band cannot tell apart from one curve.
 * Tangent, `h` leaves the other by the square of its length; crossing it
 * at an angle, by its length: so it is held to the band shrunk by the
 * band over its length (a cut 4 bands long leaving a patch edge at a
 * small angle, half a band off it at its far end, is a cut: ABC 0007
 * 00072399; the tangent piece of fuzz hunt fb9ff3ce53 lies on the rim to
 * 1e-5 of the band).
 */
function runsAlong(mesh: HalfEdgeMesh, h: HalfEdge, tol: number): boolean {
    const length = originOf(h).position.distanceTo(h.vertex.position);
    const pts = sampleHalfEdgeUniform(h, 5, mesh);
    for (const v of [originOf(h), h.vertex]) {
        for (const g of collectVertexRing(v, mesh.halfEdges.size + 1, 'runsAlong')) {
            if (g === h || g === h.twin || !g.twin || g.vertex.position.distanceTo(v.position) <= length) continue;
            const r = tol + tubeOf(h) + tubeOf(g);
            if (length > 2 * r && pts.every((p) => edgeHolds(mesh, g, p, (r * r) / length))) return true;
        }
    }
    return false;
}

/**
 * Contract the corners a tangency was solved as, on both operands, into
 * one. Where curves meet tangent to each other (a cone's rim touching a
 * cylinder's rim from inside, and the curve where the two walls cross,
 * tangent to both rims there), each crossing is found only within the
 * lens a tangency hides, `sqrt(2 tol D)` across (`seamsOnlyTouch`), and
 * the imprint put the one point of contact at three or four corners a few
 * bands apart, joined by pieces of the curves running along each other
 * (fuzz hunt fb9ff3ce53: four corners within 1.8e-5 at a band of 2.5e-6;
 * the piece of one curve along the rim was a second copy of the rim piece,
 * and the wall was left undivided). A seam edge no longer than the lens
 * that runs along another edge from one of its ends (`runsAlong`) marks
 * its two ends as one corner; the partners carry that to the other
 * operand, and every seam edge between two corners of one such cluster
 * goes, onto the corner of each operand nearest the other's. A cluster is
 * left as it is unless that corner lies on both solids within the band.
 * The curves at the kept corner are put on it (`arcOntoEnds`). With
 * `lonelyEnds` (asked last, once nothing else partnered them), a lonely
 * seam of each operand with one end in common and the other ends within
 * the lens marks those ends, and the short seams between them, the same
 * way. Returns how many edges were contracted.
 * @internal
 */
export function contractTangentCorners(
    a: HalfEdgeMesh, b: HalfEdgeMesh, partners: ReadonlyArray<{ a: HalfEdge; b: HalfEdge }>,
    lonely: { a: readonly HalfEdge[]; b: readonly HalfEdge[] }, tol: number,
    on: { a: (p: Vector3) => boolean; b: (p: Vector3) => boolean }, lonelyEnds = false,
): number {
    const lens = Math.sqrt(2 * tol * rigidSpan([a, b]));
    const parent = new Map<Vertex, Vertex>();
    const find = (v: Vertex): Vertex => { let r = v; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!; parent.set(v, r); return r; };
    const union = (x: Vertex, y: Vertex) => { const rx = find(x), ry = find(y); if (rx !== ry) parent.set(rx, ry); };
    const seams: Array<[HalfEdgeMesh, HalfEdge]> = [
        ...partners.flatMap((p) => [[a, p.a], [b, p.b]] as Array<[HalfEdgeMesh, HalfEdge]>),
        ...lonely.a.map((h) => [a, h] as [HalfEdgeMesh, HalfEdge]), ...lonely.b.map((h) => [b, h] as [HalfEdgeMesh, HalfEdge]),
    ];
    const lengthOf = (h: HalfEdge) => originOf(h).position.distanceTo(h.vertex.position);
    const marked = new Set<Vertex>();
    for (const [mesh, h] of seams) {
        if (!h.twin || !(lengthOf(h) <= lens) || !runsAlong(mesh, h, tol)) continue;
        union(originOf(h), h.vertex);
        marked.add(originOf(h)); marked.add(h.vertex);
    }
    // A crossing where the curves are tangent solved at two points, one for
    // each operand: a lonely seam of each with one end in common and the
    // other ends apart by more than the band but within the lens, and short
    // seams between them on both operands. Those seams and the two ends are
    // one corner (fuzz hunt fb9ff3ce53: a rod touching a cylinder from
    // inside, at a point on the rod's flat side; both curves through it
    // started at one point on one operand, and one of them 6.5e-5 along
    // the circle that side cuts on the other).
    for (const x of lonelyEnds ? lonely.a : []) for (const y of lonely.b) {
        for (const [xn, xf] of [[originOf(x), x.vertex], [x.vertex, originOf(x)]] as const) {
            for (const [yn, yf] of [[originOf(y), y.vertex], [y.vertex, originOf(y)]] as const) {
                const d = xn.position.distanceTo(yn.position);
                if (!(xf.position.distanceTo(yf.position) <= tol) || !(d > tol && d <= lens)) continue;
                const near = (v: Vertex) => v.position.distanceTo(xn.position) <= d + tol || v.position.distanceTo(yn.position) <= d + tol;
                const short = seams.filter(([, h]) => h.twin && lengthOf(h) <= lens && near(originOf(h)) && near(h.vertex));
                // Both operands hold the touch as short seams: a corner one of them holds at one point, as a tolerant
                // corner held past the crossing is, is left to `snapTolerantCorners`.
                if (!short.some(([m]) => m === a) || !short.some(([m]) => m === b)) continue;
                for (const [, h] of short) {
                    union(originOf(h), h.vertex);
                    marked.add(originOf(h)); marked.add(h.vertex);
                }
                union(xn, yn);
                marked.add(xn); marked.add(yn);
            }
        }
    }
    if (marked.size === 0) return 0;
    for (const p of partners) {
        const a0 = originOf(p.a), a1 = p.a.vertex, b0 = originOf(p.b), b1 = p.b.vertex;
        const forward = a0.position.distanceTo(b0.position) + a1.position.distanceTo(b1.position)
            <= a0.position.distanceTo(b1.position) + a1.position.distanceTo(b0.position);
        union(a0, forward ? b0 : b1);
        union(a1, forward ? b1 : b0);
    }
    const roots = new Set([...marked].map(find));
    const cluster = (m: HalfEdgeMesh, root: Vertex) => [...m.vertices.values()].filter((v) => parent.has(v) && find(v) === root);
    let n = 0;
    for (const root of roots) {
        const va = cluster(a, root), vb = cluster(b, root);
        if (va.length === 0 || vb.length === 0 || va.length + vb.length < 3) continue;
        let best: [Vertex, Vertex] | null = null;
        for (const x of va) for (const y of vb) if (!best || x.position.distanceTo(y.position) < best[0].position.distanceTo(best[1].position)) best = [x, y];
        const [ka, kb] = best!;
        if (!on.a(kb.position) || !on.b(ka.position)) continue;
        for (const [mesh, keep, members] of [[a, ka, va], [b, kb, vb]] as const) {
            const reach = Math.max(...members.map((v) => v.position.distanceTo(keep.position)));
            if (!(reach <= lens)) continue;
            // Edges at the kept corner first, then between two others onto the one nearer it, until none is left.
            const inside = (x: HalfEdge) => !!x.twin && x.vertex !== originOf(x) && members.includes(x.vertex) && members.includes(originOf(x));
            for (let pass = 0; pass < members.length; pass++) {
                const all = [...mesh.halfEdges.values()].filter(inside);
                const h = all.find((x) => x.vertex === keep || originOf(x) === keep) ?? all[0];
                if (!h) break;
                const [x0, x1] = [originOf(h), h.vertex];
                const hold = x0 === keep || (x1 !== keep && x0.position.distanceTo(keep.position) <= x1.position.distanceTo(keep.position)) ? x0 : x1;
                if (!contractEdge(mesh, h, hold, hold === x0 ? x1 : x0, reach + tol)) break;
                n++;
            }
            const done = new Map<EdgeCurve, EdgeCurve>();
            for (const h of mesh.halfEdges.values()) {
                if (!h.twin || (h.vertex !== keep && originOf(h) !== keep)) continue;
                const c = done.get(h.curve) ?? arcOntoEnds(h.curve, originOf(h), h.vertex, reach + tol);
                done.set(h.curve, c); h.curve = c; h.twin.curve = c; h.paramTrim = undefined; h.twin.paramTrim = undefined;
            }
        }
    }
    return n;
}
