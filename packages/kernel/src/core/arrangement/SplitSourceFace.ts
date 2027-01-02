/**
 * The face a cell the arrangement created was cut from, so the reconcile
 * can give a split face's new parts its tags and hidden flag (ADR-128 D2;
 * Hide and Show), as `rebuildFaceRegion` does for the parts it makes.
 */
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { cellContains, interiorPoint, type Arrangement2D, type ArrangementStructure, type Cell, type CellDiff } from './Arrangement2D';
import { faceLineageListening, noteFaceMerged, noteFaceSplit, noteHalfEdgeMerged, noteHalfEdgeSplit } from '../half-edge/FaceLineage';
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
 * Plan 080 P3: the face a cell the arrangement created by joining cells
 * keeps: the face of the largest before-cell that did not survive and
 * whose interior point the new cell holds (ADR-080 D4: matched by
 * interior points, then the larger one). An erase or a merge of the line
 * between two faces so keeps one of their ids, as the mesh's own merge
 * does, rather than minting a third. `null` when no such cell had a face.
 * @internal
 */
export function joinedFace(
    before: ArrangementStructure,
    cellFace: ReadonlyMap<string, Face | null>,
    cell: Cell,
    diff: CellDiff,
): Face | null {
    const survived = new Set(diff.survived.map((s) => s.before.id));
    let best: { area: number; face: Face } | null = null;
    for (const r of before.cells) {
        const face = cellFace.get(r.cell.id);
        if (!face || survived.has(r.cell.id)) continue;
        const rep = interiorPoint(r.cell);
        if (!rep || !cellContains(cell, rep)) continue;
        if (!best || r.cell.area > best.area) best = { area: r.cell.area, face };
    }
    return best?.face ?? null;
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

/**
 * The faces after-cells keep, by after-cell id. By default each cell diff
 * survivor keeps its before-cell's face. With `largest` (the after
 * structure's void cells; `Adoption.keepLargestPiece`), a cell whose
 * geometry did not change keeps its face first, and each other
 * before-cell's face goes to the largest non-void after-cell whose
 * interior point it holds; the after-cell `first`, when given, goes
 * before any larger one (`Adoption.keepPiece`).
 * @internal
 */
export function keptFaces(
    before: ArrangementStructure,
    cellFace: ReadonlyMap<string, Face | null>,
    after: ArrangementStructure,
    diff: CellDiff,
    largest: ReadonlySet<string> | null,
    first?: string,
): Map<string, Face> {
    const out = new Map<string, Face>();
    const given = new Set<string>();
    for (const s of diff.survived) {
        const face = cellFace.get(s.before.id);
        if (face && (!largest || !s.changed)) { out.set(s.after.id, face); given.add(s.before.id); }
    }
    if (!largest) return out;
    for (const r of before.cells) {
        const face = cellFace.get(r.cell.id);
        if (!face || given.has(r.cell.id)) continue;
        let best: Cell | null = null;
        for (const a of after.cells) {
            if (out.has(a.cell.id) || largest.has(a.cell.id)) continue;
            const rep = interiorPoint(a.cell);
            if (!rep || !cellContains(r.cell, rep)) continue;
            if (a.cell.id === first) { best = a.cell; break; }
            if (!best || a.cell.area > best.area) best = a.cell;
        }
        if (best) out.set(best.id, face);
    }
    return out;
}

/**
 * The half-edge of each fragment before the reconcile deletes the dead
 * ones, for {@link noteFragmentLineage}; `null` when no edit listens.
 * @internal
 */
export function fragmentsHad(fragToHe: ReadonlyMap<number, HalfEdge>): Map<number, HalfEdge> | null {
    return faceLineageListening() ? new Map(fragToHe) : null;
}

/**
 * The edge a new fragment became in the mesh (`h1`, and its twin) says what
 * it came from: a piece of one edge the model had is `split` from it, an
 * edge healed over two or more is `merged` from them. `had` is the
 * fragments' half-edges before the reconcile deleted the dead ones; a
 * fragment made and then cut or healed in the same edit is followed back
 * to the ones the model had.
 * @internal
 */
export function noteFragmentLineage(arr: Arrangement2D, had: ReadonlyMap<number, HalfEdge>, frag: number, h1: HalfEdge): void {
    const sources: HalfEdge[] = [];
    const seen = new Set<number>();
    const walk = (id: number, sign: number): void => {
        for (const s of arr.sourcesOf(id)) {
            const at = Math.abs(s), way = Math.sign(s) * sign;
            if (seen.has(at)) continue;
            seen.add(at);
            const he = had.get(at);
            if (he) sources.push(way > 0 ? he : he.twin!);
            else walk(at, way);
        }
    };
    walk(frag, 1);
    for (const he of sources) {
        if (sources.length === 1) {
            noteHalfEdgeSplit(h1, he);
            noteHalfEdgeSplit(h1.twin!, he.twin!);
        } else {
            noteHalfEdgeMerged(he, h1);
            noteHalfEdgeMerged(he.twin!, h1.twin!);
        }
    }
}
