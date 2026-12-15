/**
 * Validator rule 26 (ADR-107 ellipse edges) and the curve-end band rules 26
 * and 31 share. Moved out of `MeshValidator.ts` (file-size cap).
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { ellipseMajorRadius, isEllipseCollapsed, pointOnEllipse } from '../math/EllipseMath';
import { relativeCoincidenceTolerance, scaleFor } from '../math/ScaleRelativeTolerance';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * The band within which a curve's own end and its vertex are one point:
 * the scale-relative coincidence tolerance over the points in play, with
 * a floor of a few ulps of the coordinates (a vertex on its circle's
 * center would otherwise measure a scale of zero). Rules 26 and 31 read
 * it, and `CurveReconciler.consistentArcs` uses the same deriver, so an
 * arc the validator passes is one the reconciler counts as consistent.
 * @internal
 */
export function curveEndTolerance(points: readonly Vector3[]): number {
    let coord = 0;
    for (const p of points) coord = Math.max(coord, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
    return Math.max(relativeCoincidenceTolerance(scaleFor(points)), FLOAT64_EPSILON * 64 * coord);
}

/**
 * Rule 26 — ADR-107 ellipse edges. Twins share one curve object, so each
 * edge is checked once.
 * @internal
 */
export function checkEllipseEdges(mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    // Each edge once (its twin shares its curve object). Not each curve
    // object once: two edges can share one curve between different
    // vertices (fuzz hunt bucket b23d14feb3), and a save gives each its own.
    const seen = new Set<unknown>();
    const TWO_PI = 2 * Math.PI;
    for (const [id, h] of mesh.halfEdges) {
        const c = h.curve;
        if (c.type !== 'ellipse' || seen.has(h)) continue;
        if (h.twin) seen.add(h.twin);
        const nums = [
            c.center.x, c.center.y, c.center.z, c.axisU.x, c.axisU.y, c.axisU.z,
            c.axisV.x, c.axisV.y, c.axisV.z, c.startAngle, c.sweepAngle,
        ];
        if (!nums.every(Number.isFinite)) {
            errors.push(`HalfEdge ${id}: ellipse has a non-finite field`);
            continue;
        }
        if (isEllipseCollapsed(c)) {
            errors.push(`HalfEdge ${id}: ellipse has collapsed onto a segment (|U × V| ≤ ${TOLERANCES.ellipseCollapseRel}·|U|·|V|)`);
            continue;
        }
        const sweep = Math.abs(c.sweepAngle);
        if (!(sweep > 0) || sweep > TWO_PI * (1 + TOLERANCES.ellipseRoundRel)) {
            errors.push(`HalfEdge ${id}: ellipse sweep ${c.sweepAngle} is not in (0, 2π]`);
            continue;
        }
        if (!h.twin) continue;
        const a = h.twin.vertex.position;
        const b = h.vertex.position;
        const selfLoop = h.twin.vertex === h.vertex;
        const full = Math.abs(sweep - TWO_PI) <= TWO_PI * TOLERANCES.ellipseRoundRel;
        if (selfLoop !== full) {
            errors.push(
                `HalfEdge ${id}: ellipse ${selfLoop ? 'self-loop' : 'open edge'} has sweep ${c.sweepAngle} `
                + `(a self-loop exactly when the sweep is a full turn)`,
            );
        }
        const p0 = pointOnEllipse(c, 0);
        const p1 = pointOnEllipse(c, 1);
        const r = ellipseMajorRadius(c);
        const tol = curveEndTolerance([a, b, c.center.clone().addScalar(r), c.center.clone().subScalar(r)]);
        const gap = Math.min(p0.distanceTo(a) + p1.distanceTo(b), p0.distanceTo(b) + p1.distanceTo(a));
        // ADR-126 D4/D8, as rule 31 reads an arc: at a tolerant end the
        // band widens by the tolerance there (the vertex's own, or its
        // edge's). The imprint gives a vertex where two conics end, solved
        // a hair off one of them, the gap as its own tolerance
        // (`ConicSeamEnds`); without this an ellipse there failed where an
        // arc passed (fuzz hunt 21fbaa7d0a).
        const edgeTol = h.tol ?? 0;
        const band = 2 * tol + Math.max(edgeTol, h.twin.vertex.tol ?? 0) + Math.max(edgeTol, h.vertex.tol ?? 0);
        if (gap > band) {
            errors.push(`HalfEdge ${id}: ellipse ends are not at its vertices (gap ${gap}, tol ${band})`);
        }
    }
    return errors;
}
