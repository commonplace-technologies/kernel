/**
 * The face a cell the arrangement created was cut from, so the reconcile
 * can give a split face's new parts its tags and hidden flag (ADR-128 D2;
 * Hide and Show), as `rebuildFaceRegion` does for the parts it makes.
 */
import type { Face } from '../half-edge/HalfEdgeMesh';
import { cellContains, interiorPoint, type ArrangementStructure, type Cell } from './Arrangement2D';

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
