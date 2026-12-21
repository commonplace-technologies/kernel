/**
 * Test helpers for ADR-109 phase 4: a slit or bridge is a detached wire in
 * the vertex rings, and the face it lies in is read off the rings
 * (`FaceRegion.ts`). These replace the tests' reads of ADR-058 Path Y's
 * threaded, labeled slit.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { faceRegionWires, traceRegionCycle, effectiveHoleCount } from './FaceRegion';
import { isDetachedWire } from './VertexRing';

/**
 * The face `wire` lies in (either half, either end), or `null`.
 * @internal
 */
export function faceOfWire(mesh: HalfEdgeMesh, wire: HalfEdge): Face | null {
    if (!isDetachedWire(wire)) return null;
    for (const face of mesh.faces.values()) {
        if (faceRegionWires(mesh, face).has(wire)) return face;
    }
    return null;
}

/**
 * The wire half-edges lying in `face` (both halves of each).
 * @internal
 */
export function wiresOfFace(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    return [...faceRegionWires(mesh, face)];
}

/**
 * The traced region cycle of `face` from its outer loop: what the threaded
 * outer loop was while slits were threaded (outline, slits out and back,
 * bridged islands).
 * @internal
 */
export function outerRegionCycle(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    if (!face.outerLoop) return [];
    return traceRegionCycle(mesh, face.outerLoop, face) ?? [];
}

/**
 * The mesh's `H` by the 2026-10-04 ruling.
 * @internal
 */
export function effectiveH(mesh: HalfEdgeMesh): number {
    let H = 0;
    for (const f of mesh.faces.values()) H += effectiveHoleCount(mesh, f);
    return H;
}
