/**
 * A mesh placed by a 4 × 4 transform, curves and surfaces carried exactly
 * (ADR-090 D3, ADR-107): what the scene graph's compositor does to
 * every contributor, as kernel code so it runs without the app (plan 132
 * W2). The scene graph re-exports {@link placeMeshForCompose}.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { Matrix3, Matrix4, Quaternion, Vector3 } from '../math/linear';
import { decomposeMatrix4 } from '../math/PinnedThreeMath';
import type { RailCurveValue } from '../math/RailPairEval';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { isSimilarityInstanceTransform } from './InstanceTransform';
import { ComposeInputRejection } from '../half-edge/ComposeErrors';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { isArc, normalizeArcBasis } from '../half-edge/EdgeCurve';
import { CurveRewrite, copyCurveRecord } from '../half-edge/EdgeCurveCopy';
import { editLane } from '../half-edge/EditLane';
import { scaleTolerances } from '../half-edge/EntityTolerance';
import { isGridKind } from '../half-edge/GridCarrier';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { forgetSurfaceIntersection } from '../half-edge/SurfaceIntersectionCore';
import { gridControlPoints } from '../half-edge/TrimmedPatchCore';
import type { WritableRecord } from '../math/Writable';

/**
 * Return a copy of `mesh` with `matrix` baked into every vertex
 * position AND every edge-curve descriptor. Generalizes
 * the old translation-only offset helper to the full
 * transforms the compositor admits, so
 * a rotated / uniformly-scaled void instance carves at its actual pose
 * (not at the definition's origin / unrotated frame).
 *
 * Points (vertex positions, arc centers, Bézier control points) get the
 * full affine map. Arc *directions* (`normal`, `refAxis`) get the
 * rotation only — translation doesn't apply to a direction and uniform
 * scale doesn't change a unit vector — and the arc `radius` gets the
 * uniform scale factor; `normalizeArcBasis` re-orthonormalizes the frame
 * against the inevitable FP drift.
 *
 * Gated on an identity matrix: an untranslated, unrotated instance
 * returns the original mesh with no allocation (the common case pays
 * zero cost, matching the old offset helper's fast path).
 */
/**
 * ADR-090 D3 — a copy of `mesh` placed by `matrix` exactly as the
 * compositor places a contributor (arcs and control nets included). Always
 * a fresh mesh, so the caller may keep or mutate it.
 * @internal
 */
export function placeMeshForCompose(mesh: HalfEdgeMesh, matrix: Matrix4): HalfEdgeMesh {
    const placed = cloneHalfEdgeWithMatrix(mesh, matrix);
    if (placed !== mesh) return placed;
    const copy = new HalfEdgeMesh();
    copy.fromJSON(mesh.toJSON());
    return copy;
}

/**
 * `mesh` placed by `matrix`: `mesh` itself for the identity, else a fresh
 * copy (see the note above {@link placeMeshForCompose}).
 * @internal
 */
export function cloneHalfEdgeWithMatrix(mesh: HalfEdgeMesh, matrix: Matrix4): HalfEdgeMesh {
    if (matrixIsIdentity(matrix)) return mesh;

    // ADR-107 Q9 — a placement that is not a similarity (an uneven scale, a
    // shear): the vertices take the map and every curve and surface goes
    // with them through the gizmo's own carry, so a circle becomes the
    // ellipse it is and a wall stays the image of the wall.
    if (!isSimilarityInstanceTransform(matrix)) {
        const placed = new HalfEdgeMesh();
        placed.fromJSON(mesh.toJSON());
        const ids = new Set<string>();
        for (const v of placed.vertices.values()) {
            v.position.applyMatrix4(matrix);
            ids.add(v.id);
        }
        const report = editLane().carryGeometryWithVertices(placed, ids, matrix);
        if (report.stretched > 0) {
            // The caller asks whether the mesh can be placed first; reaching here is a
            // surface the map cannot carry, and composing it would draw one
            // nobody made.
            throw new ComposeInputRejection(
                sentences(say('place.stretched-decal', { why: report.refusal ?? '' })).trimEnd(),
            );
        }
        // A reflection also turns the mesh inside out: re-wind every shell.
        if (editLane().reversesOrientation(matrix)) {
            if (!editLane().canMirror(placed)) {
                throw new ComposeInputRejection(
                    sentences(say('place.mirror-open')),
                );
            }
            editLane().rewindForMirror(placed);
        }
        return placed;
    }

    // Decompose into translation / rotation / scale. Safe because the
    // caller has already gated on the compositor's transform check, and a
    // non-similarity took the carry path above, so `decompose` recovers an
    // exact (T, R, uniform-S) here.
    const translation = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    decomposeMatrix4(matrix, translation, rotation, scale);
    const uniformScale = (scale.x + scale.y + scale.z) / 3;

    const snap = mesh.toJSON();
    const clone = new HalfEdgeMesh();
    clone.fromJSON(snap);

    // Vertices — full affine map.
    for (const v of clone.vertices.values()) {
        v.position.applyMatrix4(matrix);
    }
    // ADR-126 D7: a tolerance scales with the placement.
    scaleTolerances(clone, matrix);

    // ADR-108 K4 — a grid surface (a grid-kind face's own, a
    // `trimmed-patch` face's, a `patch-intersection` edge's) maps by its
    // control points; the weights and knots are unchanged. The edges on one
    // surface can hold one array of points (`GridSurfaceTwins.ts`), and their
    // copies here do too: each array moves once.
    const movedPoints = new Set<unknown>();
    const moveGridSurface = (g: object): void => {
        const points = gridControlPoints(g, true);
        if (movedPoints.has(points)) return;
        movedPoints.add(points);
        for (const cp of points) cp.applyMatrix4(matrix);
    };

    // A rail carried by value (a `trimmed-rail` face's, a
    // `surface-intersection` edge's) takes the same map as an edge curve.
    const moveRailValue = (value: RailCurveValue): void => {
        // The placed mesh's own record, made for it: moved in place.
        const rail = value as WritableRecord<RailCurveValue>;
        if (rail.type === 'arc') {
            rail.center.applyMatrix4(matrix);
            rail.normal.applyQuaternion(rotation).normalize();
            rail.refAxis.applyQuaternion(rotation).normalize();
            rail.radius *= uniformScale;
            const renorm = normalizeArcBasis(rail);
            rail.normal.copy(renorm.normal);
            rail.refAxis.copy(renorm.refAxis);
        } else if (rail.type === 'ellipse') {
            // ADR-107 — the full affine map on `C`, `U`, `V`.
            const linear = new Matrix3().setFromMatrix4(matrix);
            rail.center.applyMatrix4(matrix);
            rail.axisU.applyMatrix3(linear);
            rail.axisV.applyMatrix3(linear);
        } else if (rail.type === 'segment') {
            rail.a.applyMatrix4(matrix);
            rail.b.applyMatrix4(matrix);
        } else if (rail.type === 'trim-rim') {
            // ADR-108 K4 — a curve on another surface (an Offset bump's
            // side): its host takes the map, on copies; its radius and
            // offset scale with it (`RailValueTransform`).
            editLane().moveTrimRimInPlace(rail, matrix, moveRailValue);
        } else if (rail.type === 'patch-intersection') {
            // A shift's wall swept from a `patch-intersection` edge: its
            // surfaces and its chart's points.
            for (const sf of rail.surfaces) {
                if ('grid' in sf) moveGridSurface(sf.grid);
                else { moveRailValue(sf.rails.railA); moveRailValue(sf.rails.railB); }
            }
            for (const p of rail.points) p.applyMatrix4(matrix);
        } else {
            for (const cp of rail.controls) cp.applyMatrix4(matrix);
        }
    };

    // Edge curves — arcs need the rotation/scale split; Bézier control
    // points are plain positions and take the full matrix. Twins of an
    // arc pair share the SAME ArcCurve object reference (see EdgeCurve
    // docstring), so guard against transforming it twice.
    // The clone's curves move on copies, assigned to their edges after: a
    // curve record is never written in place (`EdgeCurveCopy.ts`).
    const rewrite = new CurveRewrite();
    const seenArc = new Set<unknown>();
    for (const he of clone.halfEdges.values()) {
        const curve = rewrite.take(he);
        if (isArc(curve)) {
            if (seenArc.has(curve)) continue;
            seenArc.add(curve);
            curve.center.applyMatrix4(matrix);
            curve.normal.applyQuaternion(rotation).normalize();
            curve.refAxis.applyQuaternion(rotation).normalize();
            curve.radius *= uniformScale;
            const renorm = normalizeArcBasis(curve);
            curve.normal.copy(renorm.normal);
            curve.refAxis.copy(renorm.refAxis);
        } else if (curve.type === 'ellipse') {
            // ADR-107 D3 — the full affine map on `C`, `U`, `V`.
            if (seenArc.has(curve)) continue;
            seenArc.add(curve);
            const linear = new Matrix3().setFromMatrix4(matrix);
            curve.center.applyMatrix4(matrix);
            curve.axisU.applyMatrix3(linear);
            curve.axisV.applyMatrix3(linear);
        } else if (curve.type === 'surface-intersection') {
            // ADR-106 — the two surfaces are carried by value (fresh
            // objects in the clone); the chart's parameters are intrinsic.
            if (seenArc.has(curve)) continue;
            seenArc.add(curve);
            for (const surface of curve.surfaces) {
                for (const rail of [surface.railA, surface.railB]) moveRailValue(rail);
            }
            // The evaluator keeps what it worked out per curve object; the
            // clone's load may already have asked it (the spatial index
            // reads every curved edge it is given), so drop it.
            forgetSurfaceIntersection(curve);
        } else if (curve.type === 'trim-rim') {
            // A row edge: its host by value, as a row rail.
            if (seenArc.has(curve)) continue;
            seenArc.add(curve);
            moveRailValue(curve);
        } else if (curve.type === 'patch-intersection') {
            // ADR-108 K4 — both surfaces and the chart's points, by value.
            if (seenArc.has(curve)) continue;
            seenArc.add(curve);
            for (const surface of curve.surfaces) {
                if ('rails' in surface) {
                    for (const rail of [surface.rails.railA, surface.rails.railB]) moveRailValue(rail);
                } else {
                    moveGridSurface(surface.grid);
                }
            }
            for (const p of curve.points) p.applyMatrix4(matrix);
        } else if ('controls' in curve && Array.isArray((curve as { controls: unknown }).controls)) {
            // bezier-cubic / rational-bezier-cubic / *-general: every
            // control point is a position → full affine map. Weights are
            // scale-invariant and unchanged. Twins share the curve object
            // (ADR-108 K4 found it moved twice, once per half-edge).
            if (seenArc.has(curve)) continue;
            seenArc.add(curve);
            for (const cp of (curve as unknown as { controls: Vector3[] }).controls) {
                cp.applyMatrix4(matrix);
            }
        }
        // 'line' curves carry no geometry — endpoints follow the verts.
    }
    rewrite.commit();

    // ADR-026 §G — a `trimmed-rail` face carries its rail pair by value
    // (fresh objects in the clone: they came through JSON), so it takes
    // the same map as the edge curves.
    // Each moves on a copy, assigned after: a surface record is never
    // written in place (`EdgeCurveCopy.ts`).
    for (const face of clone.faces.values()) {
        const was = face.surface;
        if (was.kind !== 'trimmed-rail' && was.kind !== 'trimmed-patch' && !isGridKind(was.kind)) continue;
        const s = copyCurveRecord(was);
        if (s.kind === 'trimmed-rail') {
            for (const rail of [s.rails.railA, s.rails.railB]) moveRailValue(rail);
        } else if (s.kind === 'trimmed-patch') {
            // ADR-108 K4 — a grid surface carried by value.
            moveGridSurface(s.patch);
        } else {
            // The grid kinds carry their surface on the face too: it takes
            // the same map as the vertices.
            moveGridSurface(s);
        }
        face.surface = s;
    }

    // ADR-107 Q3 — a circle drawn on a wall is a center in `(u, v)` and an
    // on-surface radius; under a similarity of factor `s` its image is the
    // circle of radius `s·r` (and a bump's height `s·d`). The lazy half does
    // it; a mesh with such circles has loaded it.
    if (uniformScale !== 1) developedArcImplOrNull()?.hostedCircles.scaleImage(clone, uniformScale);

    return clone;
}

/** True iff `matrix` is (within tolerance) the 4×4 identity. */
function matrixIsIdentity(matrix: Matrix4): boolean {
    const e = matrix.elements;
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const TOL = UNIT_ZERO;
    for (let i = 0; i < 16; i++) {
        if (Math.abs(e[i] - I[i]) > TOL) return false;
    }
    return true;
}
