/**
 * The band a curve's end may stand in at a vertex: twice the vertex's tube
 * plus its own tolerance (ADR-041(b), amended 2026-11-13; ADR-126 D8), the
 * width validator rule 28 already allows an end there. The tube is the
 * widest trim tolerance of the edges at the vertex (`vertexTubes`, read
 * here off its ring alone). A seam vertex the imprint put on an imported
 * tolerant edge stands off the edge's faces by as much as the edge does
 * (ABC 00069286: 1.5e-9 off a NURBS face, in a tube of 4e-9), so a curve
 * solved on that face reaches it only within the band.
 */
import type { Vertex } from './HalfEdgeMesh';
import { collectWholeVertexRing } from './VertexRing';

/**
 * `2 · tube + tol` at `v`; 0 at a vertex with neither.
 * @internal
 */
export function vertexEndBand(v: Vertex): number {
    let tube = 0;
    try {
        for (const h of collectWholeVertexRing(v, 'vertexEndBand')) {
            for (const e of [h, h.twin]) {
                const t = e?.paramTrim?.tolerance;
                if (t !== undefined && t > tube) tube = t;
            }
        }
    } catch {
        tube = 0;
    }
    return 2 * tube + (v.tol ?? 0);
}
