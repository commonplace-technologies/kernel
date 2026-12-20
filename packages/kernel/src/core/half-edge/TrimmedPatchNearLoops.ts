/**
 * Which points lie near a trimmed patch's loops, closer than its outline
 * in `(u, v)` is read at the render sag (`TrimmedPatch.prepareContains`).
 * @module
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { segDistance } from '../math/CurveExtent';
import { edgeCheckBand } from './TouchBand';

/**
 * How many render sags of a loop edge a point may lie from it and be read
 * on the fine outline: the edge's tessellation is within one sag of the
 * edge, and the outline's chords within one sag of it across them
 * (`uvBentPolyline`); one more for the margin.
 */
const NEAR_SAGS = 3;

/**
 * A test of whether a point lies within {@link NEAR_SAGS} render sags of
 * one of `face`'s loop edges (plus the edge's trim or own tolerance),
 * each edge tessellated once.
 * @internal
 */
export function nearLoopsOf(face: Face): (p: Vector3) => boolean {
    const edges: Array<{ pts: Vector3[]; band: number; lo: number[]; hi: number[] }> = [];
    for (const head of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = head;
        for (let i = 0; h && i < 100000; i++) {
            const pts = tessellateHalfEdge(h, deviationOf(h));
            const band = NEAR_SAGS * deviationOf(h) + edgeCheckBand(h);
            const lo = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p.getComponent(k))) - band);
            const hi = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p.getComponent(k))) + band);
            edges.push({ pts, band, lo, hi });
            h = h.next;
            if (h === head) break;
        }
    }
    return (p) => edges.some(({ pts, band, lo, hi }) => {
        for (let k = 0; k < 3; k++) if (p.getComponent(k) < lo[k] || p.getComponent(k) > hi[k]) return false;
        for (let i = 1; i < pts.length; i++) if (segDistance(p, pts[i - 1], pts[i]) <= band) return true;
        return false;
    });
}
