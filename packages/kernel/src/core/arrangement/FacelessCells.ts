/**
 * The cells of a sketch plane that have no face: a loop whose face was
 * erased. A draw or an erase elsewhere on the plane leaves them open; one
 * that divides such a cell, or joins it to another, makes faces of the
 * parts, as a line drawn across an opening does; so does a line drawn along
 * the cell's own edge, which draws the loop again.
 * @internal
 */
import { cellContains, interiorPoint, parityInside, type ArrangementStructure, type Cell, type CellDiff } from './Arrangement2D';
import { dartKey, reverseDartKey } from './DartCycle';

/**
 * The after-cells that stay open: each is one of the cells `faceless`
 * before the change, whole, with no edge the change drew (`drawn`, by
 * fragment). Islands drawn inside it do not divide it.
 * @internal
 */
export function cellsLeftOpen(
    before: ArrangementStructure, after: ArrangementStructure, diff: CellDiff, faceless: ReadonlySet<string>,
    drawn: ReadonlySet<number>,
): Set<string> {
    const open = new Set<string>();
    if (faceless.size === 0) return open;
    const whole = (a: Cell, b: Cell, others: readonly { cell: Cell }[]): boolean => others.every(({ cell }) => {
        if (cell.id === a.id) return true;
        const p = interiorPoint(cell);
        return !p || !cellContains(b, p) || a.holes.some((h) => parityInside(p, h));
    });
    const redrawn = new Set(drawn.size === 0 ? [] : after.cells.filter((r) => {
        const cyc = after.cycles[r.outerCycle];
        const keys = new Set(cyc.map(dartKey));
        return cyc.some((d) => drawn.has(d.frag) && !keys.has(reverseDartKey(d))); // (a line ending inside is on both sides)
    }).map((r) => r.cell.id));
    for (const s of diff.survived) {
        if (!faceless.has(s.before.id) || redrawn.has(s.after.id)) continue;
        // Not divided, and nothing beside it joined to it.
        if (!s.changed || (whole(s.after, s.before, after.cells) && whole(s.before, s.after, before.cells))) open.add(s.after.id);
    }
    return open;
}
