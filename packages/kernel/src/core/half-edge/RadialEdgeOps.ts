/**
 * ADR-110 phase 3 — operations on an edge with more than one use.
 *
 * An edge is one or more USES (twin pairs). Where three or more faces meet
 * on one edge, `radialNext` stores the ring of their half-edges in the
 * order the faces are met turning about the edge (ADR-110 D1/D2). This
 * module is what keeps that ring when an operation changes the edge:
 *
 * - {@link addEdgeUse} joins a use (a sheet's or another shell's own copy
 *   of the edge) onto the edge, at its angle;
 * - {@link settleRadialRings} puts a ring right after faces or uses left
 *   it: a member without a face leaves the ring, a use with no face left
 *   is deleted, two faces that remain and run opposite ways become one use
 *   again (ADR-110 D3), and an edge with one use stores nothing (D9);
 * - {@link reconcileFans} gives every fan at a vertex a way back from
 *   `v.halfEdge` (ADR-110 D4): a fan no edge with more than one use joins
 *   to another is merged into the fan whose sector its edges leave
 *   through;
 * - {@link splitOtherUses} / {@link mergeOtherUses}: `splitEdge` and
 *   `killVertex` on every use (D6);
 * - {@link resortEdgeRing}: a member whose face changed (an extrusion's
 *   side wall took a face's place) goes to its new angle;
 * - the counts of ADR-110 D5 (the cover and the complex, `b₀`, `b₂`) and
 *   validator rule 30;
 * - phase 4 (drawing makes a second use): {@link joinRecordedUse} /
 *   {@link joinRecordedSheets} join a sheet edge onto the solid edge it
 *   was recorded against (the drawing path's sheet, and the interim
 *   build's sheets on load, ADR-110 ruling 8); {@link freeCopyOfEdge} gives an
 *   operation that builds a face on an edge with no free side (Skin, the
 *   Offset ladder's fin) a free copy to build on and join.
 *
 * The angle of a face about the edge is read at the edge's midpoint, in
 * the plane normal to the edge there: the face's tangent `t = n × e` (its
 * front normal crossed with the member's own direction points into the
 * face). The stored order is cyclic and its sense (right- or left-handed
 * about the edge) is read off the geometry where it matters, so a ring
 * stays valid whichever way its edge's canonical half runs.
 *
 * Lazy: reached through `RadialRingCore` (registered by `RadialRing.ts`).
 *
 * @module
 */
import { nearestEdgeBetween } from './NearestEdgeBetween';
import { newHalfEdge } from './KernelJournal';
import { Vector3 } from '../math/linear';
import { newEntityId } from './EntityId';
import type { ArcCurve, EdgeCurve } from './EdgeCurve';
import { pointOnArc, pointToArcAngle } from '../math/ArcMath';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { keepEdgeCurves } from './EdgeCurvesKept';
import { captureStoredRing, collectRadialRing, collectVertexFans, edgeStoresRadialRing, isRingCorruption, meshStoresRadialRing, registerRadialEdgeOps } from './RadialRingCore';
import { pairingPinchesAnEnd } from './RadialPairPinch';
import { foldsAgain, pairUsesAgain, type UsePairing } from './RadialPairing';
import { ccw, edgeFrame, firstCrossingAlongEdge, joinScale, joinSidesAt, frontNormalNear, memberAngles, memberSign, radialSense } from './RadialAngles';
import { joinLineCopies } from './SlitCopies';
import { partsToCount } from './ComplexParts';
import { meshEffectiveHoleCount } from './FaceRegion';
import { collectVertexRing, isDetachedWire as isDetachedWireOf, removeFromRing, spliceRings, threadVertexFromRing, writeRingFromThreading } from './VertexRing';
import { tessellateHalfEdge } from './EdgeTessellation';
import { TOLERANCES } from '../math/KernelTolerances';
import { closedShellFaceList, findSolidShells, meshUnionOfParts, sketchPartOf, solidPartOf } from './DisjointShells';
import { restoreSplitDowngrade } from './SplitDescriptorMemo';
import { halfEdgeToMeshGL, type MeshGLGridReport } from './MeshGLConverter';
import { outgoingEdgeDirection } from './FanGeometry';
import { linkEdgePairAtVertex, resortFan, resortVertexRingByScan } from './VertexFanSort';
import { rejoinWireEnds } from './CarriedWireEnds';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { linkNext } from './LinkSplice'; import * as libm from '../math/fdlibm';

/**
 * Why {@link addEdgeUse} or a ring insertion was refused. Since ADR-110
 * phase 4 the drawing path catches it and keeps the face a separate sheet.
 *
 * @internal
 */
export class EdgeUseRejection extends Error {
    readonly reason: 'not-coincident' | 'curve-differs' | 'no-face' | 'tied-angle' | 'no-angle' | 'overlapping-use' | 'same-edge' | 'crosses-face' | 'folds-over';

    constructor(reason: EdgeUseRejection['reason'], detail: string) {
        super(`addEdgeUse: ${detail}`);
        this.name = 'EdgeUseRejection';
        this.reason = reason;
    }
}

/**
 * Where `x` goes in `ring` (members of one edge in stored order): the
 * index to insert it at, so the ring stays in angular order. Throws
 * {@link EdgeUseRejection} on a tie.
 */
function insertionIndex(mesh: HalfEdgeMesh, ring: readonly HalfEdge[], x: HalfEdge): number {
    const angles = memberAngles(mesh, [...ring, x]);
    if (!angles) throw new EdgeUseRejection('no-angle', /* internal */ `the face of half-edge ${x.id} has no direction at the edge`);
    const tie = TOLERANCES.radialAngleTie;
    const ax = angles[ring.length];
    const sense = radialSense(mesh, ring);
    if (sense === 0) throw new EdgeUseRejection('no-angle', /* internal */ 'the stored ring is not in angular order');
    const ordered = angles.slice(0, ring.length).map((a, i) => ({ a: sense === 1 || i === 0 ? a : 2 * Math.PI - a, i }));
    // The faces already on the edge must leave it at distinct angles: two
    // that read as one (a coplanar fold the edge already carries) leave
    // nowhere to put a third face, and a ring of two is in order either
    // way, so `radialSense` does not see it.
    for (let i = 1; i < ordered.length; i++) {
        const gap = Math.abs(ordered[i].a - ordered[0].a);
        if (gap <= tie || 2 * Math.PI - gap <= tie) {
            throw new EdgeUseRejection('no-angle', /* internal */ 'the faces already on the edge leave it at one angle');
        }
    }
    const axs = sense === 1 ? ax : (ax === 0 ? 0 : 2 * Math.PI - ax);
    for (const { a } of ordered) {
        const gap = Math.abs(a - axs);
        if (gap <= tie || 2 * Math.PI - gap <= tie) {
            throw new EdgeUseRejection('tied-angle', /* internal */ `the face of half-edge ${x.id} leaves the edge at the same angle as another face`);
        }
    }
    // Members in sense order have increasing `a` (0 first); insert after
    // the last member whose angle is below `x`'s.
    let at = ring.length;
    for (let i = 1; i < ordered.length; i++) {
        if (axs < ordered[i].a) { at = i; break; }
    }
    return at;
}

/**
 * Write `members` (face-bearing halves of one edge, in radial order) as
 * the edge's stored ring, or clear it when they span one use (D9: a
 * one-use edge stores nothing). Free halves of the edge (`others`) store
 * nothing either.
 *
 * @internal
 */
export function linkRing(members: readonly HalfEdge[], others: Iterable<HalfEdge> = []): void {
    const uses = new Set<HalfEdge>();
    for (const m of members) uses.add(m.twin && uses.has(m.twin) ? m.twin : m);
    const store = uses.size >= 2;
    for (let i = 0; i < members.length; i++) {
        members[i].radialNext = store ? members[(i + 1) % members.length] : null;
    }
    for (const o of others) if (!o.face) o.radialNext = null;
    if (!store) for (const m of members) if (m.twin) m.twin.radialNext = null;
}

// ---------------------------------------------------------------------------
// Fans at a vertex.
// ---------------------------------------------------------------------------

/** Every half-edge leaving `v`, by a scan of the mesh. O(H). */
function outgoingAt(mesh: HalfEdgeMesh, v: Vertex): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) if (h.twin && h.twin.vertex === v) out.push(h);
    return out;
}

/** The cycle of `rotationNext` through `h`, tolerant (stops at a gap). */
function cycleOf(h: HalfEdge, bound: number): HalfEdge[] {
    const out: HalfEdge[] = [];
    let x: HalfEdge | null = h;
    let k = 0;
    while (x && k++ <= bound) {
        out.push(x);
        x = x.rotationNext;
        if (x === h) break;
    }
    return out;
}

/**
 * The fan of `fans` whose face sector the half-edge `w` (leaving the
 * vertex) lies in: in the face's plane and strictly inside its wedge at
 * the vertex. `-1` when none.
 */
/** @internal */
export function fanForDirection(mesh: HalfEdgeMesh, v: Vertex, fans: readonly HalfEdge[][], w: HalfEdge): number {
    const dir = outgoingEdgeDirection(mesh, v, w);
    for (let i = 0; i < fans.length; i++) {
        for (const h of fans[i]) {
            const face = h.twin?.face;
            const y = h.twin?.next;
            if (!face || !y || y === h) continue;
            const n = frontNormalNear(mesh, face, v.position);
            if (!n) continue;
            if (Math.abs(dir.dot(n)) > TOLERANCES.sheetParallel) continue;
            const dy = outgoingEdgeDirection(mesh, v, y);
            const dh = outgoingEdgeDirection(mesh, v, h);
            const wedge = ccw(dy, dh, n);
            const at = ccw(dy, dir, n);
            if (at > TOLERANCES.radialAngleTie && at < wedge - TOLERANCES.radialAngleTie) return i;
        }
    }
    return -1;
}

/**
 * Give every fan at `v` a way back from `v.halfEdge` (ADR-110 D4), after
 * an operation took uses or faces away there. The half-edges leaving `v`
 * are grouped: those of one fan reached from the anchor (through the
 * stored radial rings, `collectVertexFans`) are one group, and two are one
 * group when a face's loop passes from one to the other at `v` (an edge
 * that has just gone back to one use joins the two fans either side of
 * it). Then:
 *
 * - a group of wires alone (what is left of a fin once its face is gone)
 *   joins the group whose face sector its first edge leaves through, else
 *   the anchor's;
 * - a group with faces that no fan reached from the anchor holds (two
 *   shells that now meet only at this point: two boxes whose shared edge
 *   was erased) gets its own vertex at the same position: two shells that
 *   meet only at a vertex do not share it (ADR-034 property 4, ADR-110
 *   D4);
 * - each group whose members changed is sorted as one fan
 *   (`HalfEdgeMesh.resortFan`), which writes its ring and the threading
 *   through it.
 *
 * The anchor stays where it was when it is still a threaded half-edge
 * leaving `v`. O(H) (a scan for the vertex's edges).
 *
 * @internal
 */
export function reconcileFans(mesh: HalfEdgeMesh, v: Vertex): void {
    if (mesh.vertices.get(v.id) !== v) return;
    const out = outgoingAt(mesh, v);
    if (out.length === 0) { v.halfEdge = null; return; }
    const outSet = new Set(out), bound = mesh.loopWalkBound();
    const anchor0 = v.halfEdge && outSet.has(v.halfEdge) ? v.halfEdge : null;
    if (!anchor0) v.halfEdge = out.find((h) => !isDetachedWireOf(h)) ?? out[0];
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, bound, 'reconcileFans').map((f) => f.filter((h) => outSet.has(h)));
    } catch (e) {
        if (!isRingCorruption(e)) throw e;
        resortVertexRingByScan(mesh, v);
        return;
    }
    const reached = new Set<HalfEdge>();
    for (const f of fans) for (const h of f) reached.add(h);
    // Group: within a reached fan, and across a face's loop at `v`.
    const uf = new UnionFind<HalfEdge>(); for (const h of out) uf.find(h);
    for (const f of fans) for (let i = 1; i < f.length; i++) uf.union(f[0], f[i]);
    for (const h of out) {
        const x = h.twin;
        if (x && x.face && x.next && outSet.has(x.next)) uf.union(h, x.next);
    }
    const groups = new Map<HalfEdge, HalfEdge[]>();
    for (const h of out) {
        const r = uf.find(h);
        let g = groups.get(r);
        if (!g) groups.set(r, (g = []));
        g.push(h);
    }
    const all = [...groups.values()];
    const hasFace = (g: HalfEdge[]) => g.some((h) => h.face || h.twin?.face);
    const isReached = (g: HalfEdge[]) => g.some((h) => reached.has(h));
    const anchorGroup = all.find((g) => g.includes(v.halfEdge!)) ?? all[0];
    const homes = all.filter((g) => isReached(g) || g === anchorGroup);
    const changed = new Set<HalfEdge[]>();
    // Groups with faces nothing at `v` reaches: a vertex of their own, one for the groups an edge's stored uses join (each use runs between its ends; fuzz hunt 2f572970a6).
    const away = all.filter((g) => !homes.includes(g) && hasFace(g)), joined = new UnionFind<HalfEdge[]>(), groupOf = new Map<HalfEdge, HalfEdge[]>(), vertexOf = new Map<HalfEdge[], Vertex>();
    for (const g of away) for (const h of g) groupOf.set(h, g);
    for (const g of away) for (const h of g) if (edgeStoresRadialRing(h)) for (const m of collectRadialRing(h, bound, 'reconcileFans')) { const o = groupOf.get(m) ?? groupOf.get(m.twin!); if (o) joined.union(g, o); }
    for (const g of away) {
        const w = vertexOf.get(joined.find(g)) ?? mesh.addVertex(v.position.clone());
        if (!vertexOf.has(joined.find(g))) { vertexOf.set(joined.find(g), w); w.halfEdge = g.find((h) => !isDetachedWireOf(h)) ?? g[0]; if (v.tol !== undefined) w.tol = v.tol; }
        for (const h of g) h.twin!.vertex = w;
        resortFan(mesh, w, g);
    }
    // Wires alone: into the group whose sector they leave through.
    for (const g of all) {
        if (homes.includes(g) || hasFace(g)) continue;
        const i = fanForDirection(mesh, v, homes, g[0]);
        const home = homes[i >= 0 ? i : homes.indexOf(anchorGroup)];
        home.push(...g);
        changed.add(home);
    }
    // A group that holds more than one reached fan, or members of none.
    for (const g of homes) {
        const fansIn = fans.filter((f) => f.length > 0 && g.includes(f[0]));
        const members = fansIn.reduce((n, f) => n + f.length, 0);
        if (fansIn.length !== 1 || members !== g.length) changed.add(g);
    }
    for (const g of changed) resortFan(mesh, v, g);
    const keep = anchor0 ?? null;
    if (keep && mesh.halfEdges.get(keep.id) === keep && keep.twin?.vertex === v && !isDetachedWireOf(keep)) {
        v.halfEdge = keep;
    } else if (!v.halfEdge || v.halfEdge.twin?.vertex !== v) {
        v.halfEdge = anchorGroup.find((h) => h.twin?.vertex === v && !isDetachedWireOf(h)) ?? anchorGroup[0];
    }
}

// ---------------------------------------------------------------------------
// Joining a use.
// ---------------------------------------------------------------------------

/**
 * Whether the curves of `a` and `b` (halves spanning the same ends)
 * coincide: both straight; two arcs on one circle (center, radius and
 * plane within `tol`); else every render sample of each lies on the
 * other's render polyline within its chord sag (`2 × deviation`) plus
 * `tol`.
 */
function curvesCoincide(mesh: HalfEdgeMesh, a: HalfEdge, b: HalfEdge, tol: number): boolean {
    const ca = a.curve, cb = b.curve;
    if (ca === cb) return true;
    if (ca.type === 'line' || cb.type === 'line') return ca.type === cb.type;
    if (ca.type === 'arc' && cb.type === 'arc') {
        return ca.center.distanceTo(cb.center) <= tol
            && Math.abs(ca.radius - cb.radius) <= tol
            && 1 - Math.abs(ca.normal.dot(cb.normal)) <= TOLERANCES.tangentParallelism;
    }
    const pa = tessellateHalfEdge(a, undefined, mesh);
    const pb = tessellateHalfEdge(b, undefined, mesh);
    const sag = (poly: readonly Vector3[]): number => {
        let m = 0;
        for (let i = 0; i + 1 < poly.length; i++) m = Math.max(m, poly[i].distanceTo(poly[i + 1]));
        return m;
    };
    const near = (p: Vector3, poly: readonly Vector3[], within: number): boolean => {
        for (let i = 0; i + 1 < poly.length; i++) {
            const s = poly[i], e = poly[i + 1];
            const se = e.clone().sub(s);
            const l2 = se.lengthSq();
            const t = l2 > 0 ? Math.min(1, Math.max(0, p.clone().sub(s).dot(se) / l2)) : 0;
            if (s.clone().addScaledVector(se, t).distanceTo(p) <= within) return true;
        }
        return false;
    };
    // A sample lies within a chord's sag of the other polyline; a chord's
    // sag is at most a quarter of its length, so half the longest chord
    // bounds it.
    const wa = tol + sag(pb) / 2, wb = tol + sag(pa) / 2;
    return pa.every((p) => near(p, pb, wa)) && pb.every((p) => near(p, pa, wb));
}

/**
 * Re-point every half-edge headed at `from` to `to`, and delete `from`.
 * The half-edges keep their rings: `from`'s fans become fans of `to`.
 */
function mergeVertexInto(mesh: HalfEdgeMesh, from: Vertex, to: Vertex): void {
    if (from === to) return;
    for (const h of mesh.halfEdges.values()) if (h.vertex === from) h.vertex = to;
    mesh.spatialIndex.remove(from.id);
    mesh.vertices.delete(from.id);
    if (!to.halfEdge) to.halfEdge = from.halfEdge;
    if ((from.tol ?? 0) > (to.tol ?? 0)) to.tol = from.tol; // the curves that ended at `from` end at `to` within its band (ADR-126)
}

/**
 * Would `repair` part the two faces of a use of the edge (`ring`, its
 * members before the new use, and the new use when it has two faces)
 * that belong to a closed shell? A shell is
 * found by `twin` walks (`findSolidShells`), so a closed shell whose use
 * is parted stops being a solid for the compositor, the Booleans and
 * Solidify. On an edge with a solid's two faces, a face inside the solid
 * and one outside it, no pairing keeps them together: the solid's faces
 * are not radially next to each other. The caller refuses, and the new
 * face stays a sheet of its own (decision 2026-10-24, plan 110 §4.3
 * follow-ups). O(H), run only when the ring must be paired again.
 */
function opensAClosedShell(mesh: HalfEdgeMesh, ring: readonly HalfEdge[], repair: UsePairing): boolean {
    const kept = new Set<HalfEdge>();
    for (const [x, y] of repair.pairs) if (x.twin === y) kept.add(x).add(y);
    const parted = ring.filter((m) => m.face && m.twin?.face && !kept.has(m));
    if (parted.length === 0) return false;
    const { solids } = findSolidShells(mesh);
    return parted.some((m) => solids.some((s) => s.has(m.face!.id) && s.has(m.twin!.face!.id)));
}

/**
 * Group the half-edges leaving `v` into fans by the face loops through
 * `v` (two are one fan when a face's loop passes from one to the other
 * there), after the uses of an edge at `v` were paired again: the face
 * loops are as they were, but which fan a face sector belongs to, and
 * where each fan's free side runs, changed. A fan whose face sectors form
 * one run (closed, or open with one free gap) is threaded by hand: the
 * free half ending the run leads to the half-edge starting it. Its ring
 * is then written from the threading. A vertex with a fan of more than
 * one run, or with wires, is sorted instead (`HalfEdgeMesh.resortFan`):
 * only geometry can order those. The anchor stays where it was when it
 * is still a threaded half-edge leaving `v`. O(H).
 */
function refanByFaces(mesh: HalfEdgeMesh, v: Vertex, on?: readonly HalfEdge[]): void {
    if (mesh.vertices.get(v.id) !== v) return;
    const out = outgoingAt(mesh, v);
    if (out.length === 0) { v.halfEdge = null; return; }
    const outSet = new Set(out);
    const uf = new UnionFind<HalfEdge>();
    for (const h of out) uf.find(h);
    // `after.get(h)`: the half-edge the face sector after `h` leads to.
    const after = new Map<HalfEdge, HalfEdge>();
    const before = new Set<HalfEdge>();
    for (const h of out) {
        const x = h.twin;
        if (x && x.face && x.next && outSet.has(x.next)) {
            uf.union(h, x.next);
            after.set(h, x.next);
            before.add(x.next);
        }
    }
    const groups = new Map<HalfEdge, HalfEdge[]>();
    for (const h of out) {
        const r = uf.find(h);
        let g = groups.get(r);
        if (!g) groups.set(r, (g = []));
        g.push(h);
    }
    const all = partUnlinkedGroups(mesh, v, [...groups.values()], (g) => !!on?.some((m) => g.includes(m) || g.includes(m.twin!)));
    const hasFace = (g: HalfEdge[]) => g.some((h) => h.face || h.twin?.face);
    const anchor0 = v.halfEdge;
    // Each fan's open run: from the half-edge no face sector leads to, on
    // through face sectors to one whose sector after it is free.
    const gaps: Array<[HalfEdge, HalfEdge]> = [];
    let sort = all.length < groups.size || all.some((g) => !hasFace(g));
    for (const g of all) {
        if (sort) break;
        const starts = g.filter((h) => !before.has(h));
        if (starts.length === 0) continue; // closed: every sector a face
        if (starts.length > 1) { sort = true; break; }
        let e = starts[0];
        for (let k = 0; k <= g.length && after.has(e); k++) e = after.get(e)!;
        if (after.has(e) || !e.twin) { sort = true; break; }
        gaps.push([e.twin, starts[0]]);
    }
    if (sort) {
        const fans = all.filter(hasFace);
        for (const g of fans) resortFan(mesh, v, g);
        const changed = new Set<HalfEdge[]>();
        for (const g of all) {
            if (hasFace(g)) continue;
            const i = fans.length > 0 ? fanForDirection(mesh, v, fans, g[0]) : -1;
            const home = fans[Math.max(0, i)] ?? g;
            if (home !== g) home.push(...g);
            changed.add(home);
        }
        for (const g of changed) resortFan(mesh, v, g);
    } else {
        for (const [x, s] of gaps) linkNext(x, s);
        writeRingFromThreading(out);
    }
    if (anchor0 && mesh.halfEdges.get(anchor0.id) === anchor0 && anchor0.twin?.vertex === v && !isDetachedWireOf(anchor0)) {
        v.halfEdge = anchor0;
    } else {
        const left = all.flat();
        v.halfEdge = left.find((h) => !isDetachedWireOf(h)) ?? left[0];
    }
}

/**
 * `groups`, the half-edges leaving `v` by the faces through it, less those
 * with faces that no edge of several uses links to the group `keep` picks:
 * each set of those gets a vertex of its own at the point, as in
 * {@link reconcileFans}, for a walk from `v`'s first edge does not come to
 * it (sheets that met there in one ring, or along an edge now one use).
 * @internal
 */
export function partUnlinkedGroups(mesh: HalfEdgeMesh, v: Vertex, groups: HalfEdge[][], keep: (g: readonly HalfEdge[]) => boolean): HalfEdge[][] {
    // (Checked before any radial ring is read, and rings read as stored: one being rebuilt round `v` may not close
    // yet, a half the plane's sync just gave a face not in it, and a walk from that half would not return.)
    const faced = groups.filter((g) => g.some((h) => h.face || h.twin?.face));
    if (faced.length < 2) return groups;
    const groupOf = new Map<HalfEdge, HalfEdge[]>(groups.flatMap((g) => g.map((h) => [h, g] as const)));
    const linked = new UnionFind<HalfEdge[]>();
    for (const [h, g] of groupOf) for (const x of captureStoredRing(h)?.members.flatMap((m) => [m, m.twin!]) ?? [h, h.twin!]) if (groupOf.has(x)) linked.union(g, groupOf.get(x)!);
    const home = linked.find(faced.find(keep) ?? faced[0]);
    const apart = new Map<HalfEdge[], HalfEdge[][]>();
    for (const g of faced.filter((f) => linked.find(f) !== home)) {
        apart.set(linked.find(g), [...(apart.get(linked.find(g)) ?? []), g]);
    }
    // (A loose line goes with the sheet it lies in.)
    const lines = apart.size === 0 ? [] : groups.filter((g) => {
        const i = faced.includes(g) ? -1 : fanForDirection(mesh, v, faced, g[0]);
        return i >= 0 && linked.find(faced[i]) !== home && faced[i].push(...g) > 0;
    });
    for (const part of apart.values()) {
        const w = mesh.addVertex(v.position.clone());
        if (v.tol !== undefined) w.tol = v.tol;
        for (const h of part.flat()) h.twin!.vertex = w;
        w.halfEdge = part[0].find((h) => !isDetachedWireOf(h)) ?? part[0][0];
        for (const g of part) resortFan(mesh, w, g);
    }
    return groups.filter((g) => !lines.includes(g) && !apart.has(linked.find(g)));
}

/** Whether the walk from `v`'s first edge comes to every edge leaving it. */
function reachesAll(mesh: HalfEdgeMesh, v: Vertex): boolean {
    return collectVertexFans(v, mesh.loopWalkBound(), 'pairAs').flat().length === outgoingAt(mesh, v).length;
}

/** Pair the faces on an edge as `repair` says: `members` its face-bearing halves in radial order, `ends` its vertices. */
function pairAs(mesh: HalfEdgeMesh, members: readonly HalfEdge[], repair: UsePairing, ends: readonly Vertex[]): void {
    for (const [x, y] of repair.pairs) { x.twin = y; y.twin = x; }
    for (const [m, f] of repair.alone) { m.twin = f; f.twin = m; }
    deleteHalves(mesh, repair.drop);
    linkRing(members, repair.alone.map(([, f]) => f));
    // The face loops are as they were; the ring at each end follows
    // them across the new pairs (each fan now folds from one face onto
    // the one it pairs with).
    writeRingFromThreading(members);
    // Free halves left or changed partner: the fans at each end are grouped
    // again by their faces and sorted. So are fans only a use now gone linked.
    const changed = repair.drop.length > 0 || repair.alone.length > 0;
    for (const v of ends) if (changed || !reachesAll(mesh, v)) refanByFaces(mesh, v, members);
}

/**
 * ADR-110 D3 — join `use` (a twin pair spanning two other vertices that
 * lie on `target`'s ends, with a face on at least one half: a sheet's or
 * another shell's own copy of the edge) onto `target`'s edge as a new
 * use. Its end vertices are merged into `target`'s (their fans become
 * more fans of `target`'s vertices, D4), it takes `target`'s curve
 * object (D6), and its face-bearing halves go into the radial ring at
 * their angles (D2). Returns `use`.
 *
 * Throws {@link EdgeUseRejection}, changing nothing, when the ends or the
 * curves do not coincide, when `use` has no face, when it is already a
 * use of the edge, or when a face of `use` leaves the edge at the same
 * angle as one already on it (an overlap, ADR-108 D3) or passes through
 * one along the edge (`crossesAlongEdge`), or when a use with
 * two faces would not have them radially next to each other and no new
 * pairing of the faces can carry the ring ({@link pairUsesAgain}).
 * Where one can, the faces pair again (D3; decisions 2026-10-20 for
 * two sheets crossing along the edge, 2026-10-24 in general): a sheet
 * drawn through a ground face, half above and half below, folds each half
 * onto the ground face it runs against.
 *
 * Phase 4's face detection calls this on the loop a gesture closes along
 * an edge with a full use (ADR-110 Q8). `fold`: free sides pair too.
 *
 * @internal
 */
export function addEdgeUse(mesh: HalfEdgeMesh, target: HalfEdge, use: HalfEdge, fold = false): HalfEdge {
    const tt = target.twin;
    const ut = use.twin;
    if (!tt || !ut) throw new EdgeUseRejection('not-coincident', /* internal */ 'a half-edge has no twin');
    if (!use.face && !ut.face) throw new EdgeUseRejection('no-face', /* internal */ 'the use has no face');
    const bound = mesh.loopWalkBound();
    const ring = collectRadialRing(target, bound, 'addEdgeUse');
    const allHalves = new Set<HalfEdge>();
    for (const m of ring) { allHalves.add(m); if (m.twin) allHalves.add(m.twin); }
    allHalves.add(target); allHalves.add(tt);
    if (allHalves.has(use) || allHalves.has(ut)) throw new EdgeUseRejection('same-edge', /* internal */ 'the use is already on the edge');
    const A = tt.vertex, B = target.vertex;
    const U0 = ut.vertex, U1 = use.vertex; // use runs U0 → U1
    const frame = edgeFrame(mesh, target);
    const scale = frame?.scale ?? joinScale(0, A.position);
    const tol = TOLERANCES.radialJoinRel * scale;
    const selfLoop = A === B;
    if (selfLoop !== (U0 === U1)) throw new EdgeUseRejection('not-coincident', /* internal */ 'one is a self-loop and the other is not');
    // `same`: the half of `use` that runs the way `target` does.
    let same: HalfEdge;
    if (selfLoop) {
        if (U0.position.distanceTo(A.position) > tol) throw new EdgeUseRejection('not-coincident', /* internal */ 'the ends do not coincide');
        same = use; // settled by the curves' own sense below
    } else if (U0.position.distanceTo(A.position) <= tol && U1.position.distanceTo(B.position) <= tol) {
        same = use;
    } else if (U0.position.distanceTo(B.position) <= tol && U1.position.distanceTo(A.position) <= tol) {
        same = ut;
    } else {
        throw new EdgeUseRejection('not-coincident', /* internal */ 'the ends do not coincide');
    }
    if (!curvesCoincide(mesh, target, same, tol)) {
        throw new EdgeUseRejection('curve-differs', /* internal */ 'the curves do not coincide');
    }
    // Every use of `use`'s own edge comes along: its ends are merged into
    // the edge's, so each of them is a use of the edge too. Left out of
    // the ring, one kept a stored successor on a ring it was no longer in,
    // and the next walk round the edge never came back to it.
    const incoming = new Set<HalfEdge>([use, ut]);
    if (edgeStoresRadialRing(use)) {
        if (selfLoop) throw new EdgeUseRejection('overlapping-use', /* internal */ 'the self-loop use has uses of its own');
        for (const m of collectRadialRing(use, bound, 'addEdgeUse')) {
            incoming.add(m);
            if (m.twin) incoming.add(m.twin);
        }
        for (const x of incoming) {
            if (allHalves.has(x)) throw new EdgeUseRejection('same-edge', /* internal */ 'the use is already on the edge');
        }
    }

    // The new ring, before anything moves: the edge's members, then each
    // face-bearing half of `use` at its angle. Angles are read with the
    // use's halves where they are (their ends coincide with the edge's).
    const members = [...ring];
    const added: HalfEdge[] = [];
    for (const x of incoming) {
        if (!x.face) continue;
        const at = insertionIndex(mesh, members, x);
        members.splice(at, 0, x);
        added.push(x);
    }
    // What is stored must be what rule 29 accepts: the members in angular
    // order, in one sense or the other.
    if (members.length >= 3 && radialSense(mesh, members) === 0) {
        throw new EdgeUseRejection('tied-angle', /* internal */ 'the faces on the edge would not be in angular order');
    }
    // That order, read at the midpoint, holds along the edge only if no new face passes through one there.
    const crossing = firstCrossingAlongEdge(mesh, target, added, ring);
    if (crossing) throw new EdgeUseRejection(crossing[2] === 'folds' ? 'folds-over' : 'crosses-face', /* internal */ `the face of ${crossing[0].id} passes through that of ${crossing[1].id} along the edge`);
    // Each use with two faces must keep them radially next to each other
    // (rule 29). Where a new face lands between the two faces of a use,
    // or the new use's own two faces would lie apart, the faces on the
    // edge pair again (decision 2026-10-24, ADR-110 D3): each with a
    // radial neighbor that runs the other way, as many pairs as the ring
    // allows, keeping the pairs that exist where it can. Two sheets
    // crossing along the edge (decision 2026-10-20, "Join them") are
    // one case: the crossing becomes two uses, each a fold of one sheet
    // onto the other. A sheet drawn through a ground face, half above
    // and half below, is another: each half folds onto the ground on its
    // side. A face left without a partner keeps a free half running the
    // other way; free halves left over are deleted.
    const n = members.length;
    const runsAB = (h: HalfEdge): boolean => (incoming.has(h) ? h.vertex === same.vertex : h.vertex === B);
    let broken = false;
    for (let i = 0; i < n && !broken; i++) {
        const t = members[i].twin;
        const j = t ? members.indexOf(t) : -1;
        if (j >= 0 && (i + 1) % n !== j && (j + 1) % n !== i) broken = true;
    }
    let repair: UsePairing | null = null;
    const free = [...allHalves, ...incoming].filter((h) => !h.face);
    const shell = use.face && ut.face ? [...ring, use] : ring;
    if (fold && !selfLoop && (broken || foldsAgain(mesh, members, runsAB))) {
        // (Better, not needed: a closed shell stays as it is.)
        repair = pairUsesAgain(members, free, runsAB, mesh);
        if (repair && opensAClosedShell(mesh, shell, repair)) repair = null;
    }
    if (broken) {
        repair ??= selfLoop ? null : pairUsesAgain(members, free, runsAB);
        // The use's own two faces count as much as the edge's: a solid
        // edge laid onto a sheet's (a sheet through a box, the crossing
        // joined from the sheet's side) is parted the same way.
        if (repair && opensAClosedShell(mesh, shell, repair)) {
            throw new EdgeUseRejection(
                'overlapping-use',
                /* internal */ 'pairing the faces again would open the closed shell on the edge',
            );
        }
        if (!repair) {
            const i = members.findIndex((m) => {
                const j = m.twin ? members.indexOf(m.twin) : -1;
                const k = members.indexOf(m);
                return j >= 0 && (k + 1) % n !== j && (j + 1) % n !== k;
            });
            throw new EdgeUseRejection(
                'overlapping-use',
                /* internal */ added.includes(members[i])
                    ? 'the use\'s two faces would not be radially next to each other'
                    : `the faces of the use ${members[i].id} would no longer be radially next to each other`,
            );
        }
    }

    // Merge the ends, share the curve, link the ring.
    if (selfLoop) {
        mergeVertexInto(mesh, U0, A);
    } else if (same === use) {
        mergeVertexInto(mesh, U0, A);
        mergeVertexInto(mesh, U1, B);
    } else {
        mergeVertexInto(mesh, U0, B);
        mergeVertexInto(mesh, U1, A);
    }
    for (const h of incoming) {
        h.curve = target.curve;
        const start = h.twin!.vertex.position;
        mesh.spatialIndex.update({ id: h.id, position: start, type: 'edge', start, end: h.vertex.position });
    }
    for (const h of incoming) invalidateFaceSimpleCache(mesh, h.face);
    if (repair) {
        pairAs(mesh, members, repair, [A, B]);
        return use;
    }
    linkRing(members, incoming);
    if (!target.face && !tt.face) {
        // (A line no face is on is no use of the edge: the sheet's edge takes its place.)
        deleteHalves(mesh, [target, tt]);
        for (const v of selfLoop ? [A] : [A, B]) refanByFaces(mesh, v, [use]);
    }
    return use;
}

// ---------------------------------------------------------------------------
// Keeping a ring after faces or uses leave it.
// ---------------------------------------------------------------------------

/**
 * A stored ring as it was before an operation changed it: its members in
 * order and the edge's end vertices. Captured by `RadialRingCore` (the
 * stale `radialNext` pointers still walk it afterwards, but a deleted
 * member's successor may be gone).
 *
 * @internal
 */
export interface RadialRecord {
    members: HalfEdge[];
    ends: Vertex[];
}

/**
 * Delete the half-edges `xs` (both halves of a use, or the free halves of
 * two uses being paired): out of their vertex rings, the maps and the
 * index. Returns the ring predecessor of each, whose fan the caller
 * re-sorts (the threading there pointed at the deleted halves).
 */
function deleteHalves(mesh: HalfEdgeMesh, xs: readonly HalfEdge[]): HalfEdge[] {
    const preds: HalfEdge[] = [];
    for (const x of xs) {
        const p = removeFromRing(x);
        if (p && !xs.includes(p)) preds.push(p);
        x.radialNext = null;
        const v = x.twin?.vertex;
        if (v && v.halfEdge === x) v.halfEdge = p && !xs.includes(p) ? p : null;
    }
    for (const x of xs) {
        mesh.spatialIndex.remove(x.id);
        mesh.halfEdges.delete(x.id);
    }
    return preds;
}

/**
 * Re-sort the fan of each of `preds` that is still in the mesh: their
 * threading pointed at half-edges just deleted. `sortEdgesAtVertex`
 * writes the ring and the threading through the vertex again. Keeps the
 * vertex's anchor where it was when it is still there.
 */
function resortFansOf(mesh: HalfEdgeMesh, preds: readonly HalfEdge[]): void {
    const bound = mesh.loopWalkBound();
    const done = new Set<HalfEdge>();
    for (const p of preds) {
        if (done.has(p) || mesh.halfEdges.get(p.id) !== p || !p.twin) continue;
        const v = p.twin.vertex;
        let fan: HalfEdge[];
        try {
            fan = collectVertexRing(v, bound, 'settleRadialRings', p);
        } catch (e) {
            if (!isRingCorruption(e)) throw e;
            continue;
        }
        for (const x of fan) done.add(x);
        resortFan(mesh, v, fan);
    }
}

/**
 * Put right the stored rings of `records` after faces or uses left them
 * (ADR-110 D3, D9):
 *
 * - a member with no face is not in the ring;
 * - a use with no face left, on an edge with a use that still has one, is
 *   deleted (a wire coincident with an edge is not a use of it);
 * - where no use has a face, one is kept, as a wire;
 * - two faces left on two uses that run opposite ways become one use (the
 *   free halves are deleted and the two faces' halves twinned), D3;
 * - an edge with one use stores nothing.
 *
 * The fans at each end of an edge that lost a use are reconciled
 * ({@link reconcileFans}). Records whose members are all gone are skipped.
 *
 * @internal
 */
export function settleRadialRings(mesh: HalfEdgeMesh, records: readonly RadialRecord[]): void {
    settle(mesh, records);
}

function settle(mesh: HalfEdgeMesh, records: readonly RadialRecord[]): void {
    const touched = new Set<Vertex>();
    const done = new Set<HalfEdge>();
    const dirty: HalfEdge[] = [];
    const regroup = new Set<Vertex>();
    const pairingToo = pairedTogether(mesh, records);
    for (const rec of records) {
        const live = (x: HalfEdge | null): x is HalfEdge => !!x && mesh.halfEdges.get(x.id) === x;
        const halves: HalfEdge[] = [];
        for (const m of rec.members) {
            for (const x of [m, m.twin]) if (live(x) && !halves.includes(x)) halves.push(x);
        }
        for (const v of rec.ends) touched.add(v);
        if (halves.some((x) => done.has(x))) continue;
        for (const x of halves) done.add(x);
        // Uses: pairs among the live halves.
        const uses: HalfEdge[] = [];
        for (const x of halves) {
            if (!x.twin || !live(x.twin) || x.twin.twin !== x) { x.radialNext = null; continue; }
            if (!uses.includes(x.twin)) uses.push(x);
        }
        if (uses.length === 0) continue;
        const withFace = uses.filter((u) => u.face || u.twin!.face);
        const free = uses.filter((u) => !u.face && !u.twin!.face);
        const drop = withFace.length > 0 ? free : free.slice(1);
        for (const u of drop) {
            touched.add(u.vertex);
            touched.add(u.twin!.vertex);
            dirty.push(...deleteHalves(mesh, [u, u.twin!]));
        }
        const kept = uses.filter((u) => !drop.includes(u));
        // Members with a face, in the old ring's order (a member that was
        // free before and has a face now goes where its twin was).
        const order: HalfEdge[] = [];
        for (const m of rec.members) {
            if (live(m) && m.face && !order.includes(m)) order.push(m);
            const t = m.twin;
            if (live(t) && t.face && !order.includes(t) && !rec.members.includes(t)) order.push(t);
        }
        for (const u of kept) for (const x of [u, u.twin!]) if (x.face && !order.includes(x)) order.push(x);
        // D3: two faces on two uses that run opposite ways pair again.
        if (kept.length === 2 && order.length === 2 && order[0].twin !== order[1]) {
            const [p, q] = order;
            const opposite = p.vertex === p.twin!.vertex
                ? oppositeSelfLoops(mesh, p, q)
                : p.vertex === q.twin!.vertex && q.vertex === p.twin!.vertex;
            if (opposite && !pairingPinchesAnEnd(mesh, p, q, pairingToo)) {
                const pf = p.twin!, qf = q.twin!;
                touched.add(p.vertex);
                touched.add(pf.vertex);
                // Where the two uses were in two fans at an end (the
                // halves leaving it, `p` and `qf` at p's origin, in two
                // ring cycles), the fans are one now: join the rings
                // there by the uses' own places in them rather than by
                // re-sorting the joined fan by angle, which a fan that
                // is not flat can get wrong (the tool soak's erase of a
                // box's bottom edge beside a tilted face: that face's
                // loop no longer closed).
                // An end where they were one fan already may be two now
                // (the pair closes part of it): grouped again by its faces.
                const selfLoop = p.vertex === pf.vertex;
                const atOrigin = !selfLoop && spliceFansAt(mesh, p, qf);
                const atEnd = !selfLoop && spliceFansAt(mesh, q, pf);
                const fromEnd = deleteHalves(mesh, [pf, qf]);
                p.twin = q;
                q.twin = p;
                p.radialNext = null;
                q.radialNext = null;
                const bound = mesh.loopWalkBound();
                if (atOrigin) threadVertexFromRing(pf.vertex, bound, 'settleRadialRings', p);
                else if (!selfLoop) regroup.add(pf.vertex);
                if (atEnd) threadVertexFromRing(p.vertex, bound, 'settleRadialRings', q);
                else if (!selfLoop) regroup.add(p.vertex);
                else dirty.push(...fromEnd);
                continue;
            }
        }
        // Everything else: the members with a face, in order.
        const freeHalves: HalfEdge[] = [];
        for (const u of kept) for (const x of [u, u.twin!]) if (!x.face) freeHalves.push(x);
        if (order.length === 0) {
            for (const x of freeHalves) x.radialNext = null;
            continue;
        }
        linkRing(order, freeHalves);
    }
    resortFansOf(mesh, dirty);
    for (const v of regroup) refanByFaces(mesh, v);
    for (const v of touched) reconcileFans(mesh, v);
}

/**
 * Join the ring cycle of `keep` and the ring cycle of `gone` (two
 * half-edges leaving one vertex along one edge, `gone` about to be
 * deleted) into one, by exchanging their ring successors: the joined
 * ring runs from `keep` on through what followed `gone`, and back
 * through what followed `keep`. Nothing changes, and `false` is
 * returned, when the two are already in one cycle (one fan) or a ring
 * does not close. The caller deletes `gone` (`removeFromRing`) and
 * writes the threading from the joined ring.
 */
function spliceFansAt(mesh: HalfEdgeMesh, keep: HalfEdge, gone: HalfEdge): boolean {
    if (keep.twin?.vertex !== gone.twin?.vertex) return false;
    const bound = mesh.loopWalkBound();
    let r: HalfEdge | null = keep.rotationNext ?? null;
    for (let k = 0; r && r !== keep; k++) {
        if (r === gone || k > bound) return false;
        r = r.rotationNext ?? null;
    }
    if (!r || !gone.rotationNext) return false;
    spliceRings(keep, gone);
    return true;
}

/**
 * The halves of the records whose edges each come out of the settle with
 * one face on each of two uses that run opposite ways: the edges D3 pairs
 * together (`pairingPinchesAnEnd` reads a pairing among them as one).
 */
function pairedTogether(mesh: HalfEdgeMesh, records: readonly RadialRecord[]): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    for (const rec of records) {
        const halves = new Set<HalfEdge>();
        for (const m of rec.members) for (const x of [m, m.twin]) if (x && mesh.halfEdges.get(x.id) === x) halves.add(x);
        const faced = [...halves].filter((x) => x.face);
        if (faced.length !== 2 || faced[0].twin === faced[1]) continue;
        const [p, q] = faced;
        if (p.vertex === p.twin?.vertex || p.vertex !== q.twin?.vertex || q.vertex !== p.twin?.vertex) continue;
        for (const x of halves) out.add(x);
    }
    return out;
}

/**
 * Whether two face-bearing self-loop halves on one circle run opposite
 * ways (read off their tessellations at the same point).
 */
function oppositeSelfLoops(mesh: HalfEdgeMesh, p: HalfEdge, q: HalfEdge): boolean {
    const frame = edgeFrame(mesh, p);
    if (!frame) return false;
    return memberSign(mesh, q, p, frame) === -1;
}

/**
 * After faces on an edge changed (an extrusion's side wall took a face's
 * place; a free half of a use was given a face, as a prism's bottom cap
 * gives one), re-read its ring: every half of every use that has a face,
 * in angular order about the edge (D2). A ring whose angles cannot be read
 * keeps its stored order with the new members appended.
 *
 * @internal
 */
export function resortEdgeRing(mesh: HalfEdgeMesh, h: HalfEdge): void {
    const rec = captureStoredRing(h);
    if (!rec) return;
    const halves: HalfEdge[] = [];
    for (const m of rec.members) for (const x of [m, m.twin]) if (x && !halves.includes(x)) halves.push(x);
    const members = halves.filter((x) => x.face);
    if (members.length === 0) { for (const x of halves) x.radialNext = null; return; }
    const angles = memberAngles(mesh, members);
    const order = angles
        ? members.map((m, i) => ({ m, a: angles[i] })).sort((x, y) => x.a - y.a).map((x) => x.m)
        : members;
    linkRing(order, halves);
}

/**
 * {@link resortEdgeRing}, and where the faces of a use are then no longer
 * next to each other (a face took the free half on the far side of a wall
 * standing there), pair the faces again (D3). The faces' loops are whole.
 *
 * @internal
 */
export function resortAndPair(mesh: HalfEdgeMesh, h: HalfEdge): void {
    resortEdgeRing(mesh, h);
    if (!edgeStoresRadialRing(h)) return;
    const ring = collectRadialRing(h, mesh.loopWalkBound(), 'resortAndPair');
    const n = ring.length;
    if (!ring.some((m, i) => m.twin!.face && ring[(i + 1) % n] !== m.twin && ring[(i + n - 1) % n] !== m.twin)) return;
    const [to, from] = [h.vertex, h.twin!.vertex];
    // (Not a ring whose angles cannot be read.)
    if (to === from || radialSense(mesh, ring) === 0) return;
    const free = ring.flatMap((m) => (m.twin!.face ? [] : [m.twin!]));
    const repair = pairUsesAgain(ring, free, (x) => x.vertex === to, mesh);
    if (repair) pairAs(mesh, ring, repair, [to, from]);
}

// ---------------------------------------------------------------------------
// splitEdge and killVertex on every use (D6).
// ---------------------------------------------------------------------------

/**
 * One half of each use of `h`'s edge other than `h`'s own, each running
 * the way `h` runs (read off the ends, or off the curve for a self-loop).
 * Empty on an edge with one use.
 *
 * @internal
 */
export function otherUsesRunningAs(mesh: HalfEdgeMesh, h: HalfEdge): HalfEdge[] {
    if (!h.radialNext && !h.twin?.radialNext) return [];
    const ring = collectRadialRing(h, mesh.loopWalkBound(), 'otherUsesRunningAs');
    const frame = edgeFrame(mesh, h);
    const seen = new Set<HalfEdge>([h]);
    if (h.twin) seen.add(h.twin);
    const out: HalfEdge[] = [];
    for (const m of ring) {
        if (seen.has(m)) continue;
        seen.add(m);
        if (m.twin) seen.add(m.twin);
        const sign = frame ? memberSign(mesh, m, h, frame) : (m.vertex === h.vertex ? 1 : -1);
        const same = sign === 1 ? m : m.twin;
        if (same) out.push(same);
    }
    return out;
}

/**
 * `HalfEdgeMesh.splitEdge` on the other uses of an edge it has just split
 * at `M`. `uses` are the other uses' halves running the way the split
 * edge ran (A → B), captured before the split; `curveAM` / `curveMB` are
 * the pieces the split gave the first use (shared by every use, D6);
 * `ringBefore` is the stored ring as it was. Each use `x` (A → B) / `x'`
 * keeps `x` for A → M and `x'` for B → M; two new halves take M → B and
 * M → A. Each piece's ring is the old one, member for member, in the same
 * order: a member that ran A → B is `x` on the first piece and its new
 * half on the second; one that ran B → A is the new half on the first and
 * itself on the second.
 *
 * @internal
 */
export function splitOtherUses(
    mesh: HalfEdgeMesh,
    first: { edge: HalfEdge; newEdge: HalfEdge; twin: HalfEdge; newTwin: HalfEdge },
    uses: readonly HalfEdge[],
    M: Vertex,
    curveAM: EdgeCurve,
    curveMB: EdgeCurve,
    ringBefore: readonly HalfEdge[],
): void {
    const A = first.edge.twin!.vertex;
    // piece1 / piece2 counterparts of each old half.
    const onFirst = new Map<HalfEdge, HalfEdge>();
    const onSecond = new Map<HalfEdge, HalfEdge>();
    onFirst.set(first.edge, first.edge);
    onSecond.set(first.edge, first.newEdge);
    onFirst.set(first.twin, first.newTwin);
    onSecond.set(first.twin, first.twin);
    for (const x of uses) {
        const xt = x.twin!;
        const B = x.vertex;
        const nx: HalfEdge = newHalfEdge({
            id: newEntityId(), vertex: B, twin: null, next: x.next, prev: x, rotationNext: null, radialNext: null,
            face: x.face, curve: curveMB,
        });
        const nxt: HalfEdge = newHalfEdge({
            id: newEntityId(), vertex: A, twin: null, next: xt.next, prev: xt, rotationNext: null, radialNext: null,
            face: xt.face, curve: curveAM,
        });
        mesh.halfEdges.set(nx.id, nx);
        mesh.halfEdges.set(nxt.id, nxt);
        // `x` keeps leaving A and `xt` keeps leaving B, with the ring
        // successors they had (each is its twin's `next`, unchanged).
        x.vertex = M;
        x.next = nx;
        x.twin = nxt;
        nxt.twin = x;
        xt.vertex = M;
        xt.next = nxt;
        xt.twin = nx;
        nx.twin = xt;
        if (nx.next) nx.next.prev = nx;
        if (nxt.next) nxt.next.prev = nxt;
        // At M the fan is the two halves leaving it: nx (M → B) and nxt
        // (M → A); the ring entry of a half is its twin's successor.
        nx.rotationNext = nxt;
        nxt.rotationNext = nx;
        x.curve = curveAM;
        nxt.curve = curveAM;
        nx.curve = curveMB;
        xt.curve = curveMB;
        onFirst.set(x, x);
        onSecond.set(x, nx);
        onFirst.set(xt, nxt);
        onSecond.set(xt, xt);
        for (const f of [x.face, xt.face]) invalidateFaceSimpleCache(mesh, f);
        for (const h of [x, xt, nx, nxt]) {
            const start = h.twin!.vertex.position;
            mesh.spatialIndex.update({ id: h.id, position: start, type: 'edge', start, end: h.vertex.position });
        }
    }
    const firstRing = ringBefore.map((m) => onFirst.get(m)).filter((x): x is HalfEdge => !!x && !!x.face);
    const secondRing = ringBefore.map((m) => onSecond.get(m)).filter((x): x is HalfEdge => !!x && !!x.face);
    const halves1 = [...onFirst.values()];
    const halves2 = [...onSecond.values()];
    linkRing(firstRing, halves1);
    linkRing(secondRing, halves2);
    void M;
}

/**
 * The fans at `v` other than `anchorFan`, each a use's two halves leaving
 * `v` (to `prev` and `next`, the anchor's two far ends): what
 * `killVertex` must rejoin with the anchor's. `null` when a fan is not
 * such a pair (so the vertex is not a pass-through of every use), or the
 * rings cannot be read.
 *
 * @internal
 */
export function otherUsesThrough(mesh: HalfEdgeMesh, v: Vertex, anchorFan: readonly HalfEdge[]): HalfEdge[][] | null {
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, mesh.loopWalkBound(), 'killVertex');
    } catch (e) {
        if (isRingCorruption(e)) return null;
        throw e;
    }
    if (fans.length <= 1) return [];
    if (anchorFan.length !== 2) return null;
    const ends = new Set(anchorFan.map((h) => h.vertex));
    const out: HalfEdge[][] = [];
    for (const f of fans) {
        if (f.includes(anchorFan[0])) continue;
        if (f.length !== 2 || !f.every((h) => ends.has(h.vertex)) || f[0].vertex === f[1].vertex) return null;
        out.push(f);
    }
    // Every leftover half-edge at `v` must be in a fan (no orphan).
    const inFans = new Set(fans.flat());
    for (const h of mesh.halfEdges.values()) if (h.twin?.vertex === v && !inFans.has(h)) return null;
    return out;
}

/**
 * `killVertex` on a use other than the first: `out` leaves the killed
 * vertex `v`, `out.prev` arrives at it; the use's two pieces become one
 * (the inverse of {@link splitOtherUses}). Returns the survivor that runs
 * `prev` → `next` (`out.prev`) and its twin.
 *
 * @internal
 */
export function mergeOneUse(mesh: HalfEdgeMesh, out: HalfEdge): { kept: HalfEdge; keptTwin: HalfEdge } | null {
    const hIn = out.prev;
    const outT = out.twin;
    const inT = hIn?.twin;
    if (!hIn || !outT || !inT) return null;
    const vNext = out.vertex;
    hIn.vertex = vNext;
    hIn.next = out.next;
    if (hIn.next) hIn.next.prev = hIn;
    outT.vertex = inT.vertex;
    outT.next = inT.next;
    if (outT.next) outT.next.prev = outT;
    hIn.twin = outT;
    outT.twin = hIn;
    const repoint = (dead: HalfEdge, survivor: HalfEdge) => {
        const face = dead.face;
        if (!face) return;
        if (face.outerLoop === dead) face.outerLoop = survivor;
        for (let i = 0; i < face.innerLoops.length; i++) if (face.innerLoops[i] === dead) face.innerLoops.splice(i, 1, survivor);
    };
    repoint(out, hIn);
    repoint(inT, outT);
    for (const x of [out, inT]) {
        x.radialNext = null;
        mesh.spatialIndex.remove(x.id);
        mesh.halfEdges.delete(x.id);
    }
    for (const h of [hIn, outT]) {
        const start = h.twin!.vertex.position;
        mesh.spatialIndex.update({ id: h.id, position: start, type: 'edge', start, end: h.vertex.position });
        invalidateFaceSimpleCache(mesh, h.face);
    }
    return { kept: hIn, keptTwin: outT };
}

// ---------------------------------------------------------------------------
// Counting (ADR-110 D5) and validator rule 30.
// ---------------------------------------------------------------------------

/**
 * The counts of ADR-110 D5.
 *
 * @internal
 */
export interface RadialCounts {
    /** The complex: each vertex and each edge once (isolated vertices skipped). */
    V: number;
    E: number;
    F: number;
    H: number;
    /** `V − E + F − H`. */
    chi: number;
    /** Components of the complex. */
    b0: number;
    /** Regions of space the faces enclose, from the face-side walk. */
    b2: number;
    /** `b₀ + b₂ − χ`. */
    b1: number;
    /** The cover: one vertex per fan, one edge per use. */
    coverV: number;
    coverE: number;
    /** `Σ(fans − 1)` over the vertices, `Σ(uses − 1)` over the edges. */
    extraFans: number;
    extraUses: number;
    /** Half-edges in no fan reached from their vertex's anchor. */
    orphanHalfEdges: number;
}

class UnionFind<T> {
    private parent = new Map<T, T>();
    find(x: T): T {
        let root = x;
        for (;;) {
            const p = this.parent.get(root);
            if (p === undefined) { this.parent.set(root, root); return root; }
            if (p === root) break;
            root = p;
        }
        let y = x;
        while (y !== root) {
            const p = this.parent.get(y) as T;
            this.parent.set(y, root);
            y = p;
        }
        return root;
    }
    union(a: T, b: T): void {
        const ra = this.find(a), rb = this.find(b);
        if (ra !== rb) this.parent.set(ra, rb);
    }
}

/**
 * The counts of ADR-110 D5 for `mesh`. `H` is the number of inner loops
 * (`effectiveHoles` overrides it, for the validator's count that skips a
 * hole a wire joins to the outline). O(H) plus one angle read per member
 * of each stored ring.
 *
 * `b₂` is read from a walk over face sides: at each edge, the region
 * between two faces met one after the other turning about it touches one
 * side of each, so those sides bound one region; a free half's face
 * wraps round the free edge, its two sides one region. The classes of
 * sides are the boundaries of the regions of space; per component, `b₂`
 * is their number less one.
 *
 * @internal
 */
export function radialCounts(mesh: HalfEdgeMesh, effectiveHoles?: number): RadialCounts {
    const bound = mesh.loopWalkBound();
    const incident = new Set<Vertex>();
    for (const h of mesh.halfEdges.values()) incident.add(h.vertex);
    const V = [...mesh.vertices.values()].filter((v) => incident.has(v) || v.halfEdge).length;
    const coverE = mesh.halfEdges.size / 2;
    const F = mesh.faces.size;
    let H = 0;
    for (const f of mesh.faces.values()) H += f.innerLoops.length;
    if (effectiveHoles !== undefined) H = effectiveHoles;

    // Edges and uses.
    const edgeSeen = new Set<HalfEdge>();
    let E = 0;
    let extraUses = 0;
    const ringOf = new Map<HalfEdge, HalfEdge[]>(); // every half → its edge's members
    for (const h of mesh.halfEdges.values()) {
        if (edgeSeen.has(h)) continue;
        const stored = !!h.radialNext || !!h.twin?.radialNext;
        let members: HalfEdge[];
        try {
            members = collectRadialRing(h, bound, 'radialCounts');
        } catch {
            members = [];
        }
        const halves = new Set<HalfEdge>([h]);
        if (h.twin) halves.add(h.twin);
        if (stored) for (const m of members) { halves.add(m); if (m.twin) halves.add(m.twin); }
        for (const x of halves) { edgeSeen.add(x); ringOf.set(x, members); }
        E++;
        extraUses += Math.max(0, halves.size / 2 - 1);
    }

    // Fans: every rotation cycle, and the fans reached from each anchor.
    const inCycle = new Set<HalfEdge>();
    let coverV = 0;
    for (const h of mesh.halfEdges.values()) {
        if (inCycle.has(h) || !h.twin) continue;
        coverV++;
        for (const x of cycleOf(h, bound)) inCycle.add(x);
        inCycle.add(h);
    }
    let reachable = 0;
    let fanCount = 0;
    for (const v of mesh.vertices.values()) {
        if (!v.halfEdge) continue;
        try {
            const fans = collectVertexFans(v, bound, 'radialCounts');
            fanCount += fans.length;
            for (const f of fans) reachable += f.length;
        } catch {
            // counted as orphans below
        }
    }
    let outgoing = 0;
    for (const h of mesh.halfEdges.values()) if (h.twin) outgoing++;
    const extraFans = coverV - [...mesh.vertices.values()].filter((v) => v.halfEdge).length;
    void fanCount;

    // b₀: components of the complex (through vertices, edges and faces).
    const uf = new UnionFind<object>();
    for (const h of mesh.halfEdges.values()) {
        uf.union(h, h.vertex);
        if (h.twin) uf.union(h, h.twin);
        if (h.face) uf.union(h, h.face);
    }
    const roots = new Set<object>();
    for (const v of mesh.vertices.values()) if (incident.has(v) || v.halfEdge) roots.add(uf.find(v));
    const b0 = roots.size;

    // b₂: the face-side walk, each stored edge alone; if that leaves b₁
    // negative, again with a crossing kept as two copies read as one line
    // (a sheet through a solid otherwise seems to join inside to outside).
    const chi = V - E + F - H;
    const sideCount = (copies: boolean): number => {
        const walk = faceSideWalk(mesh, ringOf, (f) => uf.find(f), copies);
        let n = 0;
        for (const keys of walk.sidesOf.values()) n += new Set([...keys].map((k) => walk.sides.find(k))).size - 1;
        return n;
    };
    let b2 = sideCount(false);
    if (b0 + b2 - chi < 0) b2 = Math.max(b2, sideCount(true));
    return {
        V, E, F, H, chi, b0, b2, b1: b0 + b2 - chi,
        coverV, coverE, extraFans, extraUses,
        orphanHalfEdges: outgoing - reachable,
    };
}

/** The key of one side of a face: its front (the side its normal points to) or its back. */
const sideKey = (f: Face, front: boolean): string => `${f.id}:${front ? 'f' : 'b'}`;

/**
 * The face-side walk of {@link radialCounts}: at each edge, the region
 * between two faces met one after the other turning about it touches one
 * side of each, so those sides are joined; a free half's face wraps round
 * the free edge, its two sides joined. `ringOf` maps every half-edge to
 * its edge's face-bearing members in radial order. Returns the classes of
 * sides (`sides`) and, per component (`componentOf`), its side keys. With
 * `copies`, a line kept as two copies reads as one (`SlitCopies.ts`).
 */
function faceSideWalk(
    mesh: HalfEdgeMesh, ringOf: ReadonlyMap<HalfEdge, HalfEdge[]>, componentOf: (f: Face) => object, copies = false,
): { sides: UnionFind<string>; sidesOf: Map<object, Set<string>> } {
    const sides = new UnionFind<string>();
    const sidesOf = new Map<object, Set<string>>(); // component root → side keys
    for (const f of mesh.faces.values()) {
        const r = componentOf(f);
        let set = sidesOf.get(r);
        if (!set) { set = new Set(); sidesOf.set(r, set); }
        set.add(sideKey(f, true));
        set.add(sideKey(f, false));
        sides.find(sideKey(f, true));
        sides.find(sideKey(f, false));
    }
    const ringDone = copies
        ? joinLineCopies(mesh, ringOf, componentOf, (f, front, g, gFront) => sides.union(sideKey(f, front), sideKey(g, gFront)))
        : new Set<HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        const ring = ringOf.get(h);
        if (!ring || ring.length === 0 || ringDone.has(ring)) continue;
        ringDone.add(ring);
        // A stored ring that reaches a half with no face is rule 29's to
        // report; the walk reads the members that bound a face.
        const members = ring.some((m) => !m.face) ? ring.filter((m) => m.face) : ring;
        if (members.length === 0) continue;
        if (members.length === 1) {
            const f = members[0].face!;
            sides.union(sideKey(f, true), sideKey(f, false));
            continue;
        }
        joinSidesAt(mesh, members, (f, front, g, gFront) => sides.union(sideKey(f, front), sideKey(g, gFront)));
    }
    return { sides, sidesOf };
}

/**
 * Every half-edge of `mesh` → its edge's face-bearing members in radial
 * order (one array per edge, shared by all its halves).
 */
function edgeRingsOf(mesh: HalfEdgeMesh): Map<HalfEdge, HalfEdge[]> {
    const bound = mesh.loopWalkBound();
    const ringOf = new Map<HalfEdge, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        if (ringOf.has(h)) continue;
        const stored = !!h.radialNext || !!h.twin?.radialNext;
        let members: HalfEdge[];
        try {
            members = collectRadialRing(h, bound, 'radialCells');
        } catch {
            members = [];
        }
        const halves = new Set<HalfEdge>([h]);
        if (h.twin) halves.add(h.twin);
        if (stored) for (const m of members) { halves.add(m); if (m.twin) halves.add(m.twin); }
        for (const x of halves) ringOf.set(x, members);
    }
    return ringOf;
}

/**
 * One region of space the faces of a mesh enclose (a cell): ADR-110's
 * "Not decided here" names them; this is the derived reading.
 *
 * @internal
 */
export interface RadialCell {
    /**
     * Derived from the faces that bound it: `cell:` and the least of its
     * face sides' keys (`<face id>:f` for a front, `:b` for a back). The
     * same while those faces keep their ids (save / load, undo / redo);
     * not stored, so an edit that replaces the face it is read from gives
     * the cell another id.
     */
    id: string;
    /** The face sides that face into it. A face with both sides here (a sheet hanging into it) counts for nothing. */
    sides: Array<{ face: Face; front: boolean }>;
    /** Its volume, from the composer's triangles (so a curved face is read as drawn). */
    volume: number;
}

/**
 * The bounded regions of space the faces of `mesh` enclose, each with an
 * id, the face sides that bound it, and its volume, sorted by id. They
 * are the classes of the face-side walk validator rule 30 counts `b₂`
 * from, less the unbounded one of each component (the class whose
 * volume is the least: the outside reads as minus the rest). A box with
 * a wall across it has two; a box with a fin, one; a sheet, none.
 * `null` when the composer cannot triangulate the mesh.
 *
 * @internal
 */
export function radialCells(mesh: HalfEdgeMesh): RadialCell[] | null {
    return radialCellSoup(mesh)?.cells ?? null;
}

/**
 * The composer's triangles {@link radialCells} measures its cells by:
 * `positions` (x, y, z per vertex), `triangles` (three vertex indices
 * each) and `faceOf` (the face each triangle belongs to). A triangle is
 * wound with its face's normal. A Space's quantities
 * are read off them.
 *
 * @internal
 */
export interface RadialCellSoup {
    cells: RadialCell[];
    positions: ArrayLike<number>;
    triangles: ArrayLike<number>;
    faceOf: Face[];
    /**
     * Per connected component, its unbounded class (`outside`: the face
     * sides facing away from the component, a sheet's two sides
     * canceling; its volume minus what the component encloses) and its
     * bounded `cells`. A component nested in
     * another's cell is read off it.
     */
    components: Array<{ outside: RadialCell; cells: RadialCell[] }>;
}

/**
 * {@link radialCells} with the triangles it measured them by. `null`
 * when the composer cannot triangulate the mesh.
 *
 * @internal
 */
export function radialCellSoup(mesh: HalfEdgeMesh): RadialCellSoup | null {
    if (mesh.faces.size === 0) return { cells: [], positions: [], triangles: [], faceOf: [], components: [] };
    const uf = new UnionFind<object>();
    for (const h of mesh.halfEdges.values()) {
        uf.union(h, h.vertex);
        if (h.twin) uf.union(h, h.twin);
        if (h.face) uf.union(h, h.face);
    }
    const walk = faceSideWalk(mesh, edgeRingsOf(mesh), (f) => uf.find(f));
    // Per side, ∫ p · n over its face, about one point (the soup's
    // center): a side facing into a region bounds it with the outward
    // normal −n (a front) or +n (a back).
    const faces = [...mesh.faces.values()];
    const index = new Map<string, number>(faces.map((f, i) => [f.id, i]));
    let soup: ReturnType<typeof halfEdgeToMeshGL>;
    const report: MeshGLGridReport = { gridFaceIds: new Set() };
    try {
        soup = halfEdgeToMeshGL(mesh, 0, undefined, index, report);
    } catch {
        return null;
    }
    const P = report.positions ?? Array.from(soup.vertProperties);
    const T = soup.triVerts;
    const ids = soup.faceID;
    if (!ids || T.length / 3 !== ids.length) return null;
    const n = P.length / 3;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < n; i++) { cx += P[3 * i]; cy += P[3 * i + 1]; cz += P[3 * i + 2]; }
    if (n > 0) { cx /= n; cy /= n; cz /= n; }
    const tetra = new Float64Array(faces.length);
    for (let t = 0; t < ids.length; t++) {
        const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2];
        const ax = P[a] - cx, ay = P[a + 1] - cy, az = P[a + 2] - cz;
        const bx = P[b] - cx, by = P[b + 1] - cy, bz = P[b + 2] - cz;
        const qx = P[c] - cx, qy = P[c + 1] - cy, qz = P[c + 2] - cz;
        tetra[ids[t]] += (ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx)) / 6;
    }
    const cells: RadialCell[] = [];
    const components: RadialCellSoup['components'] = [];
    for (const keys of walk.sidesOf.values()) {
        const classes = new Map<string, RadialCell>();
        for (const k of [...keys].sort()) {
            const root = walk.sides.find(k);
            let cell = classes.get(root);
            if (!cell) { cell = { id: `cell:${k}`, sides: [], volume: 0 }; classes.set(root, cell); }
            const front = k.endsWith(':f');
            const face = mesh.faces.get(k.slice(0, -2))!;
            cell.sides.push({ face, front });
            const v = tetra[index.get(face.id)!];
            cell.volume += front ? -v : v;
        }
        // The outside: the least volume. The rest are bounded.
        let outside: RadialCell | null = null;
        for (const cell of classes.values()) if (!outside || cell.volume < outside.volume) outside = cell;
        const bounded: RadialCell[] = [];
        for (const cell of classes.values()) {
            cell.sides = cell.sides.filter((s) => !cell.sides.some((o) => o.face === s.face && o.front !== s.front));
            if (cell === outside) continue;
            cells.push(cell);
            bounded.push(cell);
        }
        if (outside) components.push({ outside, cells: bounded });
    }
    cells.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const faceOf = Array.from(ids, (i) => faces[i]);
    return { cells, positions: P, triangles: T, faceOf, components };
}

/**
 * Validator rule 30 (ADR-110 D5): the complex's counts are consistent.
 * Reports a negative `b₁`, a cover that does not relate to the complex as
 * `χ(complex) = χ(cover) − Σ(fans − 1) + Σ(uses − 1)`, and, unless
 * `opts.fans` is `false`, a half-edge in no fan reached from its vertex's
 * anchor (a fan cut off, D4: two fans meeting only at a vertex).
 * `validateMesh` asks for the D4 half only with `checkVertexFans`.
 *
 * b₁ of the mesh is the sum of its parts', so one closed loop of loose
 * lines would hide another part's −1: when the whole count passes, each
 * connected part with a stored ring is read too ({@link partCountViolations}).
 *
 * @internal
 */
export function checkRadialCounts(mesh: HalfEdgeMesh, effectiveHoles?: number, opts?: { fans?: boolean }): string[] {
    if (mesh.halfEdges.size === 0) return [];
    let c: ReturnType<typeof radialCounts>;
    try {
        c = radialCounts(mesh, effectiveHoles);
    } catch (err) {
        // A validator reports; it never throws (the tool soak, 2026-11-25).
        return [`Complex: the counts could not be read (${err instanceof Error ? err.message : String(err)})`];
    }
    const errors: string[] = [];
    const tag = countsTag(c);
    if ((opts?.fans ?? true) && c.orphanHalfEdges !== 0) {
        errors.push(`${tag}: ${c.orphanHalfEdges} half-edge(s) are in no fan reached from their vertex`);
    }
    if (c.b1 < 0) errors.push(`${tag}: b1 is negative`);
    const coverChi = c.coverV - c.coverE + c.F - c.H;
    if (c.chi !== coverChi - c.extraFans + c.extraUses) {
        errors.push(`${tag}: the cover's χ=${coverChi} does not relate to the complex's (fans ${c.extraFans}, uses ${c.extraUses})`);
    }
    return errors.length > 0 ? errors : partCountViolations(mesh, mesh.halfEdges.values());
}

const countsTag = (c: RadialCounts): string => `Complex (V=${c.V}, E=${c.E}, F=${c.F}, H=${c.H}, χ=${c.chi}, b0=${c.b0}, b1=${c.b1}, b2=${c.b2})`;

/**
 * Rule 30's b₁ on each connected part of `mesh` that `seeds` reach and
 * that has an edge of more than one use (`ComplexParts.ts`).
 * @internal
 */
export function partCountViolations(mesh: HalfEdgeMesh, seeds: Iterable<HalfEdge>): string[] {
    return partsToCount(mesh, seeds)
        .map((part) => radialCounts(part, meshEffectiveHoleCount(part)))
        .filter((c) => c.b1 < 0)
        .map((c) => `${countsTag(c)}: b1 is negative`);
}

// ---------------------------------------------------------------------------
// Closed shells and attached sheets (ADR-110 D7).
// ---------------------------------------------------------------------------

/**
 * The faces of `mesh` split by cover component (connected through `twin`,
 * `next` and faces, NOT through the radial ring): each component is
 * `closed` when every half-edge in it has a face on both sides of its
 * use. A component that is not closed is an attached sheet when it
 * shares an edge (a stored ring) with another component.
 *
 * @internal
 */
export function coverComponents(mesh: HalfEdgeMesh): CoverComponent[] {
    const uf = new UnionFind<object>();
    for (const h of mesh.halfEdges.values()) {
        if (h.twin) uf.union(h, h.twin);
        if (h.next) uf.union(h, h.next);
        if (h.face) uf.union(h, h.face);
    }
    const byRoot = new Map<object, CoverComponent>();
    const get = (r: object): CoverComponent => {
        let c = byRoot.get(r);
        if (!c) { c = { faces: [], halves: [], closed: true, attached: false }; byRoot.set(r, c); }
        return c;
    };
    for (const f of mesh.faces.values()) get(uf.find(f)).faces.push(f);
    for (const h of mesh.halfEdges.values()) {
        const c = get(uf.find(h));
        c.halves.push(h);
        if (!h.face || !h.twin || !h.twin.face) c.closed = false;
    }
    for (const c of byRoot.values()) {
        c.attached = c.halves.some((h) => !!h.radialNext || !!h.twin?.radialNext);
    }
    return [...byRoot.values()];
}

/**
 * One component of the cover (ADR-110 D5): faces and half-edges connected
 * through `twin`, `next` and faces, not through the radial ring.
 *
 * @internal
 */
export interface CoverComponent {
    faces: Face[];
    halves: HalfEdge[];
    /** Every half-edge has a face on both sides of its use. */
    closed: boolean;
    /** Some edge of it has more than one use (it shares an edge with another component). */
    attached: boolean;
}

/**
 * Rule 14's counts on the cover (ADR-110 D5), over the CLOSED components
 * only: each fan a vertex, each use an edge. Attached sheets (open
 * components joined to the rest through an edge with more than one use)
 * are carried, not counted (D7). So are loose lines, which are open too:
 * a hole that one joins to the outline counts as a hole here, where the
 * plain count takes the line and leaves out the hole.
 *
 * @internal
 */
export function coverShellCounts(mesh: HalfEdgeMesh): { V: number; E: number; F: number; H: number; C: number; G: number } {
    const bound = mesh.loopWalkBound();
    let V = 0, E = 0, F = 0, H = 0, C = 0;
    for (const c of coverComponents(mesh)) {
        if (!c.closed || c.faces.length === 0) continue;
        C++;
        F += c.faces.length;
        for (const f of c.faces) H += f.innerLoops.length;
        E += c.halves.length / 2;
        const inCycle = new Set<HalfEdge>();
        for (const h of c.halves) {
            if (inCycle.has(h) || !h.twin) continue;
            V++;
            for (const x of cycleOf(h, bound)) inCycle.add(x);
            inCycle.add(h);
        }
    }
    return { V, E, F, H, C, G: C - (V - E + F - H) / 2 };
}

/**
 * Whether `mesh` holds a shell pinched at a vertex: two or more
 * `rotationNext` cycles (fans) at one vertex, all of one shell, meeting at
 * the point only (a tunnel touching the wall it runs through).
 * ADR-110 ruling 5, amended 2026-11-25: such a result is kept, and rule 14
 * counts it on its cover, each fan a vertex. Two SHELLS touching at a
 * point only are not this form: they stay refused (ADR-110 ruling 5).
 *
 * @internal
 */
export function shellPinchedAtVertex(mesh: HalfEdgeMesh): boolean {
    if (mesh.halfEdges.size === 0 || meshStoresRadialRing(mesh)) return false;
    const bound = mesh.loopWalkBound();
    const outgoing = new Map<Vertex, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.face || !h.twin?.face || !h.rotationNext) return false;
        const o = h.twin.vertex;
        const list = outgoing.get(o);
        if (list) list.push(h); else outgoing.set(o, [h]);
    }
    const shellOf = new UnionFind<HalfEdge>();
    for (const h of mesh.halfEdges.values()) { shellOf.union(h, h.twin!); if (h.next) shellOf.union(h, h.next); }
    let pinched = false;
    for (const out of outgoing.values()) {
        const seen = new Set<HalfEdge>();
        const shells = new Set<HalfEdge>();
        let fans = 0;
        for (const h of out) {
            if (seen.has(h)) continue;
            for (const x of cycleOf(h, bound)) seen.add(x);
            shells.add(shellOf.find(h));
            fans++;
        }
        if (fans === 1) continue;
        if (shells.size !== 1) return false; // shells meeting here: ADR-110 ruling 5
        pinched = true;
    }
    return pinched;
}

/**
 * Whether `mesh` holds closed shells that touch along edges in the form
 * the exact Boolean takes and sews them in, with no stored ring
 * (ADR-110 ruling 4; `MeshBoolean.closedShellsWithoutRings`): every
 * half-edge has a face on both sides, and where a vertex has more than one
 * fan (more than one `rotationNext` cycle), each fan is in a shell of its
 * own (two fans of one shell are a pinch) and reaches the others through
 * an edge they both hold, a twin pair of each running to the same vertex.
 * Rule 14 counts such a mesh on its cover, as it counts one that stores
 * the ring: the plain count reads the shells that share a vertex as one
 * component, and three or more shells about one corner as a fraction of a
 * genus (DeepCAD 0048-00482104). Shells that touch at a point only
 * are not this form, and keep the plain count (ADR-034; ADR-110 ruling 5).
 *
 * @internal
 */
export function edgeTouchingShellsWithoutRing(mesh: HalfEdgeMesh): boolean {
    if (mesh.halfEdges.size === 0 || meshStoresRadialRing(mesh)) return false;
    const bound = mesh.loopWalkBound();
    const outgoing = new Map<Vertex, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.face || !h.twin?.face || !h.rotationNext) return false;
        const o = h.twin.vertex;
        const list = outgoing.get(o);
        if (list) list.push(h); else outgoing.set(o, [h]);
    }
    // Each half-edge's shell: its cover component (twin, next; not the vertex).
    const shellOf = new UnionFind<HalfEdge>();
    for (const h of mesh.halfEdges.values()) { shellOf.union(h, h.twin!); if (h.next) shellOf.union(h, h.next); }
    let shared = false;
    for (const out of outgoing.values()) {
        const fanOf = new Map<HalfEdge, number>();
        const shells = new Set<HalfEdge>();
        let fans = 0;
        for (const h of out) {
            if (fanOf.has(h)) continue;
            for (const x of cycleOf(h, bound)) fanOf.set(x, fans);
            shells.add(shellOf.find(h));
            fans++;
        }
        if (fans === 1) continue;
        // One fan a shell: two fans of one shell are that shell pinched
        // at the vertex, not two shells touching there (ADR-110 ruling 5).
        if (shells.size !== fans) return false;
        // The fans joined through the vertices they both run to.
        const uf = new UnionFind<number>();
        const fanTo = new Map<Vertex, number>();
        for (const h of out) {
            const f = fanOf.get(h);
            if (f === undefined) return false; // a half-edge no fan from here reaches
            const g = fanTo.get(h.vertex);
            if (g === undefined) fanTo.set(h.vertex, f);
            else if (g !== f) uf.union(g, f);
        }
        const root = uf.find(0);
        for (let f = 1; f < fans; f++) if (uf.find(f) !== root) return false;
        shared = true;
    }
    return shared;
}

/**
 * Whether `mesh` is closed in ADR-110 D7's reading: every cover component
 * with a half-edge is a closed shell, or an open one attached to the rest
 * through an edge with more than one use (a fin, a flange, an inner
 * wall), with at least one closed shell. On a mesh that stores no radial
 * ring this is "every half-edge has a face on both sides".
 *
 * @internal
 */
export function closedWithAttachedSheets(mesh: HalfEdgeMesh): boolean {
    const comps = coverComponents(mesh);
    if (!comps.some((c) => c.closed && c.faces.length > 0)) return false;
    return comps.every((c) => c.closed || (c.attached && c.faces.length > 0));
}

/**
 * The faces of the closed shells of `mesh` (cover components, D7): what a
 * compositor, a Boolean or a signed-volume read takes. Attached sheets
 * are left out.
 *
 * @internal
 */
export function closedShellFaces(mesh: HalfEdgeMesh): Set<Face> {
    const out = new Set<Face>();
    for (const c of coverComponents(mesh)) if (c.closed) for (const f of c.faces) out.add(f);
    return out;
}

/**
 * A copy of `mesh` holding its closed shells alone (ids kept): the
 * attached sheets and anything else open are removed, and the radial
 * rings settle to one use per edge (D7: what a signed volume, a compositor
 * or a Boolean takes).
 *
 * @internal
 */
export function closedShellsCopy(mesh: HalfEdgeMesh): HalfEdgeMesh {
    return solidPartOf(mesh, findSolidShells(mesh).solids);
}

/**
 * A mesh split for a Boolean (ADR-110 D7, Q6): its closed shells, its
 * open geometry (the attached sheets, and any other sketch), and the ids
 * of the sheet half-edges that were uses of a shell's edge.
 *
 * @internal
 */
export interface AttachedSheetSplit {
    shells: HalfEdgeMesh;
    sheets: HalfEdgeMesh | null;
    attached: Set<string>;
}

/**
 * Split `mesh` into its closed shells and the open geometry attached to
 * them (ids kept): what a Boolean or Solidify takes (the shells) and what
 * it carries ({@link carryAttachedSheets}).
 *
 * @internal
 */
export function splitAttachedSheets(mesh: HalfEdgeMesh): AttachedSheetSplit {
    const split = findSolidShells(mesh);
    const solidFaces = new Set<string>();
    for (const shell of split.solids) for (const id of shell) solidFaces.add(id);
    const attached = new Set<string>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.face || solidFaces.has(h.face.id)) continue;
        if (h.radialNext || h.twin?.radialNext) attached.add(h.id);
    }
    return {
        shells: solidPartOf(mesh, split.solids),
        sheets: split.hasSketch ? sketchPartOf(mesh, split.solids) : null,
        attached,
    };
}

/**
 * ADR-110 Q6 — carry the open geometry of the operands onto a Boolean's result:
 * each part is added as it is (ids kept), each sheet edge that was a use of a
 * shell's edge is joined again ({@link addEdgeUse}) where the result has an edge
 * between the same two points (its curve coinciding), and each wire from a shell's
 * corner goes back to it ({@link rejoinWireEnds}). A sheet edge with no such edge (cut or split) stays free. Never refuses.
 *
 * @internal
 */
export function carryAttachedSheets(
    result: HalfEdgeMesh,
    parts: readonly AttachedSheetSplit[],
): { mesh: HalfEdgeMesh; attached: number; loose: number } {
    const sheets = parts.map((p) => p.sheets).filter((m): m is HalfEdgeMesh => !!m);
    if (sheets.length === 0) return { mesh: result, attached: 0, loose: 0 };
    const resultHalves = [...result.halfEdges.keys()];
    const renamed = new Map<string, string>(), mesh = meshUnionOfParts(result, sheets, renamed);
    const targets = resultHalves.map((id) => mesh.halfEdges.get(id)).filter((h): h is HalfEdge => !!h && !!h.twin);
    let attached = 0, loose = 0;
    for (const part of parts) {
        for (const id of part.attached) {
            const h = mesh.halfEdges.get(id);
            if (!h || !h.twin) continue;
            const a = h.twin.vertex.position, b = h.vertex.position;
            // The same band anywhere in space (ADR-309): it was read against `max(1, |a|, |b|, |ab|)`, and 4,400 km
            // out (a site at survey coordinates) it laid a sheet's edge on a result edge half a unit off (fuzz hunt 2f572970a6).
            const tol = TOLERANCES.booleanTessellationChord * joinScale(a.distanceTo(b), a, b);
            const target = nearestEdgeBetween(targets, a, b, tol); // the nearest of two a hair apart (`NearestEdgeBetween.ts`)
            if (!target) { loose++; continue; }
            // The ends go exactly onto the result's (the Boolean welds its own vertices; the sheet's merge into them),
            // and back where they were when the join is refused: moved, they left the sheet's surface (fuzz hunt 2f572970a6).
            const onA = target.twin!.vertex.position.distanceTo(a) <= tol, was = [a.clone(), b.clone()];
            h.twin.vertex.position.copy(onA ? target.twin!.vertex.position : target.vertex.position);
            h.vertex.position.copy(onA ? target.vertex.position : target.twin!.vertex.position);
            try {
                addEdgeUse(mesh, target, h);
                attached++;
            } catch (e) {
                if (!(e instanceof EdgeUseRejection)) throw e;
                h.twin.vertex.position.copy(was[0]); h.vertex.position.copy(was[1]); loose++;
            }
        }
    }
    return { mesh: rejoinWireEnds(mesh, renamed), attached, loose };
}

// ---------------------------------------------------------------------------
// After phase 4: a Boolean's shells that share an edge, and a sheet laid
// along a Boolean's edge (ADR-110 ruling 4, Q6).
// ---------------------------------------------------------------------------

/**
 * The vertex at parameter `t` (a length from `h`'s start) along the
 * straight half-edge `h`: `h`'s start or end within `tol`, else a new vertex split into `h` there
 * (`h` keeps the piece from its start). Split the far point first when splitting twice.
 */
function vertexAlong(mesh: HalfEdgeMesh, h: HalfEdge, t: number, tol: number): Vertex {
    const a = h.twin!.vertex, b = h.vertex, len = a.position.distanceTo(b.position);
    if (t <= tol) return a;
    if (t >= len - tol) return b;
    return mesh.splitEdge(h, a.position.clone().lerp(b.position, t / len));
}

/**
 * The half-edge from `a` to `b` whose pair has a face on both halves
 * (`faces` ≥ 2), or on the half or the twin of `on` (`faces` = 1). The two
 * edges of a join can share their ends already (an imprint put the
 * sheet's corner on the solid's face), so the ends alone do not tell them
 * apart.
 */
function pairBetween(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, on?: Face | null): HalfEdge | null {
    for (const h of mesh.halfEdges.values()) {
        if (h.vertex !== b || h.twin?.vertex !== a) continue;
        if (on === undefined ? h.face && h.twin.face : on && (h.face === on || h.twin.face === on)) return h;
    }
    return null;
}

/**
 * ADR-110 D3 — join the stretch where two straight edges overlap as two
 * uses of one edge: `target` (an edge with a face on both halves) and
 * `use` (another edge with a face on at least one half, lying along it
 * within `tol`, in another fan at each shared point). Each is split where
 * the stretch ends inside it (`splitEdge` splits every use), the use's
 * piece is moved exactly onto the target's ends, and joined
 * ({@link addEdgeUse}). Two arcs of one circle are joined the same way
 * along the stretch of the circle they share. Returns the half of the
 * joined use's piece, or `null` when the two do not overlap along a
 * stretch longer than `tol` or the join is refused (the splits made for it
 * are then healed again).
 *
 * @internal
 */
export function joinOverlap(mesh: HalfEdgeMesh, target: HalfEdge, use: HalfEdge, tol: number): HalfEdge | null {
    if (target.curve.type === 'arc' && use.curve.type === 'arc') return joinArcOverlap(mesh, target, use, tol);
    if (target.curve.type !== 'line' || use.curve.type !== 'line' || !target.twin || !use.twin) return null;
    const A = target.twin.vertex.position, B = target.vertex.position;
    const len = A.distanceTo(B);
    if (!(len > tol)) return null;
    const d = B.clone().sub(A).divideScalar(len);
    const off = (p: Vector3): number => p.clone().sub(A).addScaledVector(d, -p.clone().sub(A).dot(d)).length();
    const P = use.twin.vertex.position, Q = use.vertex.position;
    if (off(P) > tol || off(Q) > tol) return null;
    const tp = P.clone().sub(A).dot(d), tq = Q.clone().sub(A).dot(d);
    const lo = Math.max(0, Math.min(tp, tq)), hi = Math.min(len, Math.max(tp, tq));
    if (hi - lo <= tol) return null;
    // The use, oriented A → B: its parameters measured from its own start.
    const u = tp <= tq ? use : use.twin;
    const u0 = Math.min(tp, tq);
    const made: Vertex[] = [];
    const split = (h: HalfEdge, t: number): Vertex => {
        const before = mesh.vertices.size;
        const v = vertexAlong(mesh, h, t, tol);
        if (mesh.vertices.size > before) made.push(v);
        return v;
    };
    try {
        const tHi = split(target, hi);
        const tLo = split(target, lo);
        const uHi = split(u, hi - u0);
        const uLo = split(u, lo - u0);
        const tPiece = pairBetween(mesh, tLo, tHi);
        const uPiece = pairBetween(mesh, uLo, uHi, use.face ?? use.twin.face);
        if (!tPiece || !uPiece || !tPiece.face || !tPiece.twin?.face) {
            throw new EdgeUseRejection('not-coincident', /* internal */ 'no piece of each edge along the stretch');
        }
        uLo.position.copy(tLo.position);
        uHi.position.copy(tHi.position);
        return addEdgeUse(mesh, tPiece, uPiece);
    } catch (e) {
        if (!(e instanceof EdgeUseRejection)) throw e;
        for (const v of made.reverse()) {
            if (mesh.vertices.get(v.id) !== v) continue;
            mesh.killVertex(v);
        }
        return null;
    }
}

/** The angle of `p` about `c` in the frame `(u, v)`. */
function angleIn(c: Vector3, u: Vector3, v: Vector3, p: Vector3): number {
    const d = p.clone().sub(c);
    return libm.atan2(d.dot(v), d.dot(u));
}

/**
 * The stretch of the circle an arc half-edge covers, counter-clockwise
 * about `n` from `lo` to `hi` (`hi − lo` in `(0, 2π]`), read off the curve
 * (the point set, whichever way the half walks it).
 */
function arcSpan(h: HalfEdge, c: Vector3, n: Vector3, u: Vector3, v: Vector3): [number, number] {
    const arc = h.curve as ArcCurve;
    const s0 = angleIn(c, u, v, pointOnArc(arc, 0));
    const sweep = arc.sweepAngle * (arc.normal.dot(n) >= 0 ? 1 : -1);
    return sweep >= 0 ? [s0, s0 + sweep] : [s0 + sweep, s0];
}

/** `θ` moved by whole turns into `[from, from + 2π)`. */
function wrapFrom(θ: number, from: number): number {
    const t = (θ - from) % (2 * Math.PI);
    return from + (t < 0 ? t + 2 * Math.PI : t);
}

/** {@link joinOverlap} for two arcs of one circle. */
function joinArcOverlap(mesh: HalfEdgeMesh, target: HalfEdge, use: HalfEdge, tol: number): HalfEdge | null {
    const ct = target.curve as ArcCurve, cu = use.curve as ArcCurve;
    if (!target.twin || !use.twin) return null;
    if (ct.center.distanceTo(cu.center) > tol || Math.abs(ct.radius - cu.radius) > tol
        || 1 - Math.abs(ct.normal.dot(cu.normal)) > TOLERANCES.tangentParallelism) return null;
    const c = ct.center, n = ct.normal.clone().normalize();
    const u = ct.refAxis.clone().addScaledVector(n, -ct.refAxis.dot(n)).normalize();
    const v = n.clone().cross(u);
    const R = ct.radius;
    const eps = tol / Math.max(R, tol);
    const [a0, a1] = arcSpan(target, c, n, u, v);
    const [b0raw, b1raw] = arcSpan(use, c, n, u, v);
    // The use's stretch moved to start in [a0, a0 + 2π), and a turn back:
    // of the two overlaps, the longer is joined (the next call joins the
    // other).
    const b0 = wrapFrom(b0raw, a0 - eps), b1 = b0 + (b1raw - b0raw);
    let lo = Math.max(a0, b0), hi = Math.min(a1, b1);
    const lo2 = Math.max(a0, b0 - 2 * Math.PI), hi2 = Math.min(a1, b1 - 2 * Math.PI);
    if (hi2 - lo2 > hi - lo) { lo = lo2; hi = hi2; }
    if (!((hi - lo) * R > tol)) return null;
    const full = (hi - lo) >= 2 * Math.PI - eps;
    const at = (θ: number): Vector3 => c.clone().addScaledVector(u, R * libm.cos(θ)).addScaledVector(v, R * libm.sin(θ));
    const made: Vertex[] = [], moved: [Vertex, Vector3][] = [], curvesBack = keepEdgeCurves(mesh, [target, use]);
    // The pieces of one half's edge (each a half running the way it runs).
    const pieces = new Map<HalfEdge, HalfEdge[]>([[target, [target]], [use, [use]]]);
    const inside = (h: HalfEdge, θ: number): boolean => { // on the piece's own circle, as `splitEdge` reads it: a use's center may be `tol` off the target's
        const a = h.curve as ArcCurve, d = wrapFrom((pointToArcAngle(a, at(θ)) - a.startAngle) * Math.sign(a.sweepAngle), -eps);
        return d > eps && d < Math.abs(a.sweepAngle) - eps;
    };
    // Whether a piece can be split at θ: strictly inside its stretch, or,
    // for a whole circle, anywhere but at its vertex.
    const splittable = (x: HalfEdge, θ: number): boolean => {
        if (x.curve.type !== 'arc') return false;
        if (x.vertex !== x.twin!.vertex) return inside(x, θ);
        return Math.abs(wrapFrom(θ - angleIn(c, u, v, x.vertex.position), -Math.PI)) > eps;
    };
    const splitAt = (root: HalfEdge, θ: number): void => {
        const list = pieces.get(root)!;
        const h = list.find((x) => splittable(x, θ));
        if (!h) return;
        const next = h.next;
        made.push(mesh.splitEdge(h, at(θ)));
        if (h.next && h.next !== next) list.push(h.next);
    };
    try {
        if (!full) {
            for (const root of [target, use]) { splitAt(root, hi); splitAt(root, lo); }
        }
        const mid = (lo + hi) / 2;
        const pick = (root: HalfEdge): HalfEdge | null => {
            for (const x of pieces.get(root)!) {
                if (x.curve.type !== 'arc') continue;
                if (full ? x.vertex === x.twin!.vertex : inside(x, mid)) return x;
            }
            return null;
        };
        const tPiece = pick(target), uPiece = pick(use);
        if (!tPiece || !uPiece || !tPiece.face || !tPiece.twin?.face || (!uPiece.face && !uPiece.twin?.face)) {
            throw new EdgeUseRejection('not-coincident', /* internal */ 'no piece of each arc along the stretch');
        }
        // The use's ends exactly onto the target's.
        for (const w of [uPiece.twin!.vertex, uPiece.vertex]) {
            const near = [tPiece.twin!.vertex, tPiece.vertex].reduce((b, x) => (x.position.distanceTo(w.position) < b.position.distanceTo(w.position) ? x : b));
            moved.push([w, w.position.clone()]); w.position.copy(near.position);
        }
        return addEdgeUse(mesh, tPiece, uPiece);
    } catch (e) {
        if (!(e instanceof EdgeUseRejection)) throw e;
        for (const [w, p] of moved.reverse()) w.position.copy(p); // a refused join leaves the use's ends where they were
        for (const x of made.reverse()) {
            if (mesh.vertices.get(x.id) !== x) continue;
            mesh.killVertex(x);
        }
        if (made.length > 0 && made.every((x) => mesh.vertices.get(x.id) !== x)) curvesBack();
        return null;
    }
}

// ---------------------------------------------------------------------------
// Phase 4: a loop drawn on an edge, and the interim sheets (ADR-110 ruling 8).
// ---------------------------------------------------------------------------

/**
 * Whether `p` lies on the straight segment `a → b`, within `tol`, and its
 * parameter along it (`0` at `a`, the segment's length at `b`).
 */
function along(a: Vector3, b: Vector3, p: Vector3, tol: number): number | null {
    const d = b.clone().sub(a);
    const len = d.length();
    if (!(len > tol)) return null;
    d.divideScalar(len);
    const ap = p.clone().sub(a);
    const t = ap.dot(d);
    if (t < -tol || t > len + tol) return null;
    if (ap.addScaledVector(d, -t).length() > tol) return null;
    return t;
}

/**
 * ADR-110 phase 4 (ADR-110 ruling 8) — join the sheet edge `c` onto the solid edge
 * its record names (`c.attachedToEdgeId`, written by the interim build
 * and by `SheetOnSharedEdge.recordSheetAttachments`), as a new use
 * ({@link addEdgeUse}). Joined only while the record still holds: the
 * named half-edge is in the mesh, straight, with a face on each half, and
 * its segment contains `c`'s. Where `c` covers part of it, it is split
 * first at `c`'s ends (`splitEdge` splits every use), and the piece
 * between them takes the use. On success the record is cleared on both
 * halves of `c`.
 *
 * Returns `true` when `c` became a use. Otherwise nothing is changed (a
 * split made for the join is healed again) and the record stays: a sheet
 * the solid has moved away from, or one that would tie with a face
 * already on the edge (an overlap), stays a sheet.
 *
 * @internal
 */
export function joinRecordedUse(mesh: HalfEdgeMesh, c: HalfEdge): boolean {
    const id = c.attachedToEdgeId ?? c.twin?.attachedToEdgeId;
    if (!id || !c.twin || mesh.halfEdges.get(c.id) !== c) return false;
    const recorded = mesh.halfEdges.get(id);
    const s = recorded && c.attachedToEdgeId ? recorded : recorded?.twin ?? null;
    if (!s || !s.twin || !s.face || !s.twin.face || s.curve.type !== 'line' || c.curve.type !== 'line') return false;
    if (s.face === c.face || s.face === c.twin.face || s.twin.face === c.face || s.twin.face === c.twin.face) return false;
    const A = s.twin.vertex, B = s.vertex;
    const p = c.twin.vertex.position.clone(), q = c.vertex.position.clone();
    const scale = joinScale(A.position.distanceTo(B.position), A.position, B.position);
    const tol = TOLERANCES.radialJoinRel * scale;
    const len = A.position.distanceTo(B.position);
    const tp = along(A.position, B.position, p, tol);
    const tq = along(A.position, B.position, q, tol);
    if (tp === null || tq === null || Math.abs(tp - tq) <= tol) return false;
    // Split `s` where `c` ends inside it, the far point first: `splitEdge`
    // keeps `s` on the piece from A, so each split is of `s` itself.
    const made: Vertex[] = [];
    const ends = new Map<number, Vertex>();
    try {
        for (const t of [tp, tq].sort((x, y) => y - x)) {
            if (t <= tol) { ends.set(t, A); continue; }
            if (t >= len - tol) { ends.set(t, B); continue; }
            const v = mesh.splitEdge(s, A.position.clone().lerp(B.position, t / len));
            made.push(v);
            ends.set(t, v);
        }
        const target = mesh.findHalfEdge(ends.get(tp)!, ends.get(tq)!);
        if (!target || !target.face || !target.twin?.face) {
            throw new EdgeUseRejection('not-coincident', /* internal */ 'no piece of the edge between the sheet edge\'s ends');
        }
        addEdgeUse(mesh, target, c.face ? c : c.twin);
    } catch (e) {
        if (!(e instanceof EdgeUseRejection)) throw e;
        for (const v of made.reverse()) {
            if (mesh.vertices.get(v.id) !== v) continue;
            const faces = [s.face, s.twin.face];
            if (!mesh.killVertex(v)) continue;
            for (const f of faces) if (f && mesh.faces.get(f.id) === f) restoreSplitDowngrade(f, mesh.getFaceHalfEdges(f));
        }
        return false;
    }
    c.attachedToEdgeId = undefined;
    c.twin.attachedToEdgeId = undefined;
    return true;
}

/**
 * ADR-110 ruling 8 — join every recorded sheet edge among `halves` (all
 * of the mesh's half-edges by default) that still lies on the edge it was
 * recorded against ({@link joinRecordedUse}). Nothing else is joined.
 * Returns how many edges were joined and how many records were left.
 *
 * @internal
 */
export function joinRecordedSheets(
    mesh: HalfEdgeMesh,
    halves: Iterable<HalfEdge> = mesh.halfEdges.values(),
): { joined: number; left: number } {
    const todo: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    for (const h of halves) {
        if (!h.attachedToEdgeId || !h.twin || seen.has(h) || seen.has(h.twin)) continue;
        seen.add(h);
        todo.push(h);
    }
    let joined = 0, left = 0;
    for (const h of todo) {
        if (mesh.halfEdges.get(h.id) !== h) continue;
        if (joinRecordedUse(mesh, h)) joined++;
        else left++;
    }
    return { joined, left };
}

/**
 * ADR-110 phase 4 — a free copy of `h`'s edge, for an operation that
 * builds a face on an edge that has no free side (the Offset ladder's
 * fin, Skin, `loftBetweenEdges`): new vertices at its ends, a pair
 * between them sharing `h`'s curve object, threaded as a wire. Returns
 * the copy's half running as `h` does. The caller builds its face on the
 * copy and then joins it to the edge ({@link addEdgeUse}). `null` for a
 * self-loop (a circle has no ends to copy as a wire here).
 *
 * @internal
 */
export function freeCopyOfEdge(mesh: HalfEdgeMesh, h: HalfEdge): HalfEdge | null {
    if (!h.twin || h.vertex === h.twin.vertex) return null;
    const a = mesh.addVertex(h.twin.vertex.position.clone());
    const b = mesh.addVertex(h.vertex.position.clone());
    const { h1, h2 } = mesh.createHalfEdgePair(a, b, h.curve);
    linkEdgePairAtVertex(mesh, a, h1, h2);
    linkEdgePairAtVertex(mesh, b, h2, h1);
    return h1;
}

/**
 * Undo {@link freeCopyOfEdge} when the face was never built on it.
 * @internal
 */
export function dropFreeCopy(mesh: HalfEdgeMesh, copy: HalfEdge): void {
    if (copy.face || copy.twin?.face) return;
    const ids = new Set<string>([copy.id, copy.twin!.id, copy.vertex.id, copy.twin!.vertex.id]);
    mesh.deleteEntities(ids);
}

/**
 * What this module registers in `RadialRingCore`.
 * @internal
 */
export const RADIAL_EDGE_OPS = {
    joinRecordedUse, joinRecordedSheets, freeCopyOfEdge, dropFreeCopy, EdgeUseRejection,
    addEdgeUse, partUnlinkedGroups, linkRing, radialSense, reconcileFans, fanForDirection, settleRadialRings, resortEdgeRing, resortAndPair,
    otherUsesRunningAs, splitOtherUses, otherUsesThrough, mergeOneUse,
    radialCounts, radialCells, checkRadialCounts, partCountViolations, coverComponents, coverShellCounts, edgeTouchingShellsWithoutRing, shellPinchedAtVertex,
    closedWithAttachedSheets, closedShellFaces, closedShellsCopy, closedShellFaceList, splitAttachedSheets, carryAttachedSheets,
    joinOverlap, pairAs, refanByFaces,
};

registerRadialEdgeOps(RADIAL_EDGE_OPS);
