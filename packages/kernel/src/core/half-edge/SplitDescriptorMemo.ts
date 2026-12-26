/**
 * The surface a face had before `splitEdge` downgraded it.
 *
 * Splitting an edge of an ADR-003 quad (or any rail-bearing face) gives the
 * face a fifth edge, and `splitEdge` replaces its descriptor (with `planar`,
 * with a `ruled-chain`, or with the surface by value for a curved face) because the rails no
 * longer bound four sides. Healing the split vertex
 * (`killVertex` on the pass-through) gives the face back exactly the loop
 * it had, half-edge for half-edge: `splitEdge` keeps the two original
 * half-edges as the ones arriving at the new vertex, and `killVertex`
 * keeps the arriving half-edges. Only the descriptor was lost.
 *
 * This remembers it. {@link rememberSplitDowngrade} records the surface
 * and the loop it belonged to; {@link restoreSplitDowngrade} puts the
 * surface back when the face's outer loop is that loop again, and forgets
 * it otherwise. Kept in a `WeakMap` keyed by the face object, so it is
 * never saved and a face that is replaced (a load, an undo) simply has no
 * memo. Used by the sheet on a shared edge (`SheetOnSharedEdge.ts`), which
 * heals the point a gesture split on a solid's edge once the loop drawn
 * from it has become a separate sheet.
 * @internal
 */
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { hasRails, type FaceSurface } from './FaceSurface';

interface Memo {
    surface: FaceSurface;
    loop: ReadonlySet<string>;
}

const memos = new WeakMap<Face, Memo>();

/**
 * Record that `face` had `surface` while its outer loop was `loop` (the
 * half-edge ids). Called by `splitEdge` before it downgrades.
 * @internal
 */
export function rememberSplitDowngrade(face: Face, surface: FaceSurface, loop: Iterable<HalfEdge>): void {
    memos.set(face, { surface, loop: new Set([...loop].map((h) => h.id)) });
}

/**
 * Put back the surface `face` had before a split, when its outer loop
 * (`loop`) is again the one it had then and the descriptor's rails are on
 * it. Returns whether it did. The memo is dropped either way.
 * @internal
 */
export function restoreSplitDowngrade(face: Face, loop: readonly HalfEdge[]): boolean {
    const memo = memos.get(face);
    if (!memo) return false;
    // Another split point on the face may still be there: keep the memo
    // until the loop is the one it was.
    if (loop.length !== memo.loop.size || !loop.every((h) => memo.loop.has(h.id))) return false;
    memos.delete(face);
    const s = memo.surface;
    // `splitEdge` leaves a flat face `planar`, a curved one a
    // `trimmed-rail` on its own surface (`RailPairOfFace.railPairToKeep`),
    // and a twisted quad a `ruled-chain` (`RuledChain.surfaceAfterSplit`).
    if (face.surface.kind !== 'planar' && face.surface.kind !== 'trimmed-rail' && face.surface.kind !== 'ruled-chain') return false;
    if (hasRails(s) && !(loop.includes(s.railA) && loop.includes(s.railB))) return false;
    face.surface = s;
    return true;
}
