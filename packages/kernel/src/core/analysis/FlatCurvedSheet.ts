/**
 * ADR-123 O7 C4b — Flat Pattern's seam to a folded curved sheet's kept
 * flat state. A sheet folded along a curved crease is ruled strips; read
 * as they are, its net draws every strip boundary as a fold of nearly
 * nothing. The verb that keeps the flat state (`curvedFoldVerb`, outside
 * the kernel package) registers here how to lay such a sheet flat in a
 * copy of its mesh, and `unwrapNet` unwraps that copy's two panels and
 * the drawn crease instead. With nothing registered (the kernel package
 * on its own) a folded sheet is read as its strips.
 * @internal
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';

/**
 * A folded curved sheet laid flat in a copy of its mesh: the copy, its
 * two flat faces (the held side first), every strip of the folded sheet,
 * for each flat face the strip on its side that stands for it, and the
 * fold it has (degrees from flat, positive a mountain).
 * @internal
 */
export interface FlatCurvedSheet {
    mesh: HalfEdgeMesh;
    degrees: number;
    faceIds: [string, string];
    stripFaceIds: string[];
    stripOf: Map<string, string>;
}

/** @internal */
export type CurvedSheetFlattener = (mesh: HalfEdgeMesh, faceIds: readonly string[]) => FlatCurvedSheet[];

let flattener: CurvedSheetFlattener | null = null;

/**
 * Register how a folded curved sheet among some faces is laid flat.
 * @internal
 */
export function setCurvedSheetFlattener(f: CurvedSheetFlattener | null): void {
    flattener = f;
}

/**
 * Every folded curved sheet whose strips are all among `faceIds`, laid
 * flat; none when nothing is registered.
 * @internal
 */
export function flatCurvedSheets(mesh: HalfEdgeMesh, faceIds: readonly string[]): FlatCurvedSheet[] {
    return flattener ? flattener(mesh, faceIds) : [];
}
