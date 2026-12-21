import type { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { type MeshTopology } from './paperMesh';
import type { PaperPiece } from './paperParts';
import type { V3 } from '../stlMath';
/**
 * How far one piece stands from the mesh: `fromMesh`, the largest distance
 * from a point of its triangles to the sheet; `fromSheet`, from a point of
 * its faces to the mesh.
 * @internal
 */
export interface PieceDistances {
    fromMesh: number;
    fromSheet: number;
}
/**
 * How far the whole sheet stands from the mesh. `fromMesh` and
 * `fromSheet` as for a piece, over all of them; `outline`, the largest
 * distance between the sheet's open edges and the open edges of the part
 * of the mesh the pieces stand for, either way; `seam`, the largest
 * distance between the two sides of a glued seam. `margin`: each value is
 * never under what it measures, and at most this much over it.
 * @internal
 */
export interface SheetDistances extends PieceDistances {
    outline: number;
    seam: number;
    margin: number;
}
/**
 * Measure the sheet `mesh` (welded from `pieces`, its face ids mapped to
 * pieces by `partOf`) against the triangles of `top` the pieces stand for.
 * @internal
 */
export declare function measureSheet(top: MeshTopology, pieces: readonly PaperPiece[], mesh: HalfEdgeMesh, partOf: ReadonlyMap<string, number>, drawnFlat: ReadonlySet<number>, margin: number): {
    pieces: PieceDistances[];
    sheet: SheetDistances;
    openEdgeDistance: (p: V3) => number;
};
/**
 * One piece left off, as the fit reports it: the input triangles it holds,
 * its outline loops on the mesh, and whether leaving it off opens a hole
 * the mesh does not have: its run of left-off pieces touches none of the
 * mesh's open edges, and the sheet has an open edge beside it (where the
 * pieces on either side of a narrow one meet across it, it has none).
 * @internal
 */
export interface LeftOffPiece {
    triangles: number[];
    outline: V3[][];
    opensHole: boolean;
}
/**
 * The pieces left off, and whether leaving them off splits the sheet: the
 * kept triangles fall into more parts, joined along sides, than the whole
 * mesh does.
 * @internal
 */
export declare function leftOffReport(top: MeshTopology, parent: Int32Array, kept: readonly PaperPiece[], off: readonly PaperPiece[], openEdgeDistance: (p: V3) => number, near: number): {
    pieces: LeftOffPiece[];
    splitsSheet: boolean;
};
