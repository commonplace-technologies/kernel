/**
 * The cells of a sketch plane that have no face: a loop whose face was
 * erased. A draw or an erase elsewhere on the plane leaves them open; one
 * that divides such a cell, or joins it to another, makes faces of the
 * parts, as a line drawn across an opening does; so does a line drawn along
 * the cell's own edge, which draws the loop again.
 * @internal
 */
import { cellContains, interiorPoint, parityInside, type ArrangementStructure, type Cell, type CellDiff } from './Arrangement2D';
import { dartHalfEdge, type Adoption } from './ArrangementSync';
import { dartKey, reverseDartKey } from './DartCycle';

/**
 * The after-cells that stay open: each is one of the cells `faceless`
 * before the change, whole, with no edge the change drew (`drawn`, by
 * fragment). Islands drawn inside it do not divide it.
 * @internal
 */
export function cellsLeftOpen(
    after: ArrangementStructure, diff: CellDiff, faceless: ReadonlySet<string>,
    drawn: ReadonlySet<number>,
): Set<string> {
    const open = new Set<string>();
    if (faceless.size === 0) return open;
    const whole = (a: Cell, b: Cell, others: readonly Cell[]): boolean => others.every((cell) => {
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
        // Not divided (a part would be a new cell), and nothing beside it joined to it (that cell would be gone).
        if (!s.changed || (whole(s.after, s.before, diff.created) && whole(s.before, s.after, diff.killed))) open.add(s.after.id);
    }
    return open;
}

/**
 * Is the new cell `cell` a shape drawn inside an opening: a cell with no
 * face whose edges no face has on its side (not the mouth of a hole through
 * a solid, nor the footprint of one)? It gets a face, as it would anywhere
 * else in the plane. Not where it has an edge of the opening: that divides it.
 * @internal
 */
export function drawnInOpening(
    ctx: Adoption, after: ArrangementStructure, cell: Cell, container: ArrangementStructure['cells'][number],
): boolean {
    const p = interiorPoint(container.cell);
    // The empty cells it lies in: `container`, and any that have `container` in a hole.
    const round = p ? ctx.beforeStructure.cells.filter((r) => ctx.voidCellIds.has(r.cell.id) && r.cell.holes.some((h) => parityInside(p, h))) : [];
    const rim = new Set<number>();
    for (const r of [container, ...round]) for (const c of [r.outerCycle, ...r.holeCycles]) {
        for (const d of ctx.beforeStructure.cycles[c]) {
            const he = ctx.fragToHe.get(d.frag);
            if (!he || dartHalfEdge(ctx.fragToHe, d).face !== null) return false;
            if (he.face !== null || he.twin!.face !== null) rim.add(d.frag);
        }
    }
    const rec = after.cells.find((r) => r.cell.id === cell.id);
    return rec !== undefined && after.cycles[rec.outerCycle].every((d) => !rim.has(d.frag));
}
