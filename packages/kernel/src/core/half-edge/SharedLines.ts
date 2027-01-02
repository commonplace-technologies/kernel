/**
 * Two sheets whose crossing stops inside one of them share the line they
 * cross along (decision 2026-11-28, "share one line, re-split later";
 * ADR-110, ADR-109). Where each sheet is divided by the other, the
 * crossing is one edge with four faces round it (`CommitImprint`'s
 * `joinCrossings`). Where it stops inside a sheet, it is a detached wire
 * there; when it is a wire in both sheets, the two copies the imprint
 * made are welded into one wire lying in both: it runs from a vertex of
 * one sheet's outline to a vertex of the other's, and each sheet reads it
 * as a slit from its own outline (`FaceRegion.wireInFaceAt` reads its far
 * end as a tip).
 *
 * An edit works on the copies, as before: {@link splitSharedLines} parts
 * every shared line into its two copies before a command runs, each with
 * its own vertex where it is a tip, and {@link settleSharedLines} after
 * it welds again each pair that is still two coincident wires. A loop
 * closed on the line in one sheet makes that sheet's copy an edge between
 * two of its faces, so the pair stays apart there (the ruling's re-split);
 * a copy erased takes the other with it, since they were one line.
 * @internal
 */
import { MergeController } from '../controller/MergeController';
import { joinCircleArcsAt } from './JoinCircleArcs';
import { makeQuadRuledSurface } from './FaceSurface';
import { edgeCurveFromJSON, edgeCurveToJSON } from './EdgeCurve';
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { faceHoldingWire, faceRegionWires, flatFaceNormal } from './FaceRegion';
import { collectVertexRing, isDetachedWire, writeFanOrder } from './VertexRing';
import { linkEdgePairAtVertex, resortVertexRingByScan } from './VertexFanSort';
import { activeWeldTolerance } from './Cutter';
import { retargetEnd, setOutgoing } from './LinkSplice';
import { radialEdgeOpsOrNull } from './RadialRingCore';
import { cornersMeet } from './TouchBand';

/**
 * A shared line parted into its copies: `kept` holds the line's ids and
 * runs from `kept`'s sheet's outline; `copy` runs to the other's.
 * @internal
 */
export interface SharedLinePair {
    kept: HalfEdge;
    copy: HalfEdge;
}

/** The half-edges leaving `v` (its stored ring); empty when unreadable. */
function ringAt(mesh: HalfEdgeMesh, v: Vertex): HalfEdge[] {
    if (!v.halfEdge) return [];
    try { return collectVertexRing(v, mesh.loopWalkBound(), 'SharedLines'); } catch { return []; }
}

/** The faces threaded at `v` (on either side of an edge leaving it). */
function facesAt(mesh: HalfEdgeMesh, v: Vertex): Set<Face> {
    const out = new Set<Face>();
    for (const h of ringAt(mesh, v)) {
        if (isDetachedWire(h)) continue;
        if (h.face) out.add(h.face);
        if (h.twin?.face) out.add(h.twin.face);
    }
    return out;
}

/** Does only `w` (and its twin) meet `v`? */
function tipOf(mesh: HalfEdgeMesh, v: Vertex, w: HalfEdge): boolean {
    const ring = ringAt(mesh, v);
    return ring.length === 1 && (ring[0] === w || ring[0] === w.twin);
}

/**
 * `rep` takes `old`'s place in the ring at `old`'s origin, and `old` is left
 * a ring of one: for a detached wire swapped for another along the same
 * line, which changes no face loop. Only that ring (one fan of the vertex)
 * is written: a vertex sort there would sort every fan of the vertex as
 * one, and a vertex on an edge of more than one use has several (ADR-110
 * D4). `false`, changing nothing, when the ring does not close.
 */
function takeRingPlace(old: HalfEdge, rep: HalfEdge, bound: number): boolean {
    const ring: HalfEdge[] = [];
    let m: HalfEdge | null = old;
    do {
        ring.push(m === old ? rep : m);
        m = m.rotationNext;
    } while (m && m !== old && ring.length <= bound);
    if (m !== old) return false;
    // `writeFanOrder` takes the fan against the ring's own order.
    const order = ring.reverse();
    writeFanOrder(order, new Set(order.filter(isDetachedWire)));
    writeFanOrder([old], new Set([old]));
    return true;
}

/**
 * Is `w` one line two sheets share: a detached wire whose ends are each on
 * faces of one sheet only, different at its two ends, and which lies in a
 * face at each end's sheet? Returns the faces it lies in (origin end's
 * first), or `null`.
 * @internal
 */
function sharedLineFaces(mesh: HalfEdgeMesh, w: HalfEdge): [Face, Face] | null {
    if (!isDetachedWire(w) || !w.twin) return null;
    const at0 = facesAt(mesh, w.twin.vertex), at1 = facesAt(mesh, w.vertex);
    if (at0.size === 0 || at1.size === 0) return null;
    for (const f of at0) if (at1.has(f)) return null;
    const f0 = [...at0].find((f) => faceRegionWires(mesh, f).has(w));
    const f1 = [...at1].find((f) => faceRegionWires(mesh, f).has(w));
    return f0 && f1 ? [f0, f1] : null;
}

/**
 * Weld two coincident detached wires into one, when at each end exactly
 * one of them ends on a tip of its own (a vertex only it meets): the tips
 * go, and the wire kept runs between the two other ends. `a` is kept (its
 * ids stay). Returns whether they were welded.
 * @internal
 */
function weldWireCopies(mesh: HalfEdgeMesh, a: HalfEdge, b: HalfEdge): boolean {
    if (!isDetachedWire(a) || !isDetachedWire(b) || !a.twin || !b.twin || a === b || a === b.twin) return false;
    const tol = activeWeldTolerance();
    const near = (p: Vertex, q: Vertex) => p.position.distanceTo(q.position) <= tol;
    // `b` the same way round as `a`.
    const [b0, b1] = near(a.twin.vertex, b.twin.vertex) && near(a.vertex, b.vertex)
        ? [b.twin.vertex, b.vertex]
        : near(a.twin.vertex, b.vertex) && near(a.vertex, b.twin.vertex) ? [b.vertex, b.twin.vertex] : [null, null];
    if (!b0 || !b1) return false;
    const a0 = a.twin.vertex, a1 = a.vertex;
    // At each end one tip goes; which end of `a` takes the other's vertex.
    const tipA0 = tipOf(mesh, a0, a), tipB0 = tipOf(mesh, b0, b);
    const tipA1 = tipOf(mesh, a1, a), tipB1 = tipOf(mesh, b1, b);
    if (tipA0 === tipB0 || tipA1 === tipB1) return false;
    // `b` goes with its tips; `a`'s tip (if any) takes `b`'s other end,
    // and `a` takes `b`'s place in the ring there: the same line leaving
    // the same vertex (`takeRingPlace`).
    const bound = mesh.loopWalkBound();
    const moved: [Vertex, Vertex, HalfEdge, boolean][] = [];
    for (const [aEnd, aTip, bEnd] of [[a0, tipA0, b0], [a1, tipA1, b1]] as const) {
        if (!aTip) continue;
        const bOut = b.twin.vertex === bEnd ? b : b.twin;
        const aOut = a.twin.vertex === aEnd ? a : a.twin;
        const placed = takeRingPlace(bOut, aOut, bound);
        if (placed && bEnd.halfEdge === bOut) setOutgoing(bEnd, aOut);
        moved.push([aEnd, bEnd, aOut, placed]);
    }
    for (const [aEnd, bEnd, , placed] of moved) {
        for (const h of mesh.halfEdges.values()) if (h.vertex === aEnd) retargetEnd(h, bEnd);
        mesh.spatialIndex.remove(aEnd.id);
        mesh.vertices.delete(aEnd.id);
        if (!placed) resortVertexRingByScan(mesh, bEnd);
    }
    mesh.deleteEntities(new Set([...(tipB0 ? [b0.id] : []), ...(tipB1 ? [b1.id] : [])]));
    return true;
}

/**
 * A crossing of `faces` that cut only one of them, where the other is
 * already divided along the line: each new edge between two faces joins
 * the other's edge between two faces that runs between the same points,
 * so the crossing is one edge with four faces round it, as where the
 * crossing cut both (`CommitImprint`'s `joinCrossings`; decision
 * 2026-11-28). A sheet crossing the ground along a line the ground was
 * divided on before kept a copy of that line otherwise.
 * @internal
 */
export function joinOntoUncutEdges(mesh: HalfEdgeMesh, cut: readonly { faceId: string; edges: HalfEdge[] }[], faces: readonly Face[]): void {
    if (cut.length !== 1) return;
    const other = faces.find((f) => f.id !== cut[0].faceId);
    const ops = radialEdgeOpsOrNull();
    if (!other || mesh.faces.get(other.id) !== other || !ops) return;
    const tol = activeWeldTolerance();
    const faced = (h: HalfEdge): boolean => mesh.halfEdges.get(h.id) === h && !!h.face && !!h.twin?.face;
    const near = (a: Vertex, b: Vertex): boolean => cornersMeet(a, b, tol);
    const edges = mesh.getFaceHalfEdges(other).filter(faced);
    for (const h of cut[0].edges) {
        if (!faced(h)) continue;
        const g = edges.find((x) => faced(x) && (
            (near(x.vertex, h.vertex) && near(x.twin!.vertex, h.twin!.vertex))
            || (near(x.vertex, h.twin!.vertex) && near(x.twin!.vertex, h.vertex))));
        if (!g) continue;
        try {
            ops.addEdgeUse(mesh, g, h);
        } catch (e) {
            if (!(e instanceof ops.EdgeUseRejection)) throw e;
        }
    }
}

/**
 * Weld each wire of `second` onto a coincident wire of `first` (the two
 * faces' copies of the curve their crossing stops inside each of).
 * @internal
 */
export function weldCrossingWires(mesh: HalfEdgeMesh, first: readonly HalfEdge[], second: readonly HalfEdge[]): void {
    const wire = (h: HalfEdge): boolean => mesh.halfEdges.get(h.id) === h && isDetachedWire(h);
    for (const w of second) {
        if (!wire(w)) continue;
        for (const x of first) if (wire(x) && x !== w && x.twin !== w && weldWireCopies(mesh, x, w)) break;
    }
}

/**
 * Part the shared line `w` into its two copies, each ending at a tip of its
 * own where the other sheet's outline was: `w` (its ids kept) on the sheet
 * at its origin, the new copy on the sheet at its end.
 * @internal
 */
function splitSharedLine(mesh: HalfEdgeMesh, w: HalfEdge): SharedLinePair {
    const t = w.twin!;
    const u0 = t.vertex, u1 = w.vertex;
    // `w` leaves `u1`: its end there is a tip of its own.
    const tip1 = mesh.addVertex(u1.position.clone());
    // The other sheet's copy, from a tip at `u0` to `u1`.
    const tip0 = mesh.addVertex(u0.position.clone());
    const { h1, h2 } = mesh.createHalfEdgePair(tip0, u1, edgeCurveFromJSON(edgeCurveToJSON(w.curve)));
    // At `u1` the copy takes `t`'s place in the ring: the same line
    // leaving the same vertex (`takeRingPlace`).
    const placed = takeRingPlace(t, h2, mesh.loopWalkBound());
    if (u1.halfEdge === t) setOutgoing(u1, placed ? h2 : null);
    retargetEnd(w, tip1);
    setOutgoing(tip1, t);
    if (!placed) {
        // A ring that does not close: both ends sorted again from a scan.
        resortVertexRingByScan(mesh, tip1);
        resortVertexRingByScan(mesh, u1);
    }
    linkEdgePairAtVertex(mesh, tip0, h1, h2, true);
    return { kept: w, copy: h1 };
}

/**
 * Part every shared line of `mesh` into its copies (before an edit).
 * `first` runs once before the first is parted, when there is one (the
 * caller records the state it parts them from).
 * @internal
 */
export function splitSharedLines(mesh: HalfEdgeMesh, first?: () => void): SharedLinePair[] {
    const shared: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    for (const h of mesh.halfEdges.values()) {
        if (seen.has(h) || !isDetachedWire(h)) continue;
        seen.add(h);
        if (h.twin) seen.add(h.twin);
        if (sharedLineFaces(mesh, h)) shared.push(h);
    }
    if (shared.length > 0) first?.();
    return shared.map((w) => splitSharedLine(mesh, w));
}

/** The ends of `lines` (each by its two ends) that an edge along the line still leaves. */
function linesStillThere(mesh: HalfEdgeMesh, lines: readonly (readonly [Vector3, Vector3])[]): Vector3[] {
    const tol = activeWeldTolerance();
    const ends = lines.flatMap(([p, q]) => [[p, q], [q, p]] as const);
    const out = new Set<Vector3>();
    for (const h of mesh.halfEdges.values()) {
        const from = h.twin!.vertex.position, to = h.vertex.position;
        for (const [p, q] of ends) {
            if (out.has(p) || from.distanceTo(p) > tol) continue;
            // (A piece of it ends between: a straight line alone is cut so here.)
            const between = h.curve.type === 'line' && Math.abs(to.distanceTo(p) + to.distanceTo(q) - p.distanceTo(q)) <= tol;
            if (to.distanceTo(q) <= tol || between) out.add(p);
        }
    }
    return [...out];
}

/**
 * After an edit: weld each pair that is still two coincident wires; a pair
 * one of which was erased loses the other too; any other pair (a loop
 * closed on one copy, a copy moved) stays apart. Returns how many pairs
 * changed the mesh.
 * @internal
 */
export function settleSharedLines(mesh: HalfEdgeMesh, pairs: readonly SharedLinePair[]): number {
    let changed = 0;
    const live = (h: HalfEdge) => mesh.halfEdges.get(h.id) === h;
    const freed = new Set<Vertex>();
    const gone: [Vector3, Vector3][] = [];
    for (const { kept, copy } of pairs) {
        const k = live(kept), c = live(copy);
        if (k && c) {
            if (weldWireCopies(mesh, kept, copy)) changed++;
            continue;
        }
        const left = k ? kept : c ? copy : null;
        if (!left || !isDetachedWire(left)) continue;
        // One copy erased: the line was erased. Its tip goes with it.
        const ends = [left.twin!.vertex, left.vertex];
        gone.push([ends[0].position.clone(), ends[1].position.clone()]);
        const tip = ends.find((v) => tipOf(mesh, v, left));
        if (tip) mesh.deleteEntities(new Set([tip.id]));
        else mesh.deleteEntities(new Set([left.id, left.twin!.id]));
        for (const v of ends) freed.add(v);
        changed++;
    }
    // An end a line was the last edge of goes too, as a corner left with
    // no edge does in any erase (#1794: the other sheet's edges at it were
    // erased in the same step). One pass over the half-edges for them all.
    if (freed.size > 0) {
        const bare = new Set(freed);
        for (const h of mesh.halfEdges.values()) bare.delete(h.vertex);
        const loose = [...bare].filter((v) => mesh.vertices.get(v.id) === v);
        if (loose.length > 0) mesh.deleteEntities(new Set(loose.map((v) => v.id)));
        // An end the line split an edge at is whole again, as erasing any
        // line that ended on an edge leaves it (kernel issue
        // https://github.com/commonplace-technologies/kernel/issues/1797):
        // the other sheet's side, where only its copy of the line met it.
        // Not at the end of a line that is still there, whole or in pieces,
        // which the edit made again under other ids (a draw that divides
        // the sheet it lies in): nothing was erased, and a corner drawn
        // there stays.
        const drawnAgain = linesStillThere(mesh, gone);
        const ends = [...freed].filter((v) => !bare.has(v) && mesh.vertices.get(v.id) === v && !drawnAgain.some((p) => p.distanceTo(v.position) <= activeWeldTolerance()));
        if (ends.length > 0) {
            // A flat face that gets its fourth edge back re-derives its
            // quad-ruled descriptor, as in any erase (ADR-003).
            const healed = new Set<Face>();
            for (const h of mesh.halfEdges.values()) {
                if (h.face?.surface.kind === 'planar' && ends.includes(h.vertex)) healed.add(h.face);
            }
            new MergeController(mesh).mergeCollinearEdges(new Set(ends.map((v) => v.id)));
            joinCircleArcsAt(mesh, ends);
            for (const f of healed) {
                if (mesh.faces.has(f.id) && f.surface.kind === 'planar') f.surface = makeQuadRuledSurface(mesh.getFaceEdges(f, 'outer'));
            }
        }
    }
    return changed;
}

/**
 * The vertex a segment drawn from `found` toward `toward` starts at, when
 * a shared line parted for the edit (or two sheets meeting only at a
 * point, ADR-110 D4) leaves more than one vertex there: the one whose
 * sheet holds the segment, a flat face at it (or holding its wire) whose
 * plane the segment lies in. `found` when none is better.
 * @internal
 */
export function vertexForSegment(mesh: HalfEdgeMesh, found: Vertex, toward: Vector3): Vertex {
    const tol = activeWeldTolerance();
    const here: Vertex[] = [];
    for (const c of mesh.spatialIndex.query(found.position, tol)) {
        if (c.type !== 'vertex') continue;
        const x = mesh.vertices.get(c.id);
        if (x && x.position.distanceTo(found.position) <= tol) here.push(x);
    }
    if (here.length < 2) return found;
    const dir = toward.clone().sub(found.position);
    const len = dir.length();
    if (len <= tol) return found;
    dir.divideScalar(len);
    const holds = (x: Vertex): boolean => {
        const faces = new Set<Face>(facesAt(mesh, x));
        for (const h of ringAt(mesh, x)) {
            if (!isDetachedWire(h)) continue;
            const f = faceHoldingWire(mesh, h);
            if (f) faces.add(f);
        }
        for (const f of faces) {
            const n = flatFaceNormal(mesh, f);
            if (n && Math.abs(n.dot(dir)) * len <= tol) return true;
        }
        return false;
    };
    if (holds(found)) return found;
    return here.find((x) => x !== found && holds(x)) ?? found;
}
