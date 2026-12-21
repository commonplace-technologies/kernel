import type { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { type TriMesh } from './paperMesh';
import type { Developable } from './paperSurface';
import { type LeftOffPiece, type PieceDistances, type SheetDistances } from './paperReport';
/** @internal */
export interface PaperFitSettings {
    gap: number;
    sharpAngle: number;
    kinds: readonly Developable['kind'][];
    seamCost?: Float64Array;
    /** Which pieces are left off the sheet: those narrower than the gap (the default), or none. */
    leaveOff?: 'narrow' | 'nothing';
}
/**
 * One piece of the sheet as the fit reports it.
 * @internal
 */
export interface PaperFitPieceReport {
    surface: Developable;
    triangles: number[];
    /** The larger of `distances`' two. */
    largestDistance: number;
    distances: PieceDistances;
    /** Why the piece is drawn as its triangles, flat; absent when it is one face (or strips of one surface). */
    asTriangles?: string;
}
/**
 * `leftOff`, when a piece was narrower than the gap and left off the
 * sheet: the input triangles in the pieces left off (a triangle a seam
 * split with a kept piece included), those pieces' share of the mesh's
 * area, each piece with its outline, and whether leaving them off split
 * the sheet.
 * @internal
 */
export type PaperFitRun = {
    ok: true;
    mesh: HalfEdgeMesh;
    pieces: PaperFitPieceReport[];
    faces: number;
    largestDistance: number;
    distances: SheetDistances;
    leftOff?: {
        triangles: number[];
        area: number;
        pieces: LeftOffPiece[];
        splitsSheet: boolean;
    };
} | {
    ok: false;
    code: 'invalid-mesh' | 'failed';
    message: string;
};
/**
 * Fit at each share of the gap in turn (`FIT_SHARES`) and keep the first
 * sheet whose measured `largestDistance` is within the gap; if none is,
 * the nearest one tried (fitting stops once a smaller share stands no
 * nearer), whose distances say by how much.
 * @internal
 */
export declare function runPaperFit(input: TriMesh, settings: PaperFitSettings): PaperFitRun;
