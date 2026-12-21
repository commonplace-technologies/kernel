import type { Developable } from './paperSurface';
import type { MeshTopology, Regions, V2 } from './paperMesh';
/**
 * One piece: its surface and how far the mesh lies from it, and its
 * outline as loops of mesh vertices, the largest first. A loop that turns
 * the way the largest does is an outline (counterclockwise seen from the
 * side the triangles face; a piece whose triangles meet at a corner alone
 * has one outline per side of it), and one that turns the other way is a
 * hole in the smallest outline round it: `groups` lists each outline's
 * loop index, then its holes'.
 * @internal
 */
export interface PaperPiece {
    surface: Developable;
    gap: number;
    tris: number[];
    loops: number[][];
    /** Each loop's corners laid flat on the surface, in the piece's one flat frame. */
    flat: V2[][];
    groups: number[][];
}
/** @internal */
export interface PaperPieces {
    /** The mesh the pieces are made of: the input, with triangles split where seams were cut straight or slit. */
    top: MeshTopology;
    pieces: PaperPiece[];
    /** Each triangle of `top`'s triangle in the input mesh. */
    parent: Int32Array;
}
/** @internal */
export interface PaperPieceOptions {
    gap: number;
    /** The kinds of surface a piece may be. */
    kinds?: readonly Developable['kind'][];
    /** Per half-edge (three per triangle) of the input mesh, a factor on the cost of a seam there; 1 by default. */
    seamCost?: Float64Array;
}
/**
 * Split `top` into paper pieces within `opts.gap`. `sharp` holds the
 * regions charts never cross (split at sharp and open edges).
 * @internal
 */
export declare function paperPieces(top0: MeshTopology, sharp: Regions, opts: PaperPieceOptions): PaperPieces;
