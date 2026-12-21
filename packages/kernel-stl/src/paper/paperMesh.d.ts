import { type V3 } from '../stlMath';
/**
 * A point on the page.
 * @internal
 */
export type V2 = [number, number];
/** @internal */
export interface TriMesh {
    /** `x, y, z` per vertex. */
    pos: Float64Array;
    /** Three vertex indices per triangle. */
    tri: Uint32Array;
}
/** @internal */
export interface MeshTopology {
    mesh: TriMesh;
    nV: number;
    nT: number;
    /** The opposite half-edge, or -1 on an open edge (and on an edge shared by more than two triangles). */
    twin: Int32Array;
    /** Unit normal per triangle. */
    normal: Float64Array;
    area: Float64Array;
    /** Edges used by more than two triangles (vertex pairs). */
    nonManifold: [number, number][];
    /** Edges whose two triangles run the same way along them: one of the two faces is flipped. */
    flipped: number;
    /** Edges with one triangle only. */
    open: number;
}
/** @internal */
export declare const vtx: (m: TriMesh, i: number) => V3;
/** @internal */
export declare function topology(mesh: TriMesh): MeshTopology;
/** @internal */
export declare const triNormal: (top: MeshTopology, t: number) => V3;
/** @internal */
export interface Regions {
    /** Region of each triangle. */
    of: Int32Array;
    count: number;
}
/**
 * Split at sharp and open edges.
 * @internal
 */
export declare function sharpRegions(top: MeshTopology, sharpDeg: number): Regions;
/**
 * Fold slivers into a neighbor: a region under `minShare` of the model's
 * area joins the neighbor it shares the longest border with. Fine fillets cross the sharp-edge angle in many
 * small steps; this keeps them from becoming parts of their own.
 * @internal
 */
export declare function mergeSmall(top: MeshTopology, regions: Regions, minShare: number): Regions;
