/**
 * The outline of a face an Offset moves, as the planner and the executors
 * read it: is any outer edge curved, the densified outer boundary, the
 * normal the offset runs along, and whether a curved-edged face is flat
 * enough to move by a rigid translate.
 *
 * Split out of `OffsetPlan.ts` (which re-exports every name) so that
 * `PlaneResolveFrames` can read {@link planarCurvedBoundary} without
 * importing the planner, which imports it back through `PatchPush`
 * (plan 132 W1: no runtime import cycles in the kernel package).
 */

import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { conicMiddle, tessellateHalfEdge } from './EdgeTessellation';
import { FACE_PLANARITY_REL, planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { isUnitLengthNormal } from './FaceDetection';
import { deviationOf } from './RenderDeviation';

/**
 * Is `n` a usable face normal? {@link offsetFaceNormal} /
 * `computePathNormal` return a UNIT vector or, on degenerate geometry, the
 * zero vector or a raw sub-floor Newell vector — which on a large face can
 * be far above any absolute floor. So the test is the unit band (ADR-083
 * Note S), not `lengthSq() < 1e-12`. A raw Newell vector takes
 * `paneWallDepth`'s scale-relative floor.
 * @internal
 */
export function usableNormal(n: Vector3): boolean {
    return isUnitLengthNormal(n.lengthSq());
}

/**
 * True when any outer-loop edge carries a non-line curve (arc / Bézier /
 * surface trim).
 * @internal
 */
export function hasCurvedEdges(mesh: HalfEdgeMesh, face: Face): boolean {
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        if (he.curve && he.curve.type !== 'line') return true;
    }
    return false;
}

/**
 * The face's outer boundary as an ordered polygon, with every curved edge
 * densified (`tessellateHalfEdge`, render chord budget) and every straight
 * edge contributing its destination corner. Walks the ADR-058 SIMPLE
 * outer loop, so slits are not boundary. Winding is the outer loop's own
 * (CCW about the outward normal, ADR-006), so the polygon's Newell normal
 * is the face's outward normal.
 *
 * This is what the face IS; its corner list is only what it is for a
 * straight-edged face. A monogon disk has one corner and a digon two, so
 * any measure taken on corners alone (a normal, a wall-depth sample set,
 * a cutter outline) is empty or chorded for exactly the faces this
 * exists for. Returns fresh vectors the caller may keep.
 * @internal
 */
export function densifiedOuterBoundary(mesh: HalfEdgeMesh, face: Face): Vector3[] {
    const pts: Vector3[] = [];
    for (const he of mesh.getFaceEdges(face, 'outer')) {
        if (he.curve && he.curve.type !== 'line') {
            // Origin → destination inclusive (a self-loop is a closed ring
            // walked forward). The origin is the previous edge's
            // destination, already pushed, so skip it.
            const samples = tessellateHalfEdge(he, deviationOf(he), mesh);
            if (samples.length === 1) pts.push(samples[0].clone());
            if (samples.length === 2) pts.push(...conicMiddle(he)); // a conic under the deviation still bulges: a sliver's winding
            for (let i = 1; i < samples.length; i++) pts.push(samples[i].clone());
        } else {
            pts.push(he.vertex.position.clone());
        }
    }
    return pts;
}

/** Newell unit normal of a point polygon via the kernel's calibrated floor. */
function pointPolygonNormal(mesh: HalfEdgeMesh, pts: readonly Vector3[]): Vector3 {
    // `computePathNormal` reads only `.position`; routing through it keeps
    // the ONE scale-relative degeneracy floor (ADR-083 Family 5) rather
    // than minting a second calibration here.
    return mesh.computePathNormal(pts.map((position) => ({ position }) as Vertex));
}

/**
 * The outward normal an offset of `face` moves along — shared by
 * {@link planOffset}, `offsetSurface`, and the offset tool's live drag so
 * all three agree.
 *
 * A straight-edged face returns exactly `computePathNormal(corners)`
 * (byte-identical to the legacy normal). A face with curved boundary
 * edges takes the Newell normal of its {@link densifiedOuterBoundary}:
 * that exists for a monogon / digon (whose corner Newell vector is zero)
 * and follows the loop's winding, where an arc's own `normal` field is
 * only the arc's parameter orientation and may oppose it. Zero vector on
 * degenerate geometry.
 * @internal
 */
export function offsetFaceNormal(mesh: HalfEdgeMesh, face: Face): Vector3 {
    // ADR-026 §G slice 2 — a `trimmed-rail` face has no one normal; the
    // drag is measured along its surface's normal at the middle of it.
    if (face.surface.kind === 'trimmed-rail') {
        return trimmedRailImplOrNull()?.offset.frontNormal(mesh, face) ?? new Vector3();
    }
    if (!hasCurvedEdges(mesh, face)) {
        return mesh.computePathNormal(mesh.getFaceVertices(face, 'outer'));
    }
    return pointPolygonNormal(mesh, densifiedOuterBoundary(mesh, face));
}

/**
 * The single predicate for "this curved-edged face can be offset by a
 * rigid translate": every curved outer edge carries geometry a translate
 * can move honestly (no `surface-trim`, whose `(u, v)` curve lives in
 * ANOTHER face's parameter domain), and the densified boundary lies in
 * one plane under the kernel's own planarity band. A cylinder's ruled
 * wall fails the plane test (its densified boundary bulges a full radius
 * off any plane, or — as a monogon band — has no Newell normal at all),
 * so it keeps the composer route; a flat cap bounded by arcs passes.
 *
 * Returns the densified boundary and its unit normal, or `null`. `held`: the face keeps its plane (beside a move), so any edge may bound it.
 * @internal
 */
export function planarCurvedBoundary(
    mesh: HalfEdgeMesh,
    face: Face,
    held = false,
): { points: Vector3[]; normal: Vector3 } | null {
    for (const he of held ? [] : mesh.getFaceHalfEdges(face, 'outer')) {
        if (he.curve && (he.curve.type === 'surface-trim' || he.curve.type === 'surface-intersection'
            || he.curve.type === 'patch-intersection' || he.curve.type === 'trim-rim')) return null;
    }
    const points = densifiedOuterBoundary(mesh, face);
    if (points.length < 3) return null;
    const normal = pointPolygonNormal(mesh, points);
    if (!usableNormal(normal)) return null;
    // A face on a curved surface is flat only where it is so exactly (a pushed box's top): within the wide band
    // the chamfer round a large hole reads flat too, and was cut as a flat face past its plate's thickness (ABC 00069769).
    const tol = planarityBand(scaleFor(points), held || face.surface.kind === 'planar' ? getPlanarityRel() : FACE_PLANARITY_REL);
    const ref = points[0];
    const d = new Vector3();
    for (const p of points) {
        if (Math.abs(d.subVectors(p, ref).dot(normal)) > tol) return null;
    }
    return { points, normal };
}
