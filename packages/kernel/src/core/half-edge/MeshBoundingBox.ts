/**
 * The axis-aligned box of a mesh ({@link HalfEdgeMesh.getBoundingBox}): its
 * vertices, the bulge of its curved edges past their chords, and the control
 * nets of its patch faces. Moved out of `HalfEdgeMesh.ts` (plan 122 H7
 * pattern; plan 132 W3 changed its signature).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import type { KernelBoundingBox, Vec3Target } from '../IGeometryKernel';
import { editLane } from './EditLane';
import { isArc, isBezier } from './EdgeCurve';
import { arcBoundingBox } from '../math/ArcMath';
import { ellipseBoundingBox } from '../math/EllipseMath';
import { freeformEdgePolyline } from './CurvedEdgeGeometry';
import { edgeOf } from './RadialRingCore';
import { surfaceIntersectionNodePoints } from './SurfaceIntersectionCore';
import { isCurveOnSurface } from './CurveCarrier';

/**
 * The mesh's bounding box, or `null` when it has no vertices.
 * @internal
 */
export function meshBoundingBox(mesh: HalfEdgeMesh): KernelBoundingBox | null {
    if (mesh.vertices.size === 0) return null;
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);

    for (const v of mesh.vertices.values()) {
        min.min(v.position);
        max.max(v.position);
    }

    // Expand bounds to include curved-edge extents (bulge beyond the
    // chord). Iterate canonical half-edges only to avoid double work.
    // Pure dedup: every use shares one curve (ADR-110 D6), so which
    // half is canonical is immaterial.
    for (const he of mesh.halfEdges.values()) {
        if (edgeOf(he) !== he) continue;
        if (isArc(he.curve)) {
            const arcBox = arcBoundingBox(he.curve);
            min.min(arcBox.min);
            max.max(arcBox.max);
        } else if (he.curve.type === 'ellipse') {
            const eBox = ellipseBoundingBox(he.curve);
            min.min(eBox.min);
            max.max(eBox.max);
        } else if (isBezier(he.curve)) {
            const bezBox = editLane().bezierBoundingBox(he.curve);
            min.min(bezBox.min);
            max.max(bezBox.max);
        } else if (he.curve.type === 'rational-bezier-cubic') {
            // F5a Phase 2a — the rational Bezier is contained in the
            // convex hull of its control points (positive weights
            // redistribute parameter density inside the hull but
            // don't move the boundary). Min/max over the 4 control
            // points is a tight upper bound for the BB.
            for (const c of he.curve.controls) {
                min.min(c);
                max.max(c);
            }
        } else if (
            he.curve.type === 'bezier-general' ||
            he.curve.type === 'rational-bezier-general'
        ) {
            // F5b-kernel — same convex-hull bound as the cubic
            // rational case. Both non-rational and rational
            // general-degree Beziers live inside the convex hull
            // of their control polygon; min/max over the controls
            // is a tight (potentially loose by hull-vs-curve gap)
            // upper bound and matches what `bezierBoundingBox`
            // would produce for the cubic variant via control
            // extremum.
            for (const c of he.curve.controls) {
                min.min(c);
                max.max(c);
            }
        } else if (isCurveOnSurface(he.curve)) {
            // A trim (or a row) lies on its host's surface, off its chord (a
            // window's sill round a wall, a decal ring whose chord is
            // one point). Its polyline's points are on the curve, so
            // the box is tight to within one chord's sagitta. A trim
            // that cannot be resolved adds only its vertices.
            const polyline = freeformEdgePolyline(he, mesh);
            if (polyline) {
                for (const p of polyline) {
                    min.min(p);
                    max.max(p);
                }
            }
        } else if (he.curve.type === 'surface-intersection') {
            // ADR-106 — the chart's nodes are points of the curve.
            for (const c of surfaceIntersectionNodePoints(he.curve)) {
                min.min(c);
                max.max(c);
            }
        } else if (he.curve.type === 'patch-intersection') {
            // ADR-108 K4 — likewise.
            for (const c of he.curve.points) {
                min.min(c);
                max.max(c);
            }
        }
    }

    // F5a Phase 3d-kernel — rational bicubic Bezier patch faces have
    // 4 interior control points (rows 1, 2 × columns 1, 2) that don't
    // lie on any boundary half-edge and aren't mesh vertices. The
    // patch's geometry is contained in the convex hull of its 16
    // controls (positive weights redistribute parameter density but
    // don't move the boundary). Min/max over all 16 controls is a
    // tight upper bound for the patch's BB — the row-0/3 + column-
    // 0/3 controls overlap with boundary-edge handling above, which
    // is harmless (min/max is idempotent).
    for (const face of mesh.faces.values()) {
        if (face.surface.kind !== 'rational-bezier-bicubic-patch') continue;
        for (const c of face.surface.controls) {
            min.min(c);
            max.max(c);
        }
    }

    // ADR-035 Phase 1 — NURBS surface faces own an entire
    // (uCount × vCount) control net whose interior controls (rows
    // 1..uCount-2, columns 1..vCount-2) sit off the boundary edges
    // and aren't mesh vertices. Same convex-hull argument as the
    // bicubic patch case: the surface's geometry is contained in
    // the convex hull of all `uCount * vCount` controls. Min/max
    // over the full net is a tight upper bound for the patch's BB.
    for (const face of mesh.faces.values()) {
        if (face.surface.kind !== 'nurbs-surface-bicubic') continue;
        for (const c of face.surface.surface.controls) {
            min.min(c);
            max.max(c);
        }
    }

    const center = <T extends Vec3Target>(target: T): T => (target.set((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2), target);
    const size = <T extends Vec3Target>(target: T): T => (target.set(max.x - min.x, max.y - min.y, max.z - min.z), target);
    return { min, max, center, size, getCenter: center, getSize: size };
}
