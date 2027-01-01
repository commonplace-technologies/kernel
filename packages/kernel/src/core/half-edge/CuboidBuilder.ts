/**
 * ADR-007 Phase 1c — cuboid shell construction + per-component orientation flip.
 *
 * Three helpers that let the cuboid tool, the void tool, and the room tool emit a
 * cuboid as either a solid (outward normals) or a void-interior shell
 * (inward normals — ADR-006 orientation).
 *
 * - `addCuboidShell(mesh, aabb)` builds an *axis-aligned* cuboid via
 *   "base rectangle + extrudeFace".
 *
 * - `addOrientedCuboidShell(mesh, corners, distance)` generalizes the same
 *   construction to an arbitrarily-oriented base rectangle with signed
 *   extrusion along the base's geometric normal. Used by the 4-click
 *   Cuboid / Void / Room tools.
 *
 * - `reverseFaceWindingByComponent(mesh, faces)` flips the orientation
 *   of a closed-manifold subset of faces. Every face's geometric normal
 *   inverts. Used by the composer to convert an adopted solid's faces
 *   into interior faces of its container.
 */

import { JournalMap, JournalRecord } from './KernelJournal';
import { edgeStoresRadialRing, requireRadialEdgeOps } from './RadialRingCore';
import { reverseFaceWindingByComponent } from './FaceWinding';
import { Vector3 } from '../math/linear';
import { newEntityId } from './EntityId';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { faceOnWireLoop } from './WireLoopFace';
import { degenerateLoopAreaFloorSq, PATH_NORMAL_AREA_CALIBRATION } from './FaceDetection';
import { degenerateDistanceFloor, scaleFor } from '../math/ScaleRelativeTolerance';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import type { AABB } from './VolumeClassifier';
import {
    edgeCurveFromJSON,
    type EdgeCurveJSON,
    type ArcCurveJSON,
    type SurfaceTrimJSON,
} from './EdgeCurve';
import { makeQuadRuledSurface, isTangentDevelopable, type FaceSurface } from './FaceSurface';
import { newFace } from './KernelJournal';

/** @internal */
export interface CuboidShellOptions {
    /**
     * When `true`, flips every face's orientation after construction so
     * normals point inward (toward the cuboid's interior). Use this
     * when the cuboid represents a void — ADR-006 requires interior-face
     * normals to point from material into air.
     *
     * Default: `false` (natural outward orientation, suitable for a solid).
     */
    reverseWinding?: boolean;
}

/**
 * Add a closed axis-aligned cuboid shell to `mesh`. Returns the 6 new
 * faces in an unspecified order.
 *
 * Construction: builds a rectangle at `z = aabb.min.z` with its normal
 * pointing `+Z`, then calls `extrudeFace` along that normal by the
 * cuboid's height. The original rectangle's identity migrates with the
 * cap up to `z = aabb.max.z`; a backfill face appears at `z = aabb.min.z`
 * with normal `−Z`; four side faces have outward normals.
 *
 * Preconditions:
 *  - `aabb.max[i] > aabb.min[i]` on every axis (non-degenerate).
 *  - The construction region of `mesh` around `aabb` should be free of
 *    geometry you care about — the builder does not check for overlap.
 *    (For ADR-007 Phase 1, the caller guarantees the target region is
 *    topologically separate.)
 * @internal
 */
export function addCuboidShell(
    mesh: HalfEdgeMesh,
    aabb: AABB,
    options: CuboidShellOptions = {},
): Face[] {
    const { min, max } = aabb;
    if (max.x <= min.x || max.y <= min.y || max.z <= min.z) {
        throw new Error(
            `addCuboidShell: degenerate AABB (min=${min.toArray()}, max=${max.toArray()})`,
        );
    }

    // Base rectangle at z = min.z, wound CCW from +Z → normal +Z, laid
    // as wires and given its face directly (ADR-080 Phase 3, W19a). The
    // wire is transient (extruded and closed as the bottom cap next), so
    // it is never routed as a hole of a face it lies in.
    const v0 = mesh.addVertex(new Vector3(min.x, min.y, min.z));
    const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(max.x, min.y, min.z));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(max.x, max.y, min.z));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(min.x, max.y, min.z));
    mesh.makeFaceEdge(v3, v0, /* skipFaceDetection */ true);
    const baseFace = faceOnWireLoop(mesh, [v0, v1, v2, v3], 'addCuboidShell');

    // Retain a reference to one of the base outer-loop half-edges *before*
    // `extrudeFace` deletes the base face. After extrusion, this half-edge
    // becomes part of a side face (its `.face` is reassigned) and its
    // **twin** is the null-face boundary around the hole where the base
    // used to be — which we close below to form the cuboid's bottom.
    const baseOuterHE = baseFace.outerLoop;
    if (!baseOuterHE) {
        throw new Error('addCuboidShell: base face had a null outerLoop');
    }
    const baseOuterTwin = baseOuterHE.twin;
    if (!baseOuterTwin) {
        throw new Error(
            'addCuboidShell: base face outer-loop half-edge has no twin (corrupted mesh?)',
        );
    }

    mesh.extrudeFace(baseFace, max.z - min.z);

    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    const cuboidFaces = newShellFaces(mesh, baseOuterTwin);

    if (cuboidFaces.length !== 6) {
        throw new Error(
            `addCuboidShell: expected 6 new faces, got ${cuboidFaces.length}`,
        );
    }

    if (options.reverseWinding) {
        reverseFaceWindingByComponent(cuboidFaces);
    }

    return cuboidFaces;
}

/**
 * Add a closed oriented cuboid shell to `mesh`, given four corners of a
 * planar base rectangle and a signed extrusion distance along the
 * rectangle's geometric normal. Returns the 6 new faces in an
 * unspecified order.
 *
 * The four corners must be given in order (p1 → p2 → p3 → p4, forming
 * a closed quadrilateral). `extrusionDistance > 0` extrudes along the
 * base's natural normal `n = (p2 − p1) × (p4 − p1)`; `< 0` extrudes
 * along `−n`. In both cases the resulting shell has outward-facing
 * normals on every face.
 *
 * **This is a thin wrapper over {@link addPolygonPrismShell}** — kept
 * for back-compat with the 4-corner-typed call sites (the cuboid, void and
 * room tools' 4-click gestures). New callers that need
 * arbitrary polygon prisms (ADR-014 Phase 1) should call
 * `addPolygonPrismShell` directly.
 * @internal
 */
export function addOrientedCuboidShell(
    mesh: HalfEdgeMesh,
    corners: readonly [Vector3, Vector3, Vector3, Vector3],
    extrusionDistance: number,
    options: CuboidShellOptions = {},
): Face[] {
    return addPolygonPrismShell(mesh, corners, extrusionDistance, options);
}

/**
 * The degenerate-base floor for a prism base's `|Newell|²` ([L⁴]): ADR-083
 * Family 5's deriver on the base's own extent, at `computePathNormal`'s
 * calibration (`1e-12` at unit extent, the absolute floor this replaced).
 * The absolute floor refused any base under ~5e-7 in area — every
 * rectangle on a 2 mm model.
 */
function prismBaseAreaFloorSq(corners: readonly Vector3[]): number {
    return degenerateLoopAreaFloorSq(corners, PATH_NORMAL_AREA_CALIBRATION);
}

/**
 * Add a closed oriented polygon-prism shell to `mesh`, given N corners
 * of a planar base polygon (N ≥ 3) and a signed extrusion distance
 * along the polygon's natural normal. Returns the `N + 2` new faces
 * (N walls + 2 caps) in an unspecified order.
 *
 * The N corners must be given in order forming a closed polygon, and
 * must lie (within tolerance) on a common plane. Convex AND non-convex
 * polygons are supported (e.g., L-shaped, hexagonal, octagonal). Self-
 * intersecting polygons are NOT detected — the caller is responsible
 * for supplying a simple polygon.
 *
 * `extrusionDistance > 0` extrudes along the polygon's natural normal
 * computed via Newell's method (sum of cross products around the loop —
 * stable for any planar polygon, convex or concave). `< 0` extrudes
 * along the negated normal. In both cases the resulting prism has
 * outward-facing normals on every face.
 *
 * Implementation: for negative extrusion we reverse the loop's winding
 * (keeping the first vertex fixed; reversing the rest) so the base's
 * natural normal flips and `extrudeFace` is called with positive
 * distance. Otherwise the migrated cap's normal would point inward.
 *
 * Used by:
 * - `addOrientedCuboidShell` — N = 4 specialization.
 * - extrude tool — offset-into-solid swept
 *   prism (ADR-014 Phase 1 generalizes from rectangular to N-gon).
 *
 * Preconditions:
 *  - `corners.length >= 3` (degenerate-polygon throw otherwise).
 *  - The N corners form a non-degenerate planar polygon (Newell normal
 *    of non-zero magnitude).
 *  - `|extrusionDistance| > 1e-9 · L`, `L` the base's extent (ADR-083;
 *    non-degenerate height).
 *  - The target mesh region is free of geometry the caller cares about
 *    (no overlap checks performed).
 * @internal
 */
export function addPolygonPrismShell(
    mesh: HalfEdgeMesh,
    corners: ReadonlyArray<Vector3>,
    extrusionDistance: number,
    options: CuboidShellOptions = {},
): Face[] {
    if (corners.length < 3) {
        throw new Error(
            `addPolygonPrismShell: needs at least 3 corners, got ${corners.length}`,
        );
    }
    if (!(Math.abs(extrusionDistance) > degenerateDistanceFloor(scaleFor(corners)))) {
        throw new Error(
            `addPolygonPrismShell: degenerate extrusion distance ${extrusionDistance}`,
        );
    }

    // Newell's method for the polygon's normal — stable for convex and
    // non-convex planar polygons. The unnormalized vector is twice the
    // signed area times the unit normal, so we just check magnitude
    // to detect degenerate (collinear) cases.
    const newell = new Vector3(0, 0, 0);
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % corners.length];
        newell.x += (a.y - b.y) * (a.z + b.z);
        newell.y += (a.z - b.z) * (a.x + b.x);
        newell.z += (a.x - b.x) * (a.y + b.y);
    }
    if (newell.lengthSq() < prismBaseAreaFloorSq(corners)) {
        throw new Error(
            'addPolygonPrismShell: degenerate base polygon (zero area or collinear corners)',
        );
    }

    // When the user's extrusion is along `−n`, reverse the loop's
    // winding so the base's natural normal flips to `−n` and we can
    // call extrudeFace with a positive distance. Keep `corners[0]`
    // fixed and reverse the rest — equivalent to reversing the whole
    // loop modulo a rotation, but matches the established cuboid
    // pattern (which swapped p2 ↔ p4 for the 4-corner case).
    const wirePoints = extrusionDistance > 0
        ? corners
        : [corners[0], ...corners.slice(1).reverse()];
    const absDistance = Math.abs(extrusionDistance);

    // Build the N-edge wire: the first vertex via addVertex, the rest via
    // makeEdgeVertex chained off the previous, closed as a wire; then the
    // base face is put on it directly (ADR-080 Phase 3, W19a), never
    // routed as a hole.
    const firstVert = mesh.addVertex(wirePoints[0].clone());
    const wireVerts: Vertex[] = [firstVert];
    for (let i = 1; i < wirePoints.length; i++) {
        wireVerts.push(mesh.makeEdgeVertex(wireVerts[i - 1], wirePoints[i].clone()).vertex);
    }
    mesh.makeFaceEdge(wireVerts[wireVerts.length - 1], firstVert, /* skipFaceDetection */ true);
    const baseFace = faceOnWireLoop(mesh, wireVerts, 'addPolygonPrismShell', PATH_NORMAL_AREA_CALIBRATION);

    const baseOuterHE = baseFace.outerLoop;
    if (!baseOuterHE) {
        throw new Error('addPolygonPrismShell: base face had a null outerLoop');
    }
    const baseOuterTwin = baseOuterHE.twin;
    if (!baseOuterTwin) {
        throw new Error(
            'addPolygonPrismShell: base face outer-loop half-edge has no twin (corrupted mesh?)',
        );
    }

    mesh.extrudeFace(baseFace, absDistance);

    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    const newFaces = newShellFaces(mesh, baseOuterTwin);

    // N-gon prism: 2 caps + N walls = N + 2 faces.
    const expectedFaceCount = wirePoints.length + 2;
    if (newFaces.length !== expectedFaceCount) {
        throw new Error(
            `addPolygonPrismShell: expected ${expectedFaceCount} new faces, got ${newFaces.length}`,
        );
    }

    if (options.reverseWinding) {
        reverseFaceWindingByComponent(newFaces);
    }

    return newFaces;
}

/**
 * ADR-021 Phase 2 (2026-05-10) — closed polygon-prism shell with
 * arc-curved boundary edges preserved.
 *
 * Generalizes {@link addPolygonPrismShell} by accepting a per-edge
 * curve descriptor array aligned with `corners`: `curves[i]` is the
 * curve for the edge from `corners[i]` to `corners[(i + 1) % N]`.
 * Straight-edge entries (`{ type: 'line' }`) reduce the path to the
 * existing `makeEdgeVertex` / `makeFaceEdge` chain; arc entries use
 * `makeArcEdge` so the resulting base face's outer-loop carries the
 * arc curves, and `extrudeFace`'s existing arc-aware machinery
 * propagates them to the top loop's edges and to the side faces'
 * ruled surface descriptors.
 *
 * **Bezier-edge boundaries are supported** as of ADR-021 Phase 2.2
 * (2026-05-10). The wire-build pass below uses `makeArcEdge` (the
 * generic curved-edge primitive — accepts any `EdgeCurve` and fires
 * `detectFace` on closure), and `reverseEdgeCurve` handles Bezier
 * control-point reversal for the negative-extrusion path. The
 * downstream `extrudeFace` call also supports developable-bezier
 * sources via the ADR-009 F4 follow-up. See the inline note at the
 * Phase 2.2 marker below for the developability-tag caveat on caps.
 *
 * **Negative extrusion**: same convention as {@link addPolygonPrismShell}
 * — reverse the corner order and use `|distance|`. For arc-curved
 * boundaries each arc's parameterization must be reversed alongside
 * the corners: the new edge runs origin↔destination in the opposite
 * direction, so the arc's `startAngle` / `sweepAngle` need to be
 * remapped so the half-edge's `t = 0 → 1` direction still tracks
 * `origin → destination` on the same arc geometry.
 *
 * Returns the same `N + 2` new faces as `addPolygonPrismShell` (N
 * walls + 2 caps).
 * @internal
 */
export function addCurvedPolygonPrismShell(
    mesh: HalfEdgeMesh,
    corners: ReadonlyArray<Vector3>,
    curves: ReadonlyArray<EdgeCurveJSON>,
    extrusionDistance: number,
    options: CuboidShellOptions = {},
): Face[] {
    if (corners.length < 3) {
        throw new Error(
            `addCurvedPolygonPrismShell: needs at least 3 corners, got ${corners.length}`,
        );
    }
    if (curves.length !== corners.length) {
        throw new Error(
            `addCurvedPolygonPrismShell: curves.length (${curves.length}) must match corners.length (${corners.length})`,
        );
    }
    if (!(Math.abs(extrusionDistance) > degenerateDistanceFloor(scaleFor(corners)))) {
        throw new Error(
            `addCurvedPolygonPrismShell: degenerate extrusion distance ${extrusionDistance}`,
        );
    }
    // ADR-021 Phase 2.2 (2026-05-10) — Bezier-edge boundaries are
    // now supported. The wire-build pass below uses `makeArcEdge`
    // (misleadingly-named generic curved-edge primitive — it accepts
    // any `EdgeCurve` and fires `detectFace` when closure is reached),
    // and `reverseEdgeCurve` already handles Bezier control-point
    // reversal for the negative-extrusion path. The downstream
    // `extrudeFace` call also supports developable-bezier sources as
    // of the ADR-009 F4 follow-up, so the resulting prism preserves
    // Bezier rails on the top + bottom caps with deep-cloned curves.
    //
    // **Developability-tag caveat.** `detectFace` always assigns
    // `makeQuadRuledSurface(...)` for 4-edge loops — it never
    // constructs a `'developable-bezier'` surface (that variant is
    // produced exclusively by the dedicated `makeDevelopableBezierFace`
    // constructor). So a 4-edge top cap with Bezier rails that
    // *do* satisfy Lang–Röschel coplanarity will still come out of
    // this path tagged `surface.kind === 'ruled'`. Geometry is
    // preserved; the developability tag is not. Tools that need
    // the explicit `'developable-bezier'` tag should run
    // `makeDevelopableBezierFace` on the cap's rails after extrusion,
    // or `MeshValidator` will surface the dev-tag mismatch at the
    // boundary.

    // For negative extrusion, reverse the loop's winding so the base's
    // natural normal flips and we can call `extrudeFace` with a
    // positive distance — same trick as `addPolygonPrismShell`'s
    // straight-line path. For curved loops we additionally need to
    // reverse each arc's parameter direction so the new half-edge's
    // `t = 0 → 1` direction still tracks `origin → destination`.
    let wirePoints: Vector3[];
    let wireCurves: EdgeCurveJSON[];
    if (extrusionDistance > 0) {
        wirePoints = corners.slice();
        wireCurves = curves.slice();
    } else {
        // Original loop: edges curves[0]=A→B, curves[1]=B→C, ...,
        // curves[N-1]=last→A.
        // Reversed loop visits corners [A, lastCorner, ..., B] —
        // i.e., new edge 0 is the reverse of original edge N-1
        // (last→A becomes A→last); new edge 1 is reverse of original
        // edge N-2; etc. So reversedCurves[i] = reverseCurve(curves[N-1-i]).
        wirePoints = [corners[0], ...corners.slice(1).reverse()];
        wireCurves = curves
            .slice()
            .reverse()
            .map((c) => reverseEdgeCurve(c));
    }
    const absDistance = Math.abs(extrusionDistance);

    // Newell normal sanity check — same degenerate-polygon guard as
    // `addPolygonPrismShell`. With arc bulges the Newell normal of the
    // chord polyline can underestimate the true face plane normal, but
    // for non-trivially-curved inputs the chord polyline still spans a
    // non-zero area; this check is a degenerate-input filter, not a
    // surface-area predicate.
    const newell = new Vector3(0, 0, 0);
    for (let i = 0; i < wirePoints.length; i++) {
        const a = wirePoints[i];
        const b = wirePoints[(i + 1) % wirePoints.length];
        newell.x += (a.y - b.y) * (a.z + b.z);
        newell.y += (a.z - b.z) * (a.x + b.x);
        newell.z += (a.x - b.x) * (a.y + b.y);
    }
    if (newell.lengthSq() < prismBaseAreaFloorSq(wirePoints)) {
        throw new Error(
            'addCurvedPolygonPrismShell: degenerate base polygon (zero chord-polyline area)',
        );
    }

    // Build the N-edge wire with arc curves preserved, every edge laid as
    // a wire (`skipFaceDetection`), the closing one included; then the
    // base face is put on it directly (ADR-080 Phase 3, W19a), never
    // routed as a hole.
    const firstVert = mesh.addVertex(wirePoints[0].clone());
    const wireVerts: Vertex[] = [firstVert];
    const layWire = (from: Vertex, to: Vertex, curve: (typeof wireCurves)[number]): void => {
        if (curve.type === 'line') mesh.makeFaceEdge(from, to, /* skipFaceDetection */ true);
        else mesh.makeArcEdge(from, to, edgeCurveFromJSON(curve), /* skipFaceDetection */ true);
    };
    for (let i = 1; i < wirePoints.length; i++) {
        const curve = wireCurves[i - 1];
        const dest = wirePoints[i].clone();
        if (curve.type === 'line') {
            wireVerts.push(mesh.makeEdgeVertex(wireVerts[i - 1], dest).vertex);
        } else {
            const newVert = mesh.addVertex(dest);
            layWire(wireVerts[i - 1], newVert, curve);
            wireVerts.push(newVert);
        }
    }
    layWire(wireVerts[wireVerts.length - 1], firstVert, wireCurves[wireCurves.length - 1]);
    const baseFace = faceOnWireLoop(mesh, wireVerts, 'addCurvedPolygonPrismShell', PATH_NORMAL_AREA_CALIBRATION);

    const baseOuterHE = baseFace.outerLoop;
    if (!baseOuterHE) {
        throw new Error('addCurvedPolygonPrismShell: base face had a null outerLoop');
    }
    const baseOuterTwin = baseOuterHE.twin;
    if (!baseOuterTwin) {
        throw new Error(
            'addCurvedPolygonPrismShell: base face outer-loop half-edge has no twin',
        );
    }

    mesh.extrudeFace(baseFace, absDistance);

    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    const newFaces = newShellFaces(mesh, baseOuterTwin);

    const expectedFaceCount = wirePoints.length + 2;
    if (newFaces.length !== expectedFaceCount) {
        throw new Error(
            `addCurvedPolygonPrismShell: expected ${expectedFaceCount} new faces, got ${newFaces.length}`,
        );
    }

    if (options.reverseWinding) {
        reverseFaceWindingByComponent(newFaces);
    }

    return newFaces;
}

/**
 * Reverse an EdgeCurveJSON so the underlying curve's `t = 0 → 1`
 * direction still tracks `origin → destination` when the edge's
 * endpoints are swapped. Used by `addCurvedPolygonPrismShell`'s
 * negative-distance path, where the corner order is reversed and
 * each edge's curve needs a matching reversal.
 *
 * - Line: no parameterization; returned unchanged.
 * - Arc: `newStartAngle = startAngle + sweepAngle`, `newSweepAngle = -sweepAngle`.
 *   The arc traces the same geometry but in the opposite direction.
 * - Ellipse (ADR-107): the same rule; `center`, `axisU`, `axisV` unchanged.
 * - Bezier: reverse the control-point order. (Phase 2 rejects Bezier
 *   sources upstream, so this is included only for symmetry with the
 *   eventual Phase 2.1 work.)
 * - SurfaceTrim: `uv-line` swaps its endpoints; `uv-arc` and
 *   `developed-arc` reverse like the 3D arc. `hostFaceId` and `offset`
 *   are unchanged.
 * @internal
 */
export function reverseEdgeCurve(curve: EdgeCurveJSON): EdgeCurveJSON {
    if (curve.type === 'line') return curve;
    if (curve.type === 'arc') {
        const arc = curve as ArcCurveJSON;
        return {
            type: 'arc',
            center: [...arc.center] as [number, number, number],
            normal: [...arc.normal] as [number, number, number],
            radius: arc.radius,
            startAngle: arc.startAngle + arc.sweepAngle,
            sweepAngle: -arc.sweepAngle,
            refAxis: [...arc.refAxis] as [number, number, number],
        };
    }
    if (curve.type === 'ellipse') {
        // ADR-107 — like the arc: start at the old end, negate the sweep;
        // `center`, `axisU`, `axisV` are untouched.
        return {
            type: 'ellipse',
            center: [...curve.center] as [number, number, number],
            axisU: [...curve.axisU] as [number, number, number],
            axisV: [...curve.axisV] as [number, number, number],
            startAngle: curve.startAngle + curve.sweepAngle,
            sweepAngle: -curve.sweepAngle,
        };
    }
    if (curve.type === 'bezier-cubic') {
        // Bezier — reverse control order.
        return {
            type: 'bezier-cubic',
            controls: [
                [...curve.controls[3]] as [number, number, number],
                [...curve.controls[2]] as [number, number, number],
                [...curve.controls[1]] as [number, number, number],
                [...curve.controls[0]] as [number, number, number],
            ],
        };
    }
    if (curve.type === 'rational-bezier-cubic') {
        // F5a Phase 2a — rational Bezier. Reversal: flip both control
        // order AND the weights array. The resulting curve traces the
        // same geometry from P3 to P0 with weights `(w3, w2, w1, w0)`.
        return {
            type: 'rational-bezier-cubic',
            controls: [
                [...curve.controls[3]] as [number, number, number],
                [...curve.controls[2]] as [number, number, number],
                [...curve.controls[1]] as [number, number, number],
                [...curve.controls[0]] as [number, number, number],
            ],
            weights: [
                curve.weights[3],
                curve.weights[2],
                curve.weights[1],
                curve.weights[0],
            ],
        };
    }
    if (curve.type === 'bezier-general') {
        // F5b-kernel — general-degree non-rational Bezier. Same control-
        // order flip as the cubic case, generalized to arbitrary
        // degree.
        return {
            type: 'bezier-general',
            controls: curve.controls
                .slice()
                .reverse()
                .map((c) => [...c] as [number, number, number]),
        };
    }
    if (curve.type === 'rational-bezier-general') {
        // F5b-kernel — general-degree rational Bezier. Flip both controls
        // AND weights, generalizing the cubic-rational case.
        return {
            type: 'rational-bezier-general',
            controls: curve.controls
                .slice()
                .reverse()
                .map((c) => [...c] as [number, number, number]),
            weights: curve.weights.slice().reverse(),
        };
    }
    if (curve.type === 'patch-intersection') {
        // ADR-108 K4 — the chart read from its other end.
        return {
            type: 'patch-intersection',
            surfaces: curve.surfaces,
            nodes: curve.nodes.slice().reverse().map((n) => [n[0], n[1], n[2], n[3]]),
            points: curve.points.slice().reverse().map((p) => [p[0], p[1], p[2]]),
        };
    }
    if (curve.type === 'surface-intersection') {
        // ADR-106 — the chart read from its other end: nodes and spans in
        // reverse order. The surfaces are unchanged.
        return {
            type: 'surface-intersection',
            surfaces: curve.surfaces,
            nodes: curve.nodes.slice().reverse().map((n) => [n[0], n[1], n[2], n[3]]),
            hold: curve.hold.slice().reverse(),
        };
    }
    // ADR-026 Phase 3 — SurfaceTrim. Reverse the 2D uvCurve so the
    // edge traces the same surface path from destination back to
    // origin: swap a uv-line's endpoints; flip a uv-arc's sweep
    // (newStartAngle = startAngle + sweepAngle, newSweepAngle =
    // -sweepAngle), mirroring the 3D arc reversal above. The
    // `hostFaceId` is unchanged — reversing direction doesn't change
    // which surface the edge lies on. (Phase 5's `PromoteRegion`
    // negative-distance path consumes this; included here for the same
    // symmetry reason the Bezier arms are.)
    //
    // ADR-026 §4c.3 — a `developed-arc` reverses the same way as a
    // `uv-arc` (its angles are intrinsic, measured in the developed
    // plane). On a self-loop the side rule (§4c.4.1) decides which half
    // walks forward, so negating the sweep is what reverses the RING's
    // winding. The `offset` travels unchanged.
    if (curve.type === 'trim-rim') {
        // A row edge reverses its `(u, v)` curve as a trim
        // does; the host and the offset are unchanged.
        const u = curve.uvCurve;
        return {
            ...curve,
            uvCurve: u.type === 'uv-line'
                ? { type: 'uv-line', start: [u.end[0], u.end[1]], end: [u.start[0], u.start[1]] }
                : { ...u, center: [u.center[0], u.center[1]], startAngle: u.startAngle + u.sweepAngle, sweepAngle: -u.sweepAngle },
        };
    }
    const uv = curve.uvCurve;
    const reversedUV: SurfaceTrimJSON['uvCurve'] =
        uv.type === 'uv-line'
            ? {
                type: 'uv-line',
                start: [uv.end[0], uv.end[1]],
                end: [uv.start[0], uv.start[1]],
            }
            : {
                type: uv.type,
                center: [uv.center[0], uv.center[1]],
                radius: uv.radius,
                startAngle: uv.startAngle + uv.sweepAngle,
                sweepAngle: -uv.sweepAngle,
            };
    return {
        type: 'surface-trim',
        hostFaceId: curve.hostFaceId,
        uvCurve: reversedUV,
        ...(curve.offset !== undefined ? { offset: curve.offset } : {}),
    };
}

export { reverseFaceWindingByComponent };

/**
 * Close the null-face loop reachable from `start` into a new face on
 * `mesh`. Used after `extrudeFace` to backfill the hole left where the
 * original base face lived — the kernel doesn't emit that face itself,
 * but every half-edge in the resulting loop already has `face === null`,
 * so we just materialize the `Face` object and reassign the `.face`
 * pointers.
 *
 * Per ADR-003 the bottom face's surface descriptor is `ruled` when the
 * loop has exactly four edges (the cuboid case) and `planar` otherwise
 * — so a freshly authored cuboid carries ruled descriptors on every
 * face from t=0, making twist-induced curvature feedback live without
 * a post-construction reclassification step.
 *
 * `source` is the surface of the face the extrusion consumed. A surface
 * carried by value, not read off the loop's edges (a tangent developable:
 * its directrix and ruling range), is the base's own surface, so the
 * base is that surface again, facing the other way (the descriptor has
 * no side; the loop's winding gives it). Rebuilt from the loop instead,
 * a tangent-developable strip's base came back as a `ruled` quad between
 * its two Bézier sides (the same points, but no longer the surface the
 * person drew, so nothing that reads the kind found it), and over a
 * rational or NURBS directrix, whose boundary is a polyline, as a
 * `planar` face on a surface that need not be flat.
 *
 * Throws if the loop isn't closed or if any half-edge in it already
 * belongs to a face (which would signal that `start` was the wrong
 * entry point — probably because the caller passed the wrong twin).
 * `holes` names one free half-edge of each hole's loop, closed as the
 * bottom's inner loops (a loose holed sheet raised by Offset).
 * @internal
 */
export function closeBottomFromNullFaceLoop(mesh: HalfEdgeMesh, start: HalfEdge, source?: FaceSurface, holes: readonly HalfEdge[] = []): void {
    if (start.face !== null) {
        throw new Error(
            'closeBottomFromNullFaceLoop: start half-edge already belongs to a face',
        );
    }

    const loop: HalfEdge[] = [];
    let h: HalfEdge = start;
    // The corrupt-chain backstop, not a size limit: a fixed
    // 1024 here would refuse the bottom of any prism over 1024 sides.
    const maxSteps = mesh.loopWalkBound();
    let step = 0;
    do {
        if (h.face !== null) {
            throw new Error(
                'closeBottomFromNullFaceLoop: loop contains a half-edge already on a face',
            );
        }
        loop.push(h);
        if (!h.next) {
            throw new Error(
                'closeBottomFromNullFaceLoop: loop broken (null next pointer)',
            );
        }
        h = h.next;
        if (++step > maxSteps) {
            throw new Error('closeBottomFromNullFaceLoop: loop exceeded max traversal steps');
        }
    } while (h !== start);

    // Each hole's free loop, closed as the face's inner loop.
    const holeLoops = holes.map((h0) => {
        const out: HalfEdge[] = [];
        let hh: HalfEdge = h0;
        let n = 0;
        do {
            if (hh.face !== null || !hh.next) throw new Error('closeBottomFromNullFaceLoop: a hole loop is not free');
            out.push(hh);
            hh = hh.next;
            if (++n > maxSteps) throw new Error('closeBottomFromNullFaceLoop: hole loop exceeded max traversal steps');
        } while (hh !== h0);
        return out;
    });

    const bottom: Face = newFace({
        id: newEntityId(),
        outerLoop: loop[0],
        innerLoops: holeLoops.map((l) => l[0]),
        surface: source && isTangentDevelopable(source) ? source : baseSurface(loop, source),
    });
    mesh.faces.set(bottom.id, bottom);
    for (const he of loop) he.face = bottom;
    for (const l of holeLoops) for (const he of l) he.face = bottom;
    // ADR-110 phase 3 — a free half of an edge with more than one use was
    // just given a face (a prism raised from a fin): its ring takes it.
    for (const he of [...loop, ...holeLoops.flat()]) {
        if (edgeStoresRadialRing(he)) requireRadialEdgeOps('closeBottomFromNullFaceLoop').resortEdgeRing(mesh, he);
    }
    // Add the new face to the mesh's spatial index so picking /
    // raycasting find it just like any other face created via the
    // kernel's `detectFace` / `makeCircleEdge` paths.
    mesh.reindexFace(bottom);
}

/**
 * The surface of the base closed on `loop`: read off its edges
 * (`makeQuadRuledSurface`), or, where a rail read off surfaces by value (a
 * cut's edge) leaves those unread and would give a flat face, ruled between
 * the other sides of the rails of `source`, the face it was raised from.
 */
function baseSurface(loop: HalfEdge[], source: FaceSurface | undefined): FaceSurface {
    const read = makeQuadRuledSurface(loop);
    if (read.kind !== 'planar' || loop.length !== 4 || source?.kind !== 'ruled') return read;
    const railA = loop.find((h) => h.twin === source.railA), railB = loop.find((h) => h.twin === source.railB);
    return railA && railB ? { kind: 'ruled', railA, railB } : read;
}

/**
 * The faces of the shell a builder just closed, which shares no vertex
 * with anything older: the faces reached across edges from the one on
 * `start`, in the mesh's order. The builders used to find them by
 * copying every face id in the mesh first, which made adding a box cost
 * the size of the model (about 8 ms per box at 48k faces).
 */
function newShellFaces(mesh: HalfEdgeMesh, start: HalfEdge): Face[] {
    const shell = new Set<Face>();
    const stack: Face[] = start.face ? [start.face] : [];
    while (stack.length > 0) {
        const f = stack.pop()!;
        if (shell.has(f)) continue;
        shell.add(f);
        for (const loop of [f.outerLoop, ...f.innerLoops]) {
            if (!loop) continue;
            let h = loop;
            do {
                const across = h.twin?.face;
                if (across && !shell.has(across)) stack.push(across);
                h = h.next!;
            } while (h && h !== loop);
        }
    }
    return inMeshOrder(mesh, shell);
}

/**
 * `faces` (all in `mesh`) in the mesh's order: by when each entered the
 * map (`JournalRecord._inserted`, the map's own order), without walking
 * every face; a mesh whose map is not journaled is walked.
 */
function inMeshOrder(mesh: HalfEdgeMesh, faces: Set<Face>): Face[] {
    const list = [...faces];
    if (mesh.faces instanceof JournalMap && list.every((f) => f instanceof JournalRecord && f._inserted > 0)) {
        return list.sort((a, b) => (a as unknown as JournalRecord)._inserted - (b as unknown as JournalRecord)._inserted);
    }
    const out: Face[] = [];
    for (const f of mesh.faces.values()) if (faces.has(f)) out.push(f);
    return out;
}
