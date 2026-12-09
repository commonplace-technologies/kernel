/**
 * ADR-129 D12 — a mesh cut to a convex region (a reference's clip box,
 * given as the planes of its faces): what lies inside is kept, what lies
 * outside is left out, and a face that crosses a plane is cut along it.
 * The cut is open, not capped, as the viewport's clip draws it.
 *
 * Built on the Boolean's pieces (ADR-036): the faces tessellate through
 * the BSP gateway, each triangle is split at each plane
 * (`splitPolygonAtPlane`), and what is kept is assembled back into a
 * mesh, coplanar triangles merged and faces re-tagged from their source.
 * A mesh wholly inside is returned as it is, exact surfaces and all.
 * @internal
 */
import { Matrix3, Vector3, type Matrix4 } from '../math/linear';
import type { IGeometryKernel } from '../IGeometryKernel';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { aggregateSides, classifyVertexAgainstPlane, type BspPolygon } from './BspTree';
import { splitPolygonAtPlane, type SplittingPlane } from './PlaneEdgeIntersect';
import { tessellateMeshForBsp } from './TessellationGateway';
import { assembleBrep } from './AssembleBrep';

/**
 * What cutting a mesh to a region gave: it lies wholly inside (keep it as
 * it is), wholly outside (leave it out), or this cut mesh.
 * @internal
 */
export type ClipResult = { kind: 'inside' } | { kind: 'outside' } | { kind: 'cut'; mesh: IGeometryKernel };

/**
 * `kernel` cut to the region behind every plane (each plane's normal
 * points out of the region). The kernel is not changed. An empty mesh
 * has nothing inside. A mesh with no faces (wires only) is kept whole
 * when it meets the region, and left out when it lies wholly outside.
 * @internal
 */
export function clipToHalfSpaces(kernel: IGeometryKernel, planes: readonly SplittingPlane[]): ClipResult {
    const mesh = kernel as unknown as HalfEdgeMesh;
    const points: Vector3[] = [...mesh.vertices.values()].map((v) => v.position);
    if (points.length === 0) return { kind: 'outside' };
    const sides = planes.map((p) => aggregateSides(points.map((q) => classifyVertexAgainstPlane(q, p.anchor, p.normal))));
    if (sides.some((s) => s === 'front')) return { kind: 'outside' };
    if (sides.every((s) => s !== 'spanning')) return { kind: 'inside' };
    if (mesh.faces.size === 0) return { kind: 'inside' };

    let kept: BspPolygon[] = tessellateMeshForBsp(mesh, 'A');
    for (const plane of planes) {
        const next: BspPolygon[] = [];
        for (const poly of kept) {
            const side = aggregateSides(poly.vertices.map((q) => classifyVertexAgainstPlane(q, plane.anchor, plane.normal)));
            if (side === 'back' || side === 'on') next.push(poly);
            else if (side === 'spanning') next.push(...fan(splitPolygonAtPlane(poly, plane).back));
        }
        kept = next;
        if (kept.length === 0) return { kind: 'outside' };
    }
    return { kind: 'cut', mesh: assembleBrep(kept, { retagSurfaces: true }) as unknown as IGeometryKernel };
}

/** A convex polygon as triangles, each keeping its normal and source. */
function fan(poly: BspPolygon): BspPolygon[] {
    const v = poly.vertices;
    if (v.length <= 3) return v.length === 3 ? [poly] : [];
    const out: BspPolygon[] = [];
    for (let i = 1; i + 1 < v.length; i++) out.push({ ...poly, vertices: [v[0], v[i], v[i + 1]] });
    return out;
}

/**
 * The six planes of the box `min`–`max` carried by `m` (from the box's
 * frame into another), normals pointing out of the box.
 * @internal
 */
export function boxPlanes(
    box: { min: readonly [number, number, number]; max: readonly [number, number, number] },
    m: Matrix4,
): SplittingPlane[] {
    // A plane carried by m: its points by m, its normal by m's inverse transpose.
    const normals = new Matrix3().setFromMatrix4(m).invert().transpose();
    const out: SplittingPlane[] = [];
    for (let k = 0; k < 3; k++) {
        for (const [end, sign] of [['max', 1], ['min', -1]] as const) {
            out.push({
                anchor: new Vector3(...box[end]).applyMatrix4(m),
                normal: new Vector3().setComponent(k, sign).applyMatrix3(normals).normalize(),
            });
        }
    }
    return out;
}
