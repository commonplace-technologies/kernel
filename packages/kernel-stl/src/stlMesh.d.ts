/**
 * An STL file as an indexed triangle mesh with its half-edge twins.
 *
 * STL stores every triangle's three corners by value. Corners the file's
 * own precision cannot tell apart (within a few roundings of the model's
 * largest coordinate or of its own size, whichever is less, `stlWeld`) are
 * one vertex, at the first one's position; nothing farther apart is welded.
 * A binary file's numbers are 32-bit floats; an ASCII file's carry the
 * digits it states. A triangle with two equal corners is left out and
 * counted. Half-edge `h = 3t + k` runs from corner `k` of triangle `t` to
 * corner `k + 1`; its twin is the half-edge of the other triangle on the
 * same edge, run the other way. An edge with more than two triangles, or
 * whose two triangles run it the same way, has no twins: the mesh is cut
 * there, and a component that is not closed is read as a sheet.
 * @internal
 */
import { type V3 } from './stlMath';
/** @internal */
export interface StlMesh {
    /** `x, y, z` per vertex. */
    pos: Float64Array;
    /** Three vertex indices per triangle. */
    tri: Uint32Array;
    nV: number;
    nT: number;
    /** The twin half-edge, or -1 (open, non-manifold or misoriented edge). */
    twin: Int32Array;
    /** Unit normal per triangle (zero for a triangle of no area). */
    normal: Float64Array;
    area: Float64Array;
    /** Component of each triangle (connected through twins). */
    component: Int32Array;
    components: number;
    /** Whether every half-edge of the component has a twin. */
    closed: boolean[];
    /** Triangles left out: two equal corners. */
    degenerate: number;
    /** Edges with more than two triangles. */
    nonManifoldEdges: number;
    /** Edges whose two triangles run them the same way. */
    misorientedEdges: number;
    /** The file's own name for the solid (ASCII `solid name`), if any. */
    name?: string;
    /** The unit roundoff of the file's numbers: float32 for binary, what an ASCII file's digits state. */
    roundoff: number;
}
/**
 * The corners of an STL file's triangles, nine numbers a triangle, binary
 * or ASCII (a facet of more than three corners as a fan), the solid's
 * name, and the unit roundoff of the file's numbers. Throws on a file that
 * is neither.
 * @internal
 */
export declare function readStlCorners(bytes: Uint8Array): {
    corners: Float64Array;
    name?: string;
    roundoff: number;
};
/**
 * Index the corners (one vertex where the file's precision, unit roundoff `roundoff`, cannot tell them apart)
 * and find the twins and components.
 * @internal
 */
export declare function indexStl(corners: Float64Array, name?: string, roundoff?: number): StlMesh;
/**
 * The mesh with its caps taken out by edge flips (Botsch & Kobbelt 2001, "A
 * robust procedure to eliminate degenerate faces from triangle meshes"). A
 * cap is a triangle whose corner lies on its opposite side, within `band`
 * of it and clear of both its ends: an exporter's fill of a T-junction,
 * three corners in a row along one crease. Whichever region a cap joins, its
 * outline runs out along the crease and back, a fold no face may have
 * (validator rule 43). Flipping the cap's long side joins its corner to the
 * corner of the triangle across, which splits that triangle at the corner:
 * the surface does not move by more than `band`, and the twins, components
 * and closure stay as they were. A flip that would make an edge the mesh
 * already has is not made.
 * @internal
 */
export declare function flipCaps(m: StlMesh, band: number): StlMesh;
/**

 * The vertex a half-edge starts from.

 * @internal

 */
export declare const heFrom: (m: StlMesh, h: number) => number;
/**
 * The vertex a half-edge ends at.
 * @internal
 */
export declare const heTo: (m: StlMesh, h: number) => number;
/**
 * The next half-edge round its triangle.
 * @internal
 */
export declare const heNext: (h: number) => number;
/**
 * A vertex's position.
 * @internal
 */
export declare const vertexAt: (m: StlMesh, v: number) => V3;
/**
 * A triangle's unit normal.
 * @internal
 */
export declare const triNormal: (m: StlMesh, t: number) => V3;
/**
 * A triangle's centroid.
 * @internal
 */
export declare function triCentroid(m: StlMesh, t: number): V3;
