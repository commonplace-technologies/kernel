/**
 * ADR-106 — the curved neighbors a `trimmed-rail` face's Offset follows:
 * a neighbor across a shared curve it extends (`trackNeighbor`), or the
 * cutter an island slides along (`tubeCutter`).
 * @internal
 */
import type { Face, HalfEdge } from './HalfEdgeMesh';
import type { SurfaceIntersectionCurve } from './EdgeCurve';
import type { RailPairValue } from '../math/RailPairEval';
import { railPairPoint } from '../math/RailPairEval';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Vector3 } from '../math/linear';
import { projectToRailPair, railPairNormal, railPairScale, restrictRailPairV } from '../math/RailPairSurface';
import { CUTTER_MARGIN } from './TrimmedRailOffsetRails';

/**
 * ADR-106 Phase 5 — the face across `h` when `h` is the curve `face`
 * shares with another curved face that holds its surface by value. Offset
 * EXTENDS that neighbor (decision, 2026-10-04): its surface stays,
 * and the shared edge becomes the curve it shares with the offset surface.
 * @internal
 */
export function trackNeighbor(h: HalfEdge, face: Face): Face | null {
    if (h.curve.type !== 'surface-intersection' || face.surface.kind !== 'trimmed-rail') return null;
    const nb = h.twin?.face;
    if (!nb || nb === face) return null;
    const mine = capIndexOf(h.curve, face.surface.rails);
    if (nb.surface.kind !== 'trimmed-rail') {
        // ADR-106 Q4 — a flat face across a plane cut: the curve's other
        // surface is that face's plane, standing as flat rails. The plane
        // stays, as a curved neighbor's surface does.
        const other = h.curve.surfaces[1 - mine];
        return other.railA.type === 'segment' && other.railB.type === 'segment' ? nb : null;
    }
    // The neighbor must lie on the curve's OTHER surface. An island cut
    // from a sheet (Imprint Intersections) has the rest of the sheet across its
    // edge: the same surface, which the moved face would leave behind.
    return mine !== capIndexOf(h.curve, nb.surface.rails) ? nb : null;
}

/**
 * ADR-106 (decision 2026-10-05) — the CUTTER's surface when `h` is a
 * curve `face` shares with a surface no face across it lies on: the island
 * Imprint Intersections cuts from a sheet has the rest of the sheet across its
 * edge, on its own surface. Offset slides such a face along the cutter:
 * its wall is a region of the cutter's surface, and each corner rises on
 * the cutter's ruling through it.
 * @internal
 */
export function tubeCutter(h: HalfEdge, face: Face): RailPairValue | null {
    if (h.curve.type !== 'surface-intersection' || face.surface.kind !== 'trimmed-rail') return null;
    const nb = h.twin?.face;
    if (!nb || nb === face || nb.surface.kind !== 'trimmed-rail') return null;
    const cap = capIndexOf(h.curve, face.surface.rails);
    if (cap !== capIndexOf(h.curve, nb.surface.rails)) return null;
    // The cutter extended along its rulings: a face may slide past where
    // the cutter's own rails end (its wall extends the cutter's surface).
    return restrictRailPairV(h.curve.surfaces[1 - cap], -CUTTER_MARGIN, 1 + CUTTER_MARGIN);
}

/**
 * Which of a shared curve's two surfaces is `base`'s: the one whose
 * normal lines up with `base`'s at a node (the two surfaces cross there,
 * so their normals differ; a near-tangent pair is never charted).
 * @internal
 */
export function capIndexOf(curve: SurfaceIntersectionCurve, base: RailPairValue): 0 | 1 {
    const [u, v, s, t] = curve.nodes[Math.floor(curve.nodes.length / 2)];
    const p = railPairPoint(curve.surfaces[0], u, v);
    const q = projectToRailPair(base, p);
    const n = railPairNormal(base, q.u, q.v);
    const n0 = railPairNormal(curve.surfaces[0], u, v);
    const n1 = railPairNormal(curve.surfaces[1], s, t);
    return Math.abs(n.dot(n0)) >= Math.abs(n.dot(n1)) ? 0 : 1;
}

/**
 * The nodes of `curve` (at `pts`) the chart of `base`'s face keeps, in
 * curve order. A closed band's seam can be moved after a curve was traced
 * on it (`relocateClosedBandSeam`, clear of a hole drilled across it): the
 * curve, held by value, still joins its two nodes on the old seam ruling,
 * where `base` has no seam. They are one point there, kept once.
 * @internal
 */
export function nodesOnBand(curve: SurfaceIntersectionCurve, cap: 0 | 1, base: RailPairValue, pts: readonly Vector3[]): number[] {
    const tol = TOLERANCES.railSurfaceIncidenceRel * railPairScale(base);
    return pts.map((_, i) => i).filter((i) => {
        if (i === 0 || curve.hold[i - 1] !== 'seam') return true;
        const [a, b] = [curve.nodes[i - 1], curve.nodes[i]];
        if (Math.abs(b[2 * cap] - a[2 * cap]) < Math.abs(b[2 - 2 * cap] - a[2 - 2 * cap])) return true; // (the other surface's seam)
        return railPairPoint(base, 0, projectToRailPair(base, pts[i]).v).distanceTo(pts[i]) <= tol;
    });
}
