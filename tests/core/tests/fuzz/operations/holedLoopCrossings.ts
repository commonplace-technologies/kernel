/**
 * The fuzz ops' rule 8e skip: how many pairs of straight edges cross, or
 * run along each other, among the loops of the flat faces that have holes.
 *
 * `moveVertex` is a raw position write. The app's Move refuses a corner
 * dragged across an edge of its own face through its validation, and the
 * op skips that move as it skips a coincident vertex. For a face without
 * holes it reads rule 8g (`selfCrossingOuterLoops`); rule 8g leaves a face
 * with holes to rule 8e, so the op read nothing there. A line drawn across
 * a face's notch (ADR-108 K9 row 2, `HoleBridge.ts`) turns the notch into
 * an inner loop, so a corner of a plain notched face dragged across the
 * face's far side went unread (hunt bucket da0b2ed498). This counts what rule 8e
 * reports, for straight edges, so the op can skip a move that adds any.
 */
import { getCollinearOverlap, getSegmentIntersection } from '../../../../../packages/kernel/src/core/math/MathUtils';
import type { HalfEdge, HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

const straight = (e: HalfEdge): boolean => !e.curve || e.curve.type === 'line';

/**
 * Crossing or overlapping straight-edge pairs among the loops of every
 * `planar` face with holes.
 * @internal
 */
export function holedLoopCrossings(mesh: HalfEdgeMesh): number {
    let count = 0;
    for (const face of mesh.faces.values()) {
        if (face.innerLoops.length === 0 || face.surface.kind !== 'planar') continue;
        const edges: HalfEdge[] = [];
        edges.push(...mesh.getFaceHalfEdges(face, 'outer'));
        for (let i = 0; i < face.innerLoops.length; i++) edges.push(...mesh.getFaceHalfEdges(face, i));
        const lines = edges.filter((e) => e.twin && straight(e));
        for (let i = 0; i < lines.length; i++) {
            const a0 = lines[i].twin!.vertex, a1 = lines[i].vertex;
            for (let j = i + 1; j < lines.length; j++) {
                const b0 = lines[j].twin!.vertex, b1 = lines[j].vertex;
                if (a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1) continue;
                if (getSegmentIntersection(a0.position, a1.position, b0.position, b1.position)
                    || getCollinearOverlap(a0.position, a1.position, b0.position, b1.position)) count++;
            }
        }
    }
    return count;
}
