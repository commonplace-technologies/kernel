/**
 * Plan 202 K7, §6 rule 5: the stated loss
 * when an edit other than Fold breaks a folded sheet. A Move, Rotate or
 * Scale of part of a sheet the Fold verb folded (ADR-100 auto-fold
 * included) can leave every panel flat and `constructed` while its sides
 * change length, so the object no longer folds from the sheet it was.
 *
 * The reference is taken before the edit ({@link watchFoldedSheets}:
 * each folded sheet the edit touches, as it stands), and the edit's
 * result is checked against it ({@link sheetLossAfter}). A sheet moved
 * whole, turned or mirrored keeps it; the faces keep their own
 * certificates either way. A sheet is folded when its creases carry fold
 * steps (`HalfEdge.foldSteps`); a sheet never folded
 * has no reference to lose.
 *
 * @module
 */
import { kernelQuery, type KernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet } from './FoldSheet';
import { checkSheetIsometry, sheetReferenceOf, SHEET_ISOMETRY_LOSS, type SheetReference } from './SheetIsometry';

/**
 * The folded sheets an edit moving `vertexIds` touches, each as its
 * reference before the edit.
 * @internal
 */
export function watchFoldedSheets(q: KernelQuery, vertexIds: Iterable<string>): SheetReference[] {
    const seen = new Set<string>();
    const out: SheetReference[] = [];
    for (const v of vertexIds) {
        const body = q.bodyOf(v);
        if (!body || body.closed || body.faceIds.length < 2) continue;
        const key = body.faceIds[0];
        if (seen.has(key)) continue;
        seen.add(key);
        if (!body.edgeIds.some((e) => (q.edge(e)?.foldSteps?.length ?? 0) > 0)) continue;
        const read = readFoldSheet(q, body.faceIds);
        if (read.ok) out.push(sheetReferenceOf(read.sheet));
    }
    return out;
}

/**
 * What the person is told after an edit, when it broke a folded sheet it
 * touched: `null` when every one still folds from its sheet (or can no
 * longer be read as one, which the edit's own refusals report).
 * @internal
 */
export function sheetLossAfter(refs: readonly SheetReference[], q: KernelQuery): string | null {
    let lost = 0;
    for (const ref of refs) if (checkSheetIsometry(ref, q).status === 'lost') lost++;
    if (lost === 0) return null;
    const what = lost === 1 ? 'The folded sheet' : `${lost} folded sheets`;
    return `${what} ${lost === 1 ? 'was' : 'were'} stretched: ${lost === 1 ? 'it' : 'they'} ${SHEET_ISOMETRY_LOSS}.`;
}

/**
 * {@link watchFoldedSheets} on a mesh, for a verb about to edit it: the
 * check to run after the edit, or `null` when it touches no folded sheet.
 * @internal
 */
export function watchSheetsOf(mesh: unknown, vertexIds: Iterable<string>): (() => string | null) | null {
    const q = kernelQuery(mesh);
    if (!q) return null;
    const refs = watchFoldedSheets(q, vertexIds);
    return refs.length ? () => sheetLossAfter(refs, q) : null;
}

/**
 * The kernel's read side, for a caller that loads this module lazily and
 * keeps the query code off its own chunk (the gizmo, host code).
 * @internal
 */
export { kernelQuery as sheetQueryOf };
