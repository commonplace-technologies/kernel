/**
 * Straight slits. A chart that wraps around its axis (a tube, a cone) has to
 * be cut open somewhere to lie flat. Cut along triangle edges, that slit
 * zigzags up the part. Here the slit is one generator of the surface (a
 * straight line on the surface and on the page): the triangles that straddle
 * it are split along it first, so `paperDevelop.ts` opens the chart there exactly.
 */
import type { Developable } from './paperSurface';
import { type MeshTopology } from './paperMesh';
/** @internal */
export interface Slit {
    top: MeshTopology;
    of: Int32Array;
    slits: number; /** Each triangle's triangle in the input `top`. */
    parent: Int32Array;
}
/**
 * Split the triangles of each wrapping chart along its slit generator. `of`: each triangle's chart.
 * @internal
 */
export declare function slitStraight(top: MeshTopology, of: Int32Array, count: number, surface: (c: number) => Developable): Slit;
