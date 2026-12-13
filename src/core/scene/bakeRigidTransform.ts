/**
 * Bake a rigid transform into a half-edge mesh's geometry.
 *
 * Used by Make Context (ADR-099 D7: the new mesh is the selection
 * expressed in its fitted frame) and by De-contextualize (the dissolved
 * Context's mesh is brought back into its parent's frame).
 */
import { Matrix3, Matrix4, Quaternion, Vector3 } from '../math/linear';
import { decomposeMatrix4 } from '../math/PinnedThreeMath';

import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { isArc, normalizeArcBasis, type EdgeCurve } from '../half-edge/EdgeCurve';
import { forgetSurfaceIntersection } from '../half-edge/SurfaceIntersectionCore';
import { gridControlPoints } from '../half-edge/TrimmedPatchCore';
import type { RailCurveValue } from '../math/RailPairEval';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import { editLane } from '../half-edge/EditLane';
import { transformRecognized } from '../half-edge/RecognizedSurface';
import { copyCurveRecord } from '../half-edge/EdgeCurveCopy';
import { setEdgeCurve } from '../half-edge/RadialRingCore';

/**
 * Apply a rigid transform (rotation + translation, no scale) to every
 * piece of geometry `mesh` carries, in place: vertex positions, edge
 * curves (arc center / normal / reference axis; Bézier, rational and
 * NURBS control points) and face surfaces that carry their own control
 * nets (bicubic patches, NURBS surfaces, tangent-developable directrices).
 * `(u, v)` trims and `host-patch` offsets are intrinsic to their host and
 * need nothing. A `surface-intersection` edge and a `trimmed-rail` face
 * carry rail pairs by value, which are moved.
 *
 * Ends with a `toJSON` / `fromJSON` round trip, which rebuilds every
 * derived cache (spatial index, surface-trim host bindings, lazily
 * decomposed NURBS patches) from the moved geometry.
 * @internal
 */
export function bakeRigidTransform(mesh: HalfEdgeMesh, matrix: Matrix4): void {
    const translation = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    decomposeMatrix4(matrix, translation, rotation, scale);

    for (const v of mesh.vertices.values()) v.position.applyMatrix4(matrix);

    // Twins share one curve object; move each once.
    const seen = new Set<unknown>();
    const movePoints = (pts: readonly Vector3[] | undefined): void => {
        if (!pts || seen.has(pts)) return;
        seen.add(pts);
        for (const p of pts) p.applyMatrix4(matrix);
    };

    const moveRailValue = (rail: unknown): void => {
        if (!rail || seen.has(rail)) return;
        seen.add(rail);
        const r = rail as RailCurveValue;
        if (r.type === 'arc') {
            r.center.applyMatrix4(matrix);
            r.normal.applyQuaternion(rotation).normalize();
            r.refAxis.applyQuaternion(rotation).normalize();
            const basis = normalizeArcBasis(r);
            r.normal.copy(basis.normal);
            r.refAxis.copy(basis.refAxis);
        } else if (r.type === 'ellipse') {
            // ADR-107 — a by-value ellipse rail takes the map as an edge does.
            const linear = new Matrix3().setFromMatrix4(matrix);
            r.center.applyMatrix4(matrix);
            r.axisU.applyMatrix3(linear);
            r.axisV.applyMatrix3(linear);
        } else if (r.type === 'segment') {
            r.a.applyMatrix4(matrix);
            r.b.applyMatrix4(matrix);
        } else if (r.type === 'trim-rim') {
            // ADR-108 K4 — a curve on another surface (an Offset bump's
            // side): its host takes the map, on copies (`RailValueTransform`).
            editLane().moveTrimRimInPlace(r, matrix, moveRailValue);
        } else if (r.type === 'patch-intersection') {
            // A shift's wall swept from a `patch-intersection` edge: its
            // surfaces and its chart's points.
            for (const s of r.surfaces) {
                if ('grid' in s) movePoints(gridControlPoints(s.grid, true));
                else { moveRailValue(s.rails.railA); moveRailValue(s.rails.railB); }
            }
            movePoints(r.points);
        } else {
            movePoints(r.controls);
        }
    };

    // A curve record is never written in place (`EdgeCurveCopy.ts`): each
    // edge's is copied, the copy moved and assigned to all its halves.
    const copied = new Map<EdgeCurve, EdgeCurve>();
    for (const he of mesh.halfEdges.values()) {
        const was = he.curve;
        if (!was || was.type === 'line') continue;
        const done = copied.get(was);
        if (done !== undefined) {
            if (he.curve !== done) setEdgeCurve(he, done);
            continue;
        }
        const curve = copyCurveRecord(was);
        copied.set(was, curve);
        // The other halves hold the copy once it is assigned below.
        copied.set(curve, curve);
        seen.add(curve);
        if (isArc(curve)) {
            curve.center.applyMatrix4(matrix);
            curve.normal.applyQuaternion(rotation).normalize();
            curve.refAxis.applyQuaternion(rotation).normalize();
            const basis = normalizeArcBasis(curve);
            curve.normal.copy(basis.normal);
            curve.refAxis.copy(basis.refAxis);
        } else if (curve.type === 'ellipse') {
            // ADR-107 D3 — `C′ = M·C`, `U′ = L·U`, `V′ = L·V`: every affine
            // map, no decomposition.
            const linear = new Matrix3().setFromMatrix4(matrix);
            curve.center.applyMatrix4(matrix);
            curve.axisU.applyMatrix3(linear);
            curve.axisV.applyMatrix3(linear);
        } else if (curve.type === 'trim-rim') {
            // A row edge: its host by value, as a row rail
            // (marked seen above, so not through `moveRailValue`).
            editLane().moveTrimRimInPlace(curve, matrix, moveRailValue);
        } else if (curve.type === 'patch-intersection') {
            // ADR-108 K4 — both surfaces and the chart's points, by value.
            for (const surface of curve.surfaces) {
                if ('rails' in surface) {
                    moveRailValue(surface.rails.railA);
                    moveRailValue(surface.rails.railB);
                    continue;
                }
                movePoints(gridControlPoints(surface.grid, true));
            }
            movePoints(curve.points);
        } else if (curve.type === 'surface-intersection') {
            // ADR-106 — both surfaces are carried by value: move them. The
            // chart's parameters are intrinsic and unchanged.
            for (const surface of curve.surfaces) {
                moveRailValue(surface.railA);
                moveRailValue(surface.railB);
            }
            // The evaluator's per-curve cache holds the old surfaces' points.
            forgetSurfaceIntersection(was as typeof curve);
        } else {
            movePoints(controlsOf(curve));
        }
        setEdgeCurve(he, curve);
    }

    for (const face of mesh.faces.values()) {
        // ADR-134 D5: a cached cylinder or cone moves with its face.
        if (face.recognized) face.recognized = transformRecognized(face.recognized, matrix) ?? undefined;
        if (!face.surface) continue;
        // A face's rails or grid may be the very objects an edge's old
        // curve record holds, and a record is never written in place
        // (`EdgeCurveCopy.ts`): move a copy of the surface.
        const s = copyCurveRecord(face.surface) as unknown as Record<string, unknown>;
        switch (s.kind) {
            case 'rational-bezier-bicubic-patch':
            case 'nurbs-surface-bicubic':
            case 'tangent-developable':
                movePoints(gridControlPoints(s, true));
                break;
            case 'trimmed-patch':
                // ADR-108 K4 — the grid surface is carried by value: move it.
                movePoints(gridControlPoints(s.patch as object, true));
                break;
            case 'trimmed-rail': {
                // ADR-026 §G — the rail pair is carried by value: move it.
                const rails = s.rails as { railA: unknown; railB: unknown };
                moveRailValue(rails.railA);
                moveRailValue(rails.railB);
                break;
            }
            default:
                continue;
        }
        face.surface = s as unknown as typeof face.surface;
    }

    mesh.fromJSON(mesh.toJSON());
}

function controlsOf(x: unknown): readonly Vector3[] | undefined {
    if (x && typeof x === 'object' && 'controls' in x) {
        const c = (x as { controls: unknown }).controls;
        if (Array.isArray(c)) return c as Vector3[];
    }
    return undefined;
}

/**
 * Is `matrix` rigid: a rotation (determinant +1, unit scale) plus a
 * translation? These are the instance transforms De-contextualize and
 * Merge Contexts can bake exactly with {@link bakeRigidTransform}. Scale
 * is out (it would need arc radii and every offset rescaled), and so is
 * a mirror (it would turn every face inside out).
 * @internal
 */
export function isRigidTransform(matrix: Matrix4): boolean {
    const e = matrix.elements;
    // Every entry finite (a NaN translation would move every vertex to
    // NaN), and the bottom row affine: a projective row is not a motion.
    for (let i = 0; i < 16; i++) if (!Number.isFinite(e[i])) return false;
    if (Math.abs(e[3]) > PARAM_RESOLUTION || Math.abs(e[7]) > PARAM_RESOLUTION || Math.abs(e[11]) > PARAM_RESOLUTION
        || Math.abs(e[15] - 1) > PARAM_RESOLUTION) return false;
    const c0 = new Vector3(e[0], e[1], e[2]);
    const c1 = new Vector3(e[4], e[5], e[6]);
    const c2 = new Vector3(e[8], e[9], e[10]);
    const TOL = PARAM_RESOLUTION;
    if (Math.abs(c0.length() - 1) > TOL || Math.abs(c1.length() - 1) > TOL || Math.abs(c2.length() - 1) > TOL) {
        return false;
    }
    if (Math.abs(c0.dot(c1)) > TOL || Math.abs(c1.dot(c2)) > TOL || Math.abs(c0.dot(c2)) > TOL) return false;
    return c0.clone().cross(c1).dot(c2) > 0;
}
