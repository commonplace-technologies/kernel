/**
 * LinkSplice — small link writes that callers outside `half-edge/` made by
 * hand (plan 122 H6: the mesh's links are written in the kernel).
 * @internal
 */
import { writeRingFromThreading } from './VertexRing';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';

/**
 * Point each of `halfEdges` at `face`, before its loop is threaded (when it
 * is, `assignLoopFace` walks it instead); `null` lets them go.
 *
 * @internal
 */
export function claimHalfEdges(halfEdges: readonly HalfEdge[], face: Face | null): void {
    for (const h of halfEdges) h.face = face;
}

/**
 * Close an open chain of half-edges into a loop: `last` runs into `first`,
 * and the ring at their shared vertex follows (ADR-109).
 *
 * @internal
 */
export function closeChain(last: HalfEdge, first: HalfEdge): void {
    last.next = first;
    first.prev = last;
    writeRingFromThreading([last]);
}

/**
 * Thread each of `loops` into a cycle (`next`/`prev` in order), point its
 * half-edges at `face`, and write the rings from the threading (ADR-109).
 *
 * @internal
 */
export function threadLoops(loops: readonly (readonly HalfEdge[])[], face: Face): void {
    for (const loop of loops) {
        for (let i = 0; i < loop.length; i++) {
            const h = loop[i], n = loop[(i + 1) % loop.length];
            h.next = n;
            n.prev = h;
            h.face = face;
        }
        writeRingFromThreading(loop);
    }
}

/**
 * Point `face`'s loop `index` (0 the outer loop, `i` its inner loop `i − 1`)
 * at `head`.
 *
 * @internal
 */
export function setLoopRoot(face: Face, index: number, head: HalfEdge): void {
    if (index === 0) face.outerLoop = head;
    else face.innerLoops.splice(index - 1, 1, head); // not by index: the journal would not see it
}

/**
 * Re-root every loop of `face` whose root is in `dead` at `replacement`.
 *
 * @internal
 */
export function rerootLoops(face: Face, dead: ReadonlySet<HalfEdge>, replacement: HalfEdge): void {
    if (face.outerLoop && dead.has(face.outerLoop)) face.outerLoop = replacement;
    face.innerLoops = face.innerLoops.map((r) => (dead.has(r) ? replacement : r));
}

/**
 * Thread `h` between `prev` and `next` (`prev → h → next`); `h` for both
 * makes it a loop of its own. The ring is the caller's to write.
 *
 * @internal
 */
export function threadBetween(h: HalfEdge, prev: HalfEdge, next: HalfEdge): void {
    h.prev = prev;
    prev.next = h;
    h.next = next;
    next.prev = h;
}

/**
 * Take `h` out of its face's loop: its neighbors join, and a loop root at
 * `h` moves to the one after it. `h`'s own links are left as they were.
 *
 * @internal
 */
export function unthreadFromLoop(h: HalfEdge): void {
    const p = h.prev!, n = h.next!;
    p.next = n;
    n.prev = p;
    const f = h.face;
    if (f) rerootLoops(f, new Set([h]), n);
}

/**
 * Set the face each of `halfEdges` lies on (`null`: none).
 *
 * @internal
 */
export function setHalfEdgeFace(halfEdges: readonly HalfEdge[], face: Face | null): void {
    for (const h of halfEdges) h.face = face;
}

/**
 * Name `h` as `v`'s outgoing half-edge (`null`: `v` has none).
 *
 * @internal
 */
export function setOutgoing(v: Vertex, h: HalfEdge | null): void {
    v.halfEdge = h;
}

/**
 * Make `h` end at `v` instead (a merge of two vertices).
 *
 * @internal
 */
export function retargetEnd(h: HalfEdge, v: Vertex): void {
    h.vertex = v;
}

/**
 * Pair `x` and `y` as twins.
 *
 * @internal
 */
export function linkTwins(x: HalfEdge, y: HalfEdge): void {
    x.twin = y;
    y.twin = x;
}

/**
 * Clear `h`'s stored ring entries (`rotationNext`, and `radialNext` unless
 * `radialOnly`), for a caller that writes them again from the threading.
 *
 * @internal
 */
export function clearRingEntries(h: HalfEdge, radialOnly = false): void {
    if (!radialOnly) h.rotationNext = null;
    h.radialNext = null;
}

/**
 * Thread `b` after `a` in a face loop (`a.next = b`, `b.prev = a`). The
 * ring is the caller's to write.
 *
 * @internal
 */
export function linkNext(a: HalfEdge, b: HalfEdge): void {
    a.next = b;
    b.prev = a;
}

/**
 * Take each of `halfEdges` out of any face loop (`next` and `prev` cleared).
 *
 * @internal
 */
export function clearThreading(halfEdges: readonly HalfEdge[]): void {
    for (const h of halfEdges) {
        h.next = null;
        h.prev = null;
    }
}

/**
 * Set `face`'s outer-loop root (`null`: none yet).
 *
 * @internal
 */
export function setOuterLoop(face: Face, root: HalfEdge | null): void {
    face.outerLoop = root;
}

/**
 * Set `face`'s inner-loop roots.
 *
 * @internal
 */
export function setInnerLoops(face: Face, roots: HalfEdge[]): void {
    face.innerLoops = roots;
}
