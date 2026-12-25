/**
 * ADR-109 — the vertex ring, stored apart from the face loops.
 *
 * `HalfEdge.rotationNext` is the ring of outgoing half-edges around a
 * vertex (ADR-109 D1/D2). Every walk around a vertex reads it, through
 * {@link ringNext}, {@link collectVertexRing} or {@link ringPredecessor};
 * none reads the face loops for it (`VertexRingInventory.test.ts` pins the
 * face-loop steps that remain). A face loop (`next` / `prev`) is the
 * face's boundary, and is threaded FROM the ring: at a vertex, an
 * arriving half-edge goes on along the next outgoing half-edge in the
 * ring that is threaded. A wire is in the ring and in no `.next` chain (a
 * detached wire, {@link isDetachedWire}).
 *
 * Who writes it. The vertex sorts write the ring from the order they
 * decide, and the loops through the vertex from the ring
 * ({@link writeFanOrder}); so do the operations that thread a vertex anew
 * ({@link threadVertexFromRing}, {@link detachWire}, {@link attachWire}).
 * Surgery that splices face loops by hand (the shell builders, the Euler
 * operators, the Booleans' assembly) writes the entries it changed from
 * the loops it built ({@link writeRingFromThreading} and its siblings),
 * which keep every detached wire where it was: there a splice is a change
 * of some `x.next`, which is exactly a change of the ring entry
 * `x.twin.rotationNext`, and the operation writes it once it is done.
 * Validator rule 25 checks the two agree: the ring is a ring at every
 * vertex, and the face loops follow it.
 *
 * Phases 1–3 wrote the ring alongside the threading and checked every
 * read against it (a read-time cross-check, removed in phase 5).
 *
 * @module
 */
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import { collectVertexFans } from './RadialRingCore';
import { collectVertexRing, RingLap, VertexRingCorruption } from './VertexRingWalk';

// The bounded ring walk lives in its own module so `RadialRingCore` can
// call it without importing this one (plan 132 W1: no runtime import cycles).
export { collectVertexRing, collectWholeVertexRing, RingLap, VertexRingCorruption } from './VertexRingWalk';
export type { VertexRingCorruptionReason } from './VertexRingWalk';

/**
 * The successor of `h` in the ring of outgoing half-edges around its
 * origin vertex: `h.rotationNext`, the stored ring (ADR-109 D1/D2). A walk
 * around a vertex reads the ring through this one function, in the order
 * the classic `h → h.twin.next` walk visited it, detached wires included.
 * `null` when the ring has no successor.
 *
 * @internal
 */
export function ringNext(h: HalfEdge): HalfEdge | null {
    return h.rotationNext;
}

// ---------------------------------------------------------------------------
// Phase 3 — a ring that does not close is corruption (the walk and its
// error: VertexRingWalk.ts).
// ---------------------------------------------------------------------------

/**
 * Remove deleted half-edges from the stored ring of `v` (ADR-109 phase 3).
 *
 * Walks the ring as it was before the deletion (the deleted members still
 * carry their successors) and links the survivors in the same cyclic
 * order. A member survives when it and its twin are both kept: a
 * half-edge whose twin is deleted has no origin, so it leaves every ring
 * (its own entry becomes `null`). `v.halfEdge` stays where it was when it
 * survives, and otherwise moves to the next survivor in ring order (or
 * `null` when none is left).
 *
 * Returns `false`, changing nothing, when the old ring does not close; the
 * caller then falls back to rebuilding `v.halfEdge` the old way.
 * O(deg v).
 *
 * @internal
 */
export function removeDeletedFromRing(
    v: Vertex,
    isDeleted: (h: HalfEdge) => boolean,
    bound: number,
): boolean {
    let members: HalfEdge[];
    try {
        members = collectVertexRing(v, bound, 'deleteEntities');
    } catch (e) {
        if (e instanceof VertexRingCorruption) return false;
        throw e;
    }
    const keep = (h: HalfEdge): boolean => !isDeleted(h) && !!h.twin && !isDeleted(h.twin);
    const survivors: HalfEdge[] = [];
    let anchorIndex = -1;
    for (const m of members) {
        if (keep(m)) {
            if (m === v.halfEdge) anchorIndex = survivors.length;
            survivors.push(m);
        } else if (!isDeleted(m)) {
            m.rotationNext = null;
        }
    }
    if (survivors.length === 0) {
        v.halfEdge = null;
        return true;
    }
    for (let i = 0; i < survivors.length; i++) {
        survivors[i].rotationNext = survivors[(i + 1) % survivors.length];
    }
    if (anchorIndex < 0) {
        // The anchor was deleted: the first survivor after it in ring
        // order. `members[0]` is the old anchor, so that is survivors[0].
        anchorIndex = 0;
    }
    v.halfEdge = survivors[anchorIndex];
    return true;
}

/**
 * ADR-110 phase 3 — {@link removeDeletedFromRing} for a fan other than the
 * anchor's (`members`, one cycle of the ring, read before the deletion):
 * the survivors are linked in the same cyclic order; a member whose twin
 * is deleted leaves the ring. O(|members|).
 *
 * @internal
 */
export function removeDeletedFromCycle(members: readonly HalfEdge[], isDeleted: (h: HalfEdge) => boolean): void {
    const survivors: HalfEdge[] = [];
    for (const m of members) {
        if (!isDeleted(m) && !!m.twin && !isDeleted(m.twin)) survivors.push(m);
        else if (!isDeleted(m)) m.rotationNext = null;
    }
    for (let i = 0; i < survivors.length; i++) survivors[i].rotationNext = survivors[(i + 1) % survivors.length];
}

/**
 * ADR-109 phase 4 — the first half-edge after `h` in the stored ring
 * that is threaded (not a detached wire). For a threaded `h` this is
 * the entry the threading must give, `h.twin.next`; the two rings
 * differ exactly by the detached wires. `null` when the stored ring has
 * no successor, and when the walk circles detached wires without
 * coming back to `h` (a corrupt ring: {@link RingLap}). No limit on the
 * number of wires: a valid ring of any size is walked to its end.
 *
 * @internal
 */
export function threadedSuccessor(h: HalfEdge): HalfEdge | null {
    let r = h.rotationNext ?? null;
    const lap = new RingLap(h);
    while (r && r !== h && isDetachedWire(r)) {
        if (lap.circled(r)) return null;
        r = r.rotationNext ?? null;
    }
    return r;
}

/**
 * Write `h`'s ring entry from the threading, keeping the detached wires
 * that follow `h` in the stored ring (ADR-109 phase 4). In phases 1–3
 * there were none and this was `h.rotationNext = h.twin.next`. A
 * detached `h` is threaded into nothing, so its own entry is left as it
 * is. Otherwise the run of detached wires after `h` stays after `h`, and
 * the run ends at the threaded successor `h.twin.next`.
 */
function deriveEntryKeepingDetached(h: HalfEdge): void {
    if (isDetachedWire(h)) return;
    const t = h.twin;
    const target = t ? t.next : null;
    let last: HalfEdge = h;
    let r = h.rotationNext ?? null;
    const lap = new RingLap(h);
    while (r && r !== target && r !== h && isDetachedWire(r)) {
        // Detached wires circling without coming back to `h`: the ring
        // was corrupt before this write, and writing into it would hide
        // that. The operation fails and is rolled back (ADR-109 D5).
        if (lap.circled(r)) {
            throw new VertexRingCorruption('deriveEntryKeepingDetached', h.twin?.vertex.id ?? '?', 'does-not-close', `detached wires after ${h.id} circle without returning`);
        }
        last = r;
        r = r.rotationNext ?? null;
    }
    last.rotationNext = target;
}

/**
 * ADR-109 phase 4 — take `h` out of the stored ring around its origin:
 * its ring predecessor now leads to its successor. A ring of one is left
 * as it is (the caller is removing the vertex's last edge). Returns the
 * predecessor, or `null` when `h` was alone or its ring does not close
 * (the walk circles without meeting `h`: {@link RingLap}). O(deg).
 *
 * @internal
 */
export function removeFromRing(h: HalfEdge): HalfEdge | null {
    const succ = h.rotationNext;
    if (!succ || succ === h) return null;
    let p: HalfEdge = succ;
    const lap = new RingLap(succ);
    while (p.rotationNext !== h) {
        const n = p.rotationNext;
        // Back at the start without meeting `h`: nothing leads to it
        // (already out of the ring). Circling elsewhere: corrupt.
        if (!n || n === succ || lap.circled(n)) return null;
        p = n;
    }
    p.rotationNext = succ;
    return p;
}

/**
 * Exchange the ring successors of `a` and `b` (Guibas and Stolfi's splice):
 * two rings become one, each going on into the other, and one ring that
 * holds both becomes two. O(1).
 *
 * @internal
 */
export function spliceRings(a: HalfEdge, b: HalfEdge): void {
    const after = a.rotationNext;
    a.rotationNext = b.rotationNext;
    b.rotationNext = after;
}

/**
 * ADR-109 phase 4 — before an operation deletes `h` and writes the ring
 * from the threading it leaves: the ring entries that derivation does
 * not write. A detached `h` is in no `.next` chain, so it leaves its ring
 * here ({@link removeFromRing}). A threaded `h` whose ring predecessor is
 * a detached wire leaves it here too: a detached entry is never written
 * from the threading, and so does one whose ring successor is a detached
 * wire: the derivation of the predecessor's entry walks on through
 * detached members from where the predecessor now leads, and would
 * otherwise stop at `h` and drop the wires after it. Any other entry is
 * left to the derivation, as it was before free wires were detached.
 * O(deg).
 *
 * @internal
 */
export function releaseFromRing(h: HalfEdge): void {
    if (isDetachedWire(h)) {
        removeFromRing(h);
        return;
    }
    const succ = h.rotationNext;
    if (!succ || succ === h) return;
    let p: HalfEdge = succ;
    const lap = new RingLap(succ);
    while (p.rotationNext !== h) {
        const n = p.rotationNext;
        if (!n || n === succ || lap.circled(n)) return;
        p = n;
    }
    if (isDetachedWire(p) || isDetachedWire(succ)) p.rotationNext = succ;
}

/**
 * ADR-109 phase 4 — write a vertex's ring, and the face loops through it,
 * from a sorted fan.
 *
 * `order` is every outgoing half-edge of one vertex in the cyclic order a
 * vertex sort decided (each sort's `edges` / `final` array, CCW about the
 * vertex). The ring runs the other way through it, as the threaded rule
 * always did (`order[i+1].twin.next = order[i]` made `order[i+1]`'s ring
 * successor `order[i]`), so the ring is written from the sort's own order
 * rather than read back from the threading: `order[i+1].rotationNext =
 * order[i]`.
 *
 * The face loops through the vertex are then written from that ring: an
 * arriving half-edge continues out along the next outgoing half-edge in
 * the ring that is threaded. A DETACHED wire (see {@link isDetachedWire})
 * is in the ring and in no `.next` chain, so it is skipped and its own
 * `next` / `prev` stay `null`. Every other half-edge is threaded exactly
 * as before, so on a fan with no detached wire the result is the old
 * relink, pointer for pointer.
 *
 * `detached` names the half-edges of `order` that are detached wires
 * (both halves are left out of the threading). O(|order|).
 *
 * @internal
 */
export function writeFanOrder(order: readonly HalfEdge[], detached?: ReadonlySet<HalfEdge>): void {
    const n = order.length;
    if (n === 0) return;
    for (let i = 0; i < n; i++) {
        const a = order[i];
        const b = order[(i + 1) % n];
        b.rotationNext = b.twin ? a : null;
    }
    if (!detached || detached.size === 0) {
        for (let i = 0; i < n; i++) {
            const a = order[i];
            const b = order[(i + 1) % n];
            if (b.twin) {
                b.twin.next = a;
                a.prev = b.twin;
            }
        }
        return;
    }
    for (const w of detached) {
        w.prev = null;
        if (w.twin) w.twin.next = null;
    }
    for (let i = 0; i < n; i++) {
        const b = order[(i + 1) % n];
        if (detached.has(b) || !b.twin) continue;
        // The next threaded outgoing half-edge after `b` in the ring.
        let a = b.rotationNext!;
        let k = 0;
        while (detached.has(a) && k++ < n) a = a.rotationNext!;
        if (detached.has(a)) continue;
        b.twin.next = a;
        a.prev = b.twin;
    }
}

/**
 * ADR-109 phase 4 — the half-edge whose ring successor is `h`: `h`'s
 * predecessor around its origin (the clockwise step, which the threading
 * read as `h.prev.twin`). `null` when the ring does not close within
 * `bound` steps or `h` has no successor. O(deg).
 *
 * @internal
 */
export function ringPredecessor(h: HalfEdge, bound: number): HalfEdge | null {
    let p: HalfEdge | null = h.rotationNext ?? null;
    let k = 0;
    while (p && p.rotationNext !== h) {
        p = p.rotationNext ?? null;
        if (++k > bound) return null;
    }
    return p;
}

/**
 * ADR-109 phase 4 — write the threading through `v` from its stored
 * ring, leaving the ring as it is: each arriving half-edge continues out
 * along the next outgoing half-edge in the ring that is threaded, and
 * every detached wire (`isDetachedWire`) is left out. Used when an
 * operation has changed which half-edges at `v` are detached (a wire
 * taken out of the threading, or a detached wire given a face). Moves
 * `v.halfEdge` off a detached wire when a threaded edge is there.
 * Throws `VertexRingCorruption` when the ring does not close within
 * `bound`. O(deg). `from` (an outgoing half-edge of `v`) names the ring
 * cycle to thread, at a vertex with more than one (see
 * {@link collectVertexRing}).
 *
 * @internal
 */
export function threadVertexFromRing(v: Vertex, bound: number, site: string, from?: HalfEdge | null): void {
    const ring = collectVertexRing(v, bound, site, from);
    if (ring.length === 0) return;
    const detached = new Set(ring.filter(isDetachedWire));
    writeFanOrder(ring.slice().reverse(), detached);
    if (v.halfEdge && detached.has(v.halfEdge)) {
        v.halfEdge = ring.find((h) => !detached.has(h)) ?? v.halfEdge;
    }
}

/**
 * ADR-109 phase 4 — take the wire `h` (no face on either side) out of
 * every `.next` chain, keeping it in both vertex rings: it becomes a
 * detached wire. The threading at both ends is written again from the
 * rings without it. Returns `false`, changing nothing, when either half
 * has a face. O(deg).
 *
 * @internal
 */
export function detachWire(h: HalfEdge, bound: number, site: string): boolean {
    const t = h.twin;
    if (!t || h.face !== null || t.face !== null) return false;
    if (isDetachedWire(h)) return true;
    h.next = null; h.prev = null; t.next = null; t.prev = null;
    // ADR-110 D4 — the fan the wire is in at each end (its half leaving
    // that end), which at a vertex with more than one fan need not be the
    // anchor's.
    threadVertexFromRing(t.vertex, bound, site, h);
    if (h.vertex !== t.vertex) threadVertexFromRing(h.vertex, bound, site, t);
    return true;
}

/**
 * ADR-109 phase 4 — the inverse of {@link detachWire}: thread a detached
 * wire into the `.next` chains through both its ends, where its ring
 * position puts it (each arriving half-edge continues out along the next
 * outgoing half-edge in the ring that is threaded, the wire now
 * included). For an operation that builds on a wire's threading (a digon
 * on an existing wire, a loft between two wire rails): it calls this on
 * its input wires first and then works as it always did. A wire that is
 * already threaded is left as it is. O(deg).
 *
 * @internal
 */
export function attachWire(h: HalfEdge | null | undefined, bound: number, site: string): void {
    if (!h || !isDetachedWire(h)) return;
    const t = h.twin!;
    for (const v of h.vertex === t.vertex ? [h.vertex] : [h.vertex, t.vertex]) {
        // ADR-110 D4 — the fan the wire is in (its half leaving `v`), which
        // at a vertex with more than one fan need not be the anchor's.
        const ring = collectVertexRing(v, bound, site, t.vertex === v ? h : t);
        const detached = new Set(ring.filter((e) => e !== h && e !== t && isDetachedWire(e)));
        writeFanOrder(ring.slice().reverse(), detached);
        if (v.halfEdge && detached.has(v.halfEdge)) {
            v.halfEdge = ring.find((e) => !detached.has(e)) ?? v.halfEdge;
        }
    }
}

/**
 * ADR-109 phase 4 — thread every detached wire at the given vertices
 * ({@link attachWire}) and return them. For an operation that splices
 * `.next` by hand at those vertices and derives the ring from the
 * threading afterwards: it sees every edge at the vertex threaded, as it
 * did before free wires were detached, and the ring it derives is exact.
 * Pass the result to {@link detachFreeWires} when it is done. O(Σ deg).
 *
 * @internal
 */
export function attachWiresAt(vertices: Iterable<Vertex>, bound: number, site: string): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const v of vertices) {
        // ADR-110 D4 — every fan at `v`, not only the anchor's.
        for (const h of collectVertexFans(v, bound, site).flat()) {
            if (isDetachedWire(h)) {
                attachWire(h, bound, site);
                out.push(h);
            }
        }
    }
    return out;
}

/**
 * ADR-109 phase 4 — detach again each of `wires` that still has no face
 * on either side ({@link detachWire}). The second half of
 * {@link attachWiresAt}. A wire the operation gave a face, or removed,
 * is left alone.
 *
 * @internal
 */
export function detachFreeWires(
    wires: Iterable<HalfEdge>,
    isLive: (h: HalfEdge) => boolean,
    bound: number,
    site: string,
): void {
    for (const h of wires) {
        if (!isLive(h) || !h.twin || h.face !== null || h.twin.face !== null) continue;
        detachWire(h, bound, site);
    }
}

/**
 * ADR-109 phase 4 — a wire that is in the ring and in no `.next` chain:
 * both halves have no face, and neither is threaded (`next` and `prev`
 * are `null` on both). Today this is a wire running out of a CLOSED fan
 * into no face's wedge (the line through a solid between two of its
 * corners, ADR-108 K9 row 1); every other wire is still threaded into the
 * loop of the face (slit) or boundary (gap) whose sector it lies in.
 *
 * @internal
 */
export function isDetachedWire(h: HalfEdge): boolean {
    const t = h.twin;
    return !!t && h.face === null && t.face === null
        && h.next === null && h.prev === null && t.next === null && t.prev === null;
}

/**
 * Write the ring entry of every half-edge in `outgoing` from the
 * threading. Used after a vertex sort, where `outgoing` is the vertex's
 * full set of outgoing half-edges: the sort relinks `x.next` only for the
 * half-edges `x` arriving at that vertex, i.e. the twins of `outgoing`, so
 * these are exactly the ring entries it can have changed. O(|outgoing|).
 *
 * @internal
 */
export function writeVertexRingFromThreading(outgoing: Iterable<HalfEdge>): void {
    for (const h of outgoing) deriveEntryKeepingDetached(h);
}

/**
 * Write the ring from the threading on BOTH sides of every half-edge in
 * `touched`: `h.rotationNext` from `h.twin.next`, and
 * `h.twin.rotationNext` from `h.next`. The second is the entry an
 * assignment to `h.next` changes, so passing every half-edge whose
 * `.next` (or `.twin`) an operation assigned covers that operation.
 * `null` / `undefined` members are skipped, so callers may pass optional
 * neighbors as they are. O(|touched|).
 *
 * @internal
 */
export function writeRingFromThreading(touched: Iterable<HalfEdge | null | undefined>): void {
    for (const h of touched) {
        if (!h) continue;
        deriveEntryKeepingDetached(h);
        if (h.twin) deriveEntryKeepingDetached(h.twin);
    }
}

/**
 * {@link writeRingFromThreading} over every half-edge on every loop (outer
 * and inner, threaded view) of `faces`. For shell builders and other
 * surgery that relinks whole loops: passing every face whose loop the
 * operation built or re-spliced covers each `.next` it assigned on those
 * loops and, through the two-sided write, on their twins. Each loop walk
 * stops after `bound` steps (pass `mesh.loopWalkBound()`), so a loop that
 * does not close cannot hang it. O(total loop length).
 *
 * @internal
 */
export function writeRingAroundFaces(
    faces: Iterable<Face | null | undefined>,
    bound: number,
): void {
    for (const f of faces) {
        if (!f) continue;
        writeRingAlongLoop(f.outerLoop, bound);
        for (const root of f.innerLoops) writeRingAlongLoop(root, bound);
    }
}

/**
 * {@link writeRingFromThreading} over the `.next` cycle through `root`
 * (bounded by `bound` steps). For a null-face boundary loop, which no face
 * names.
 *
 * @internal
 */
export function writeRingAlongLoop(root: HalfEdge | null, bound: number): void {
    let h = root;
    let steps = 0;
    while (h) {
        deriveEntryKeepingDetached(h);
        if (h.twin) deriveEntryKeepingDetached(h.twin);
        h = h.next;
        if (h === root || ++steps > bound) break;
    }
}
