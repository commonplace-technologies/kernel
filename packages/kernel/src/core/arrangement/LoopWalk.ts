/** Walks of a face's loops by `.next`, for the loop fill (`LoopFill.ts`). */
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';

/**
 * `loop` (a face loop in order) rotated to start at `first`.
 * @internal
 */
export function loopFrom(loop: readonly HalfEdge[], first: HalfEdge): HalfEdge[] {
    const i = loop.indexOf(first);
    return i <= 0 ? [...loop] : [...loop.slice(i), ...loop.slice(0, i)];
}

/**
 * The loops of `loop`'s halves other than the one through `outline`, by
 * their `.next` walks: one root each. `closed` is false if a walk leaves
 * `loop` or does not close (the caller then takes the face off again).
 * @internal
 */
export function joinedIslands(loop: readonly HalfEdge[], outline: HalfEdge): { closed: boolean; roots: HalfEdge[] } {
    const on = new Set(loop);
    const seen = new Set<HalfEdge>();
    const closes = (root: HalfEdge): boolean => {
        let h: HalfEdge | null = root;
        let k = 0;
        while (h && on.has(h) && !seen.has(h) && k < loop.length) {
            seen.add(h);
            h = h.next;
            k++;
            if (h === root) break;
        }
        return h === root && k > 0;
    };
    const roots: HalfEdge[] = [];
    let closed = closes(outline);
    for (const h of loop) {
        if (!closed || seen.has(h)) continue;
        closed = closes(h);
        roots.push(h);
    }
    return { closed, roots };
}

/**
 * The half-edges of the closed `.next` walk from `root`.
 * @internal
 */
export function loopOf(root: HalfEdge): HalfEdge[] {
    const out = [root];
    for (let h = root.next!; h !== root; h = h.next!) out.push(h);
    return out;
}

/**
 * Does the `.next` walk from `root` close within `bound` steps, every half of it on `face`?
 * @internal
 */
export function loopHoldsOnly(face: Face, root: HalfEdge, bound: number): boolean {
    let h: HalfEdge | null = root;
    let closed = false;
    for (let k = 0; !closed && h && h.face === face && k < bound; k++) {
        h = h.next;
        closed = h === root;
    }
    return closed;
}
