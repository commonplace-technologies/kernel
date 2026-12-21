/**
 * Picking for the kernel's read side ({@link KernelQuery.pickFace},
 * {@link KernelQuery.pickEdge}): which face a ray meets first, and which
 * edge passes nearest a ray, as ids and plain numbers.
 *
 * World space, model coordinates: a host that places the model with a
 * transform casts its ray in the model's own frame. A face is met on its
 * own surface and inside its trim (`RuledSurface.raycastFace`: exact where
 * the exact pick is loaded, its tessellation otherwise); an edge is met
 * along its curve, drawn within the edge's own render deviation. Both scan
 * every face or edge: a host with a large model keeps its own spatial
 * index and asks these per candidate, or screens with a bounding box.
 * @internal
 */
import type { EdgeId, FaceId } from './EntityIdTypes';
import { Ray, Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { raycastFace } from './RuledSurface';
import { tessellateHalfEdge } from './EdgeTessellation';
import { OWN_SIZE_DEVIATION } from './RenderDeviation';
import { edgeOf, isRingCorruption } from './RadialRingCore';
import type { Point3 } from './KernelQuery';

/**
 * The half-edge that names `h`'s edge: ADR-110's `edgeOf`, the smallest id
 * over the halves of every use, so an edge a fin shares with a box gives
 * one id from any of its halves. A read must not throw, so on a stored
 * radial ring that does not close it answers with the smaller-id half of
 * `h`'s own pair.
 * @internal
 */
export function canonical(h: HalfEdge): HalfEdge {
    try {
        return edgeOf(h);
    } catch (e) {
        if (!isRingCorruption(e)) throw e;
        return !h.twin || h.id < h.twin.id ? h : h.twin;
    }
}



/**
 * Where a ray first meets a face ({@link KernelQuery.pickFace}).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceHit {
    /** The id of the face the ray meets. */
    readonly faceId: FaceId;
    /** The point of the face's surface the ray meets. */
    readonly point: Point3;
    /** How far along the (unit) ray `point` is. */
    readonly distance: number;
}

/**
 * The edge nearest a ray ({@link KernelQuery.pickEdge}).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface EdgeHit {
    /** The edge's canonical id. */
    readonly edgeId: EdgeId;
    /** The point of the edge nearest the ray. */
    readonly point: Point3;
    /** How far along the (unit) ray the closest approach is. */
    readonly distance: number;
    /** How far `point` is from the ray. */
    readonly gap: number;
}

function toRay(origin: Point3, direction: Point3): Ray | null {
    const d = new Vector3(direction[0], direction[1], direction[2]);
    if (!(d.lengthSq() > 0) || !Number.isFinite(d.lengthSq())) return null;
    return new Ray(new Vector3(origin[0], origin[1], origin[2]), d.normalize());
}

/** @internal */
export function pickFaceAlongRay(mesh: HalfEdgeMesh, origin: Point3, direction: Point3): FaceHit | null {
    const ray = toRay(origin, direction);
    if (!ray) return null;
    const hit = new Vector3();
    let best: FaceHit | null = null;
    for (const face of mesh.faces.values()) {
        if (face.hidden) continue;
        const verts = mesh.getFaceVertices(face);
        if (verts.length === 0) continue;
        let met = false;
        try { met = raycastFace(face, verts, ray, hit); } catch { met = false; }
        if (!met) continue;
        const distance = hit.clone().sub(ray.origin).dot(ray.direction);
        if (distance < 0 || (best && distance >= best.distance)) continue;
        best = { faceId: face.id, point: [hit.x, hit.y, hit.z], distance };
    }
    return best;
}

/** @internal */
export function pickEdgeNearRay(mesh: HalfEdgeMesh, origin: Point3, direction: Point3, maxGap: number): EdgeHit | null {
    const ray = toRay(origin, direction);
    if (!ray || !(maxGap >= 0)) return null;
    const onRay = new Vector3();
    const onSeg = new Vector3();
    let best: EdgeHit | null = null;
    const seen = new Set<HalfEdge>();
    for (const h of mesh.halfEdges.values()) {
        // One pass per edge: every half of every use (ADR-110) names it.
        const edge = canonical(h);
        if (seen.has(edge)) continue;
        seen.add(edge);
        if (edge.hidden) continue;
        let points: Vector3[];
        try { points = tessellateHalfEdge(edge, OWN_SIZE_DEVIATION, mesh); } catch { continue; }
        for (let i = 0; i + 1 < points.length; i++) {
            const gap = Math.sqrt(ray.distanceSqToSegment(points[i], points[i + 1], onRay, onSeg));
            if (gap > maxGap) continue;
            const distance = onRay.clone().sub(ray.origin).dot(ray.direction);
            // Nearest the ray first; between equal gaps, nearest the eye.
            if (best && (gap > best.gap || (gap === best.gap && distance >= best.distance))) continue;
            best = { edgeId: edge.id, point: [onSeg.x, onSeg.y, onSeg.z], distance, gap };
        }
    }
    return best;
}
