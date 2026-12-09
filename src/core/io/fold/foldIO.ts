/**
 * ADR-123 phase 4 — reading and writing a `.fold` with no host: the text
 * of a file built into a kernel mesh, and a mesh's sheet written as FOLD
 * text. The FOLD package (`src/kernel-fold`, `foldApi.ts`) calls these; a
 * host places what is built itself.
 * @internal
 */

import type { IGeometryKernel } from '../../IGeometryKernel';
import { kernelQuery } from '../../half-edge/KernelQuery';
import { storedFoldSteps } from '../../folding/FoldSequence';
import type { FoldSheet } from '../../folding/FoldSheet';
import { FOLD_REFUSALS, largestPanel } from '../../folding/planFold';
import { curvedSheetPattern, foldedCreaseAmong } from '../../verbs/curvedFoldVerb';
import { buildDefinitions } from '../generated-import/buildFromImportIR';
import { buildLedger } from '../generated-import/buildLedger';
import type { ImportIR } from '../generated-import/ImportIR';
import type { LedgerEntry } from '../generated-import/ledger';
import { runOracle } from '../generated-import/oracle';
import { FoldReadError, foldToImportIR, sheetToFold, type FoldUnits } from './FoldFile';

/**
 * Faces that may fail a per-face check (bent, crossed) before the file is
 * refused, as for a `.3dm`.
 * @internal
 */
export const FOLD_MAX_BAD_FACE_FRACTION = 0.01;

/**
 * Read, check and build a FOLD file's text: the import IR, what was built
 * of it (one definition, its mesh in meters), and the ledger; or why
 * nothing was built.
 * @internal
 */
export function buildFold(text: string, label: string) {
    let ir: ImportIR;
    try {
        ir = foldToImportIR(text, label);
    } catch (err) {
        if (err instanceof FoldReadError) return { ok: false as const, code: 'unreadable' as const, why: err.message, ledger: [] as LedgerEntry[] };
        throw err;
    }
    const oracle = runOracle(ir, { maxBadFaceFraction: FOLD_MAX_BAD_FACE_FRACTION });
    if (!oracle.pass) {
        const why = oracle.checks.filter((c) => c.status === 'fail').map((c) => c.detail).join('; ');
        return { ok: false as const, code: 'rejected' as const, why: `what was read did not pass its checks (${why})`, ledger: [] as LedgerEntry[] };
    }
    const bad = oracle.badFaces;
    const kept: ImportIR = bad?.size
        ? { ...ir, definitions: ir.definitions.map((d) => ({ ...d, faces: d.faces.filter((_, k) => !bad.has(`${d.id}#${k}`)) })) }
        : ir;
    const built = buildDefinitions(kept, { allowOpen: true, keepSourceFaces: true });
    const ledger = buildLedger(kept, oracle, built);
    if (bad?.size) ledger.push({ stage: 'oracle', effect: 'lost', subject: 'faces', count: bad.size, reversible: 'from-source',
        detail: 'Were bent, crossed themselves or repeated a corner, and were left out.' });
    if (!built.some((b) => b.status === 'built')) {
        const refused = built[0];
        return { ok: false as const, code: 'rejected' as const, why: refused?.detail ?? refused?.reason ?? 'nothing could be built', ledger };
    }
    return { ok: true as const, ir: kept, built, ledger };
}

/**
 * The FOLD text for the faces of `geometry` in `selection` (all its faces
 * when none is selected), or the sentence saying why they are not a sheet.
 * Its stored fold steps (origami lane O1c) go in as frames; when an edit
 * has lost them, the sheet is written as it is and `note` says so.
 * @internal
 */
export function foldTextFor(
    geometry: IGeometryKernel | null | undefined,
    selection: ReadonlySet<string>,
    options: { units?: FoldUnits | null; title?: string; creator?: string },
): { ok: true; text: string; note?: string; curved?: boolean } | { ok: false; message: string } {
    const q = geometry ? kernelQuery(geometry) : null;
    if (!q) return { ok: false, message: FOLD_REFUSALS.empty };
    const selected = [...selection].filter((id) => q.kindOf(id) === 'face');
    const faceIds = selected.length ? selected : q.faceIds();
    const read = storedFoldSteps(q, faceIds);
    // ADR-123 D10 (slice C4): a sheet of two faces joined by a curved
    // crease is written with straight edges, and the note says how; a
    // folded one (C4b) is written laid flat from the state it keeps.
    if (!read.ok && geometry && (read.reason === 'curved-edge' || foldedCreaseAmong(geometry, faceIds))) {
        const pattern = curvedSheetPattern(geometry, faceIds);
        if (pattern.ok) {
            const r = foldTextFor(pattern.mesh, new Set(), options);
            return r.ok ? { ...r, note: curvedCreaseNote(pattern.pieces), curved: true } : r;
        }
    }
    if (!read.ok && read.reason !== 'steps-lost') return { ok: false, message: FOLD_REFUSALS[read.reason] };
    const { sheet } = read as { sheet: FoldSheet };
    // FOLD's edges are straight: a curved side (origami lane O1b) has no
    // way into the file.
    if (sheet.panelCurvedEdges.some((e) => e.length > 0)) return { ok: false, message: FOLD_CURVED_SIDE };
    const steps = read.ok && read.steps.length ? read.steps : undefined;
    const doc = sheetToFold(sheet, {
        ground: largestPanel(q, sheet), units: options.units, title: options.title, creator: options.creator, ...(steps ? { steps } : {}),
    });
    const text = `${JSON.stringify(doc, null, 1)}\n`;
    return read.ok ? { ok: true, text } : { ok: true, text, note: read.message };
}

/**
 * What the note says of a curved crease written in `pieces` straight pieces.
 * @internal
 */
export function curvedCreaseNote(pieces: number): string {
    return `A FOLD file has straight edges only: the curved crease is written as ${pieces} straight pieces, with a flat crease along each ruling between them.`;
}

/**
 * Why a sheet with a curved side is not written.
 * @internal
 */
export const FOLD_CURVED_SIDE = 'A FOLD file has straight edges only; this sheet has a curved side.';
