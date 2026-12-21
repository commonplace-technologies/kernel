import { type Developable } from './paperSurface';
import { type MeshTopology } from './paperMesh';
import { type V3 } from '../stlMath';
import type { V2 } from './paperMesh';
/** @internal */
export interface FlatPiece {
    /** The chart's triangles in this piece. */
    tris: number[];
    /** Flat corners, three per triangle of `tris`, in order. */
    corners: V2[];
    /** Edges inside the piece cut open because it wraps (vertex pairs). */
    seams: [number, number][];
    /** Per triangle side (3 per triangle): whether it is on the cut edge. */
    outline: boolean[];
}
/** @internal */
export declare const slitAlong: (s: Developable, angle: number) => void;
/** @internal */
export declare const slitClear: (s: Developable) => void;
/**
 * The generator a wrapping piece is slit along: its angle, and the half-plane it
 * bounds (origin `o` on the axis, `d` along it from the axis, `n` its normal, toward
 * growing angle). Undefined when `tris` does not wrap.
 * @internal
 */
export declare function wrapSlit(top: MeshTopology, tris: number[], s: Developable): {
    angle: number;
    o: V3;
    d: V3;
    n: V3;
} | undefined;
/**
 * Connected sets of `tris` (across shared edges).
 * @internal
 */
export declare function components(top: MeshTopology, tris: number[]): number[][];
/**
 * Whether `tris` (one connected set) lie flat on `s` as one piece, outline uncrossed and nothing stretched.
 * @internal
 */
export declare function liesFlat(top: MeshTopology, tris: number[], s: Developable): boolean;
/**
 * Develop one chart: its triangles on its surface, split until no piece overlaps itself.
 * @internal
 */
export declare function developChart(top: MeshTopology, tris: number[], s: Developable, maxDepth?: number): FlatPiece[];
