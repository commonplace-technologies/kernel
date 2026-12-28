/**
 * ADR-026 §G slice 4 — where a `trimmed-rail` wall's own surface runs on
 * into another face across a drawn trim (a pane drawn on the wall from its
 * outline), the region the push must leave alone beyond that trim.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isSurfaceTrim } from './EdgeCurve';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import type { SweepRegion } from './TrimmedRailSweepPlan';

/**
 * The half-space beyond `h`, a trim of `face` along a section of its
 * surface by a plane (a `uv-line` at one `v`: on a surface of revolution,
 * a circle in a plane across the axis), when the whole face lies on one
 * side of that plane; `null` otherwise (an oblique trim, or a face on both
 * sides of it).
 * @internal
 */
export function beyondTrim(mesh: HalfEdgeMesh, face: Face, h: HalfEdge, band: number): SweepRegion | null {
    const c = h.curve;
    if (!isSurfaceTrim(c) || c.uvCurve.type !== 'uv-line' || (c.offset ?? 0) !== 0) return null;
    const pts = tessellateHalfEdge(h, deviationOf(h), mesh);
    if (pts.length < 3) return null;
    const p0 = pts[0], p1 = pts[Math.floor(pts.length / 2)], p2 = pts[pts.length - 1];
    const normal = new Vector3().crossVectors(new Vector3().subVectors(p1, p0), new Vector3().subVectors(p2, p0));
    if (normal.lengthSq() === 0) return null;
    normal.normalize();
    const off = (q: Vector3): number => normal.dot(new Vector3().subVectors(q, p0));
    if (pts.some((q) => Math.abs(off(q)) > band)) return null;
    let lo = 0, hi = 0;
    for (const e of mesh.getFaceHalfEdges(face, 'all')) {
        for (const q of tessellateHalfEdge(e, deviationOf(e), mesh)) { const d = off(q); lo = Math.min(lo, d); hi = Math.max(hi, d); }
    }
    if (lo < -band && hi > band) return null;
    // The face is on the side `hi` names; the region is the other.
    return { planes: [{ normal: hi > band ? normal.negate() : normal, point: p0.clone() }] };
}
