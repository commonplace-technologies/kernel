/**
 * The notice a draw verb gives when the outline it drew closes but stays
 * lines, because a corner of it is a corner of a solid (kernel issue 1551).
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { isSolidCorner } from '../arrangement/FootOnEdge';
import { say, sentences } from '../messages/say';
import type { VerbEntityIds } from './VerbCore';
import type { VerbNotice } from './VerbNotice';

/**
 * `point-touch` when the half-edges a draw step made form closed loops of
 * lines with no face on either side, and a corner of one is a corner of a
 * solid; `null` otherwise. A loop that is still open, or that made a
 * face, says nothing.
 * @internal
 */
export function pointTouchNotice(mesh: HalfEdgeMesh, created: VerbEntityIds): VerbNotice | null {
    const lines: HalfEdge[] = [];
    for (const id of created.halfEdges) {
        const h = mesh.halfEdges.get(id);
        if (!h?.twin) continue;
        if (h.face || h.twin.face) return null;
        lines.push(h);
    }
    if (lines.length === 0) return null;
    // Each corner of a closed loop of lines is the end of two of them.
    const ends = new Map<Vertex, Set<HalfEdge>>();
    for (const h of lines) {
        const edge = h.id < h.twin!.id ? h : h.twin!;
        for (const v of [h.vertex, h.twin!.vertex]) {
            const at = ends.get(v) ?? new Set<HalfEdge>();
            at.add(edge);
            ends.set(v, at);
        }
    }
    if ([...ends.values()].some((at) => at.size < 2)) return null;
    if (![...ends.keys()].some((v) => isSolidCorner(mesh, v))) return null;
    return { level: 'warning', code: 'point-touch', message: sentences(say('point-touch')) };
}
