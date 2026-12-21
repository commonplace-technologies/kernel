/**
 * What the callers of a curved-re-fit Boolean (ADR-026 §G) share: whether
 * an operand has anything curved in it, and how to say why a result came
 * back faceted. Used by Solidify (which refuses) and by the Bake tools and
 * Intersect (which keep the result and say so).
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';

/**
 * Does `mesh` carry anything the BSP re-tag would not bring back: a
 * curved edge, or a face that is not flat (a planar face, or a ruled
 * face whose rails are coplanar, round-trips exactly)?
 * @internal
 */
export function carriesCurvature(mesh: HalfEdgeMesh): boolean {
    for (const he of mesh.halfEdges.values()) {
        if (he.curve.type !== 'line') return true;
    }
    for (const face of mesh.faces.values()) {
        const kind = face.surface.kind;
        if (kind === 'planar') continue;
        if ((kind === 'ruled' || kind === 'developable-bezier') && isEffectivelyPlanar(mesh, face)) continue;
        return true;
    }
    return false;
}

/**
 * Why the re-fit left facets, in a sentence fragment a user can act on.
 * The first reason that has a plain reading wins; the raw reason is kept
 * in brackets for anything else.
 * @internal
 */
export function facetedReason(report: TrimmedRailRefitReport): string {
    const reasons = report.bailed.map((b) => b.reason);
    const has = (...names: string[]) => reasons.some((r) => names.includes(r));
    // ADR-106 Phase 3 keeps the curve two curved surfaces share, and
    // ADR-108 K4 keeps a straight ruling two walls share, a point where
    // three curved walls meet, the grid kinds (bicubic and NURBS patches,
    // tangent developables), walls between rational or general-degree
    // Bézier rails, and an Offset bump's side and cap, with the curves they
    // share. What is left: surfaces that touch along the cut, a surface
    // whose value cannot be read (its evaluator not loaded, or a value that
    // does not reproduce it), and the plan's §8 list below
    // (plan 2026-10-03, intersection completeness).
    if (has('curved-neighbor-near-tangent')) {
        return 'two curved surfaces touch almost tangent where they cut each other, and the curve they share cannot be kept there; a small change in one radius or position keeps it';
    }
    if (has('curved-neighbor-at-cut', 'cut-vertex-not-on-shared-curve')) {
        return 'another curved surface cuts it there, and the point where the two meet could not be placed exactly on both';
    }
    if (has('source-rails-not-carried', 'facet-on-several-surfaces')) {
        return 'the exact form of that curved surface could not be read back to carry it through the cut';
    }
    if (has('no-clear-seam', 'region-covers-every-ruling', 'unsupported-band-topology', 'closed-rails-cannot-be-re-origined')) {
        return 'the cuts leave no straight line clear down the wall to seam it on';
    }
    if (has('over-constrained-cut-vertex')) {
        return 'three or more flat faces meet at a corner that lies just off the curved surface; moving the cutter so its corner is clear of the wall, or well into it, keeps it curved';
    }
    if (has('refit-result-failed-validation', 'refit-threw')) {
        return 'the curved result could not be verified';
    }
    const first = reasons[0];
    return first
        ? `the cut curved surface could not be rebuilt (${first})`
        : 'the cut curved surface could not be rebuilt';
}
