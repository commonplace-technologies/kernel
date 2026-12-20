/**
 * The face a cell the arrangement created was cut from, so the reconcile
 * can give a split face's new parts its tags and hidden flag (ADR-128 D2;
 * Hide and Show), as `rebuildFaceRegion` does for the parts it makes.
 */
import type { Face } from '../half-edge/HalfEdgeMesh';
import { cellContains, interiorPoint, type ArrangementStructure, type Cell } from './Arrangement2D';
import { faceLineageListening, noteFaceMerged, noteFaceSplit } from '../half-edge/FaceLineage';
import { joinedFaceSource } from '../half-edge/FaceSource';

/**
 * The before-cell holding the created cell's interior point, when that
 * cell had a face. Cells are disjoint (holes excluded), so at most one
 * holds it. A line across a face keeps one part on the old face (the cell
 * diff's survivor) and makes the others new. `null` for a cell that closed
 * over empty plane or a void.
 * @internal
 */
export function splitSourceFace(
    before: ArrangementStructure,
    cellFace: ReadonlyMap<string, Face | null>,
    cell: Cell,
): Face | null {
    const rep = interiorPoint(cell);
    if (!rep) return null;
    const from = before.cells.find((r) => cellContains(r.cell, rep));
    return from ? cellFace.get(from.cell.id) ?? null : null;
}

/**
 * Say where the reconcile's faces came from (`FaceLineage.ts`), while
 * someone listens: each new face is a piece of the before-cell's face
 * holding its interior point, and each face it deletes merged into the
 * face of the after-cell holding its before-cell's interior point (a line
 * erased between two faces). A cell over empty plane or a void has no
 * note. A deleted face's source (`FaceSource.ts`) joins the face it
 * merged into, whether or not anyone listens.
 * @internal
 */
export function noteArrangementLineage(
    before: ArrangementStructure,
    cellFace: ReadonlyMap<string, Face | null>,
    assignments: ReadonlyArray<{ rec: { cell: Cell }; face: Face; isNew: boolean }>,
    deletedFaceIds: readonly string[],
): void {
    const listening = faceLineageListening();
    const fromOf = (faceId: string) => before.cells.find((r) => cellFace.get(r.cell.id)?.id === faceId);
    const sourced = deletedFaceIds.some((id) => { const r = fromOf(id); return r ? cellFace.get(r.cell.id)?.source !== undefined : false; });
    if (!listening && !sourced) return;
    if (listening) {
        for (const a of assignments) {
            const source = a.isNew ? splitSourceFace(before, cellFace, a.rec.cell) : null;
            if (source) noteFaceSplit(a.face, source);
        }
    }
    for (const faceId of deletedFaceIds) {
        const from = fromOf(faceId);
        const rep = from ? interiorPoint(from.cell) : null;
        const into = rep ? assignments.find((a) => cellContains(a.rec.cell, rep))?.face : undefined;
        if (!into || !from) continue;
        if (listening) noteFaceMerged({ id: faceId }, into);
        const source = joinedFaceSource(into.source, cellFace.get(from.cell.id)?.source);
        if (source !== into.source) into.source = source;
    }
}
