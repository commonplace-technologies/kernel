/**
 * ADR-308 — glued seams: an edge whose two sides match within a stated
 * gap instead of exactly.
 *
 * A paper model fitted to a scan is made of pieces of planes, cylinders
 * and cones that agree with the scan, and so with each other, only within
 * a gap. Where two such pieces meet, each side of the seam keeps its own
 * curve on its own face, and the two curves are glued together when the
 * model is built. `HalfEdge.glued` holds that gap, the same number on both
 * halves. Nothing tightens it and no operation reads it to decide whether
 * two things coincide: it is not an ADR-126 tolerance. `unfold` always
 * cuts a glued edge, and validator rule 42 (`GluedSeamRule.ts`) checks that
 * the two sides stay within the gap.
 *
 * Only what save and load need is here: reading and writing the record.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { Matrix4 } from '../math/linear';
import { largestStretch } from '../math/LargestStretch';
import { LINEAR_MAP_REL } from '../math/tolerances/scene';
import { RingLap } from './VertexRingWalk';

/**
 * The gap of a saved `glued` record (`{ gap }`), or `undefined` for
 * anything that is not one with a finite gap above zero.
 * @internal
 */
export function parseGlued(value: unknown): number | undefined {
    if (typeof value !== 'object' || value === null) return undefined;
    const gap = (value as { gap?: unknown }).gap;
    return typeof gap === 'number' && Number.isFinite(gap) && gap > 0 ? gap : undefined;
}

/**
 * The saved record of a glued edge's gap.
 * @internal
 */
export function gluedToJSON(gap: number): { gap: number } {
    return { gap };
}

/**
 * The gap of the edge `h` is on: its own, or its twin's when only the twin
 * carries one (a state rule 42 reports); `undefined` when neither does.
 * @internal
 */
export function edgeGlueGap(h: HalfEdge): number | undefined {
    return h.glued ?? h.twin?.glued;
}

/**
 * The largest gap of any glued edge at `v`: how far `v` may stand off the
 * faces at it, beyond their own bands, when the validator checks that a
 * face's corners lie on its surface. 0 at a vertex with no glued edge.
 * Walks the vertex's outgoing half-edges by the stored ring (ADR-109),
 * stopping where it circles without coming back (`RingLap`), so a ring
 * that does not close (the validator's business) cannot hang a read.
 * @internal
 */
export function vertexGlueGap(v: Vertex): number {
    const start = v.halfEdge;
    if (!start) return 0;
    const lap = new RingLap(start);
    let gap = 0, h: HalfEdge | null = start;
    while (h) {
        const g = edgeGlueGap(h);
        if (g !== undefined && g > gap) gap = g;
        h = h.rotationNext;
        if (h === start || (h && lap.circled(h))) break;
    }
    return gap;
}

/**
 * The gaps a transform `m` gives the glued edges it moves: each multiplied
 * by {@link largestStretch} (exact for a rigid motion and a uniform scale),
 * so a model scaled to another size keeps its seams in proportion. A rigid
 * motion (within {@link LINEAR_MAP_REL}) leaves them bit for bit. An edge
 * takes it when both its ends are in `moved`; `moved` omitted means every
 * edge.
 * @internal
 */
export function scaleGlueGaps(mesh: HalfEdgeMesh, m: Matrix4, moved?: ReadonlySet<string>): void {
    let any = false;
    for (const h of mesh.halfEdges.values()) if (h.glued !== undefined) { any = true; break; }
    if (!any) return;
    const k = largestStretch(m);
    if (Math.abs(k - 1) <= LINEAR_MAP_REL) return;
    const takes = (id: string) => !moved || moved.has(id);
    for (const h of mesh.halfEdges.values()) {
        if (h.glued !== undefined && h.twin && takes(h.vertex.id) && takes(h.twin.vertex.id)) h.glued *= k;
    }
}
