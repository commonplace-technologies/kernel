/**
 * A shape drawn inside an opening: whether the new cell it makes gets a
 * face. Apart from `FacelessCells.ts`, which the sync itself imports.
 * @internal
 */
import { interiorPoint, parityInside, type ArrangementStructure, type Cell } from './Arrangement2D';
import { dartHalfEdge, type Adoption } from './ArrangementSync';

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
