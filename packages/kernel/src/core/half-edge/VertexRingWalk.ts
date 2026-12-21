/**
 * The bounded walk around a vertex's stored ring (ADR-109 D5): the ring of
 * outgoing half-edges from `v.halfEdge`, and the error a ring that does not
 * close throws.
 *
 * Out of `VertexRing.ts` (which re-exports both) so `RadialRingCore.ts`
 * walks a ring without importing `VertexRing` back (plan 132 W1: no
 * runtime import cycles in the kernel package).
 */
import type { HalfEdge, Vertex } from './HalfEdgeMesh';

/**
 * Why a walk around a vertex found its ring corrupt.
 *
 * - `no-successor` — a member has no stored successor, or no twin.
 * - `foreign-member` — a member does not leave the vertex being walked.
 * - `does-not-close` — the walk ran past its bound without returning to
 *   its start (a rho-shaped ring).
 * - `stale-anchor` — `v.halfEdge` is not a half-edge of the mesh.
 *
 * @internal
 */
export type VertexRingCorruptionReason =
    | 'no-successor'
    | 'foreign-member'
    | 'does-not-close'
    | 'stale-anchor';

/**
 * A walk around a vertex found the stored ring corrupt (ADR-109 D5). The
 * earlier bounded walkers used to return what they had collected
 * so far (a partial ring, or `null` for "no such edge"), which callers
 * could not tell from a complete answer. They throw this instead, so a
 * command that meets a corrupt ring fails and is rolled back rather than
 * acting on half the ring.
 *
 * @internal
 */
export class VertexRingCorruption extends Error {
    /** The accessor that walked the ring. */
    readonly site: string;
    /** The vertex whose ring is corrupt. */
    readonly vertexId: string;
    /** What the walk found. */
    readonly reason: VertexRingCorruptionReason;

    constructor(site: string, vertexId: string, reason: VertexRingCorruptionReason, detail = '') {
        super(/* internal */ `${site}: the ring of vertex ${vertexId} is corrupt (${reason})${detail ? `: ${detail}` : ''}`);
        this.name = 'VertexRingCorruption';
        this.site = site;
        this.vertexId = vertexId;
        this.reason = reason;
    }
}

/**
 * The ring of outgoing half-edges around `v`, read from the stored ring
 * from `v.halfEdge`, in ring order. Empty when `v` has no edge.
 *
 * Reads `rotationNext` directly, not through `ringNext` (`VertexRing.ts`): the vertex
 * sort calls it while the threading at `v` may already have been relinked
 * by the operation that called the sort (the stored ring is the state
 * before that operation, which is what the sort needs).
 *
 * Throws {@link VertexRingCorruption} when the ring does not close within
 * `bound` steps (pass `mesh.loopWalkBound()`), when a member has no
 * successor or twin, or when a member does not leave `v`. O(deg v).
 *
 * `from` (an outgoing half-edge of `v`) starts the walk there instead. A
 * vertex where two fans meet only at the point (a triangle soup's pinch,
 * the tangent point of two equal crossing cylinders) has one ring cycle
 * per fan, and `v.halfEdge` names only one of them.
 *
 * @internal
 */
export function collectVertexRing(v: Vertex, bound: number, site: string, from?: HalfEdge | null): HalfEdge[] {
    const start = from ?? v.halfEdge;
    if (!start) return [];
    const out: HalfEdge[] = [];
    let h: HalfEdge = start;
    let steps = 0;
    do {
        if (!h.twin) throw new VertexRingCorruption(site, v.id, 'no-successor', `half-edge ${h.id} has no twin`);
        if (h.twin.vertex !== v) {
            throw new VertexRingCorruption(site, v.id, 'foreign-member', `half-edge ${h.id} leaves vertex ${h.twin.vertex.id}`);
        }
        out.push(h);
        const n = h.rotationNext;
        if (!n) throw new VertexRingCorruption(site, v.id, 'no-successor', `half-edge ${h.id}`);
        h = n;
        if (++steps > bound) throw new VertexRingCorruption(site, v.id, 'does-not-close', `${bound} steps`);
    } while (h !== start);
    return out;
}

/**
 * Whether a walk along `rotationNext` is circling a cycle that does not
 * pass through where it began, which only a corrupt ring holds (a
 * rho-shaped one; a valid ring is a cycle through every member). Brent's
 * cycle detection: one remembered member, moved to the walk's position at
 * each power of two steps; the walk meets it within about twice the
 * length of the rho. So the bound is the ring's own size, not a constant:
 * a valid vertex of any degree is walked to its end (this replaced a fixed 4096-step stop).
 * @internal
 */
export class RingLap {
    private mark: HalfEdge;
    private steps = 0;
    private power = 1;

    constructor(start: HalfEdge) {
        this.mark = start;
    }

    /** Call with each member the walk reaches; `true` once it is circling. */
    circled(r: HalfEdge): boolean {
        if (r === this.mark) return true;
        if (++this.steps === this.power) {
            this.mark = r;
            this.power *= 2;
            this.steps = 0;
        }
        return false;
    }
}

/**
 * {@link collectVertexRing} with no step bound to pass: the walk's bound
 * is the ring's own length. A ring that circles without returning to its
 * start (rho-shaped) is found by {@link RingLap} and throws
 * {@link VertexRingCorruption} (`does-not-close`), as do the other
 * corruptions {@link collectVertexRing} finds. For a reader that has a
 * vertex and no mesh to ask for `loopWalkBound()`. O(deg v).
 * @internal
 */
export function collectWholeVertexRing(v: Vertex, site: string, from?: HalfEdge | null): HalfEdge[] {
    const start = from ?? v.halfEdge;
    if (!start) return [];
    const out: HalfEdge[] = [];
    const lap = new RingLap(start);
    let h: HalfEdge = start;
    do {
        if (!h.twin) throw new VertexRingCorruption(site, v.id, 'no-successor', `half-edge ${h.id} has no twin`);
        if (h.twin.vertex !== v) {
            throw new VertexRingCorruption(site, v.id, 'foreign-member', `half-edge ${h.id} leaves vertex ${h.twin.vertex.id}`);
        }
        out.push(h);
        const n = h.rotationNext;
        if (!n) throw new VertexRingCorruption(site, v.id, 'no-successor', `half-edge ${h.id}`);
        h = n;
        if (h !== start && lap.circled(h)) throw new VertexRingCorruption(site, v.id, 'does-not-close', `circles after ${out.length} members`);
    } while (h !== start);
    return out;
}
