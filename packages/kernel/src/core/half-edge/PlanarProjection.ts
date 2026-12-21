/**
 * Planar-polygon helpers of the BSP tessellation (`TessellationGateway`):
 * Newell's normal and the dominant-axis projection.
 *
 * @module
 */
import { Vector3 } from '../math/linear';

/** Newell's method for a polygon's geometric normal — area-weighted
 * sum of edge cross products. Robust to non-planar drift; degenerate
 * (zero-area) polygons return a zero vector.
 * @internal
 */
export function computeNewellNormal(positions: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < positions.length; i++) {
        const ca = positions[i];
        const cb = positions[(i + 1) % positions.length];
        n.x += (ca.y - cb.y) * (ca.z + cb.z);
        n.y += (ca.z - cb.z) * (ca.x + cb.x);
        n.z += (ca.x - cb.x) * (ca.y + cb.y);
    }
    return n;
}

/**
 * Choose a 2D projection for the polygon based on the dominant axis
 * of its normal. Returns a closure that maps 3D points to `(x, y)`
 * pairs. Drop the coordinate whose |normal component| is largest so
 * the 2D projection retains the polygon's area sign.
 * @internal
 */
export function chooseDominantAxisProjector(
    normal: Vector3,
): (v: Vector3) => { x: number; y: number } {
    const ax = Math.abs(normal.x);
    const ay = Math.abs(normal.y);
    const az = Math.abs(normal.z);
    if (ax >= ay && ax >= az) return (v) => ({ x: v.y, y: v.z });
    if (ay >= ax && ay >= az) return (v) => ({ x: v.z, y: v.x });
    return (v) => ({ x: v.x, y: v.y });
}
