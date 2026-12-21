import type { PaperPiece } from './paperParts';
import { type MeshTopology } from './paperMesh';
import { type V3 } from '../stlMath';
/** @internal */
export interface WeldOptions {
    /** The glued seams' gap: how far apart two parts' sides may run, in the output's unit. */
    gap: number;
    /** Output units per model unit. */
    scale: number;
    /** How far a thinned outline may stand from the corners it drops, model units; 0 keeps every corner. */
    thin: number;
}
/** @internal */
export interface WeldResult {
    /** The sheet as a kernel mesh document. */
    doc: {
        format: string;
        formatVersion: string;
        mesh: {
            vertices: object[];
            halfEdges: object[];
            faces: object[];
        };
    };
    faces: number;
    /** Parts drawn as their mesh triangles, flat, with the reason each is not one face. */
    facets: Map<number, string>;
    /** Sides with no partner: the mesh's open edges, and the sides beside a piece left off. */
    boundary: number;
    /** Largest distance from a corner to a surface that meets there, model units. */
    cornerResidual: number;
    /** Face id → part index. */
    partOf: Map<string, number>;
    /** Each mesh corner's place on the sheet, model units. */
    positions: Map<number, V3>;
}
/**
 * Weld paper pieces into one sheet: a kernel mesh document whose faces are
 * the pieces on their surfaces and whose seams are glued (ADR-308). A
 * piece's holes are its face's inner loops. A piece that cannot be one face
 * (it wraps round its axis, or a hole crosses its outline on its surface) is
 * drawn as its mesh triangles, flat, glued to its neighbors like any other
 * part.
 * @internal
 */
export declare function weld(top: MeshTopology, parts: PaperPiece[], opts: WeldOptions, given?: ReadonlyMap<number, string>): WeldResult;
