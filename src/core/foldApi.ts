/**
 * The FOLD package's 0.1 surface: the names the package exports, declared
 * here under the names it gives them. It reads a FOLD file (`.fold`, the
 * JSON format origami software exchanges crease patterns and folded
 * states in; Demaine, Ku and Lang, https://github.com/edemaine/fold) into
 * a kernel sheet, and writes a kernel sheet as one. The sheet is the
 * kernel package's `HalfEdgeMesh`. The host's own import and export do not
 * load this file.
 */
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import type { LedgerEntry } from './io/generated-import/ledger';
import type { FoldUnits as FoldUnitsImpl } from './io/fold/FoldFile';
import { buildFold, foldTextFor } from './io/fold/foldIO';

/**
 * A length unit a sheet is written in. FOLD has no foot: a sheet written
 * in feet is written in inches.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldUnits = FoldUnitsImpl;

/**
 * What `readFold` read: the sheet (`mesh`, in meters; each face of the
 * file a face, its mountain and valley creases marked, its fold sequence
 * stored on the creases so Fold can take the sheet to each step), the
 * file's title, and how many fold steps it holds. Or why nothing was
 * built (`code`, `message`). `ledger` says in sentences what was kept,
 * changed, assumed (a file with no length unit is scaled to 200 mm across)
 * and left out. `vertexIds[i]` is the mesh vertex the file's vertex `i`
 * became (null for a vertex no face or crease uses), and `stepFrames[k]`
 * the file frame step `k + 1` of the fold sequence came from (0 the key
 * frame, when the file's key frame is a folded state: the sheet then comes
 * in laid flat, and that state is its first step).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldReadResult =
    | { ok: true; mesh: HalfEdgeMesh; title: string; foldSteps: number; vertexIds: (string | null)[]; stepFrames: number[]; ledger: LedgerEntry[] }
    | { ok: false; code: 'unreadable' | 'rejected'; message: string; ledger: LedgerEntry[] };

/**
 * Read a FOLD file (spec 1.1 and earlier) into a kernel sheet. The file's
 * key frame is the sheet, laid flat: a key frame that is a folded state
 * comes in as the crease pattern a frame gives, or as its faces developed
 * into the plane, and the folded state is the first step of its fold
 * sequence. Each further frame of the sheet's mesh that states its fold
 * angles, or its folded coordinates to read them from, is a step. A file
 * of edges alone has its faces traced from them, split where they cross.
 * A cut (marked `C`, or made by doubling vertices) stays cut; layer
 * orders and other frames are counted, not read.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function readFold(file: string | Uint8Array, options: { name?: string } = {}): FoldReadResult {
    const text = typeof file === 'string' ? file : new TextDecoder().decode(file);
    const r = buildFold(text, options.name ?? 'FOLD sheet');
    if (!r.ok) return { ok: false, code: r.code, message: r.why, ledger: r.ledger };
    const built = r.built.find((b) => b.status === 'built' && b.mesh);
    const definition = r.ir.definitions[0];
    if (!built?.mesh) return { ok: false, code: 'rejected', message: 'nothing could be built', ledger: r.ledger };
    return { ok: true, mesh: built.mesh, title: definition.name ?? options.name ?? 'FOLD sheet', foldSteps: r.stepFrames.length, vertexIds: r.vertexIds, stepFrames: r.stepFrames, ledger: r.ledger };
}

/**
 * How `writeFold` writes: the faces to write (every face of the mesh by
 * default), the unit lengths are written in (meters by default), and the
 * file's title and creator.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FoldWriteOptions {
    faceIds?: readonly string[];
    units?: FoldUnits;
    title?: string;
    creator?: string;
}

/**
 * What `writeFold` wrote: the file's text, and a `note` when something
 * could not go in as it is (a curved crease written as straight pieces, a
 * fold sequence an edit has lost). Or why the faces are not a sheet FOLD
 * can hold (`message`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldWriteResult = { ok: true; text: string; note?: string } | { ok: false; message: string };

/**
 * Write a kernel sheet as a FOLD file: the crease pattern laid flat in
 * the top-level frame (each mountain and valley crease at the angle its
 * mark asks for), then the sheet's stored fold sequence as further
 * frames, or, when the sheet is folded and has none, its folded state.
 * A sheet with a curved side is refused; a curved crease is written as
 * straight pieces and the note says so.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function writeFold(mesh: HalfEdgeMesh, options: FoldWriteOptions = {}): FoldWriteResult {
    const r = foldTextFor(mesh, new Set(options.faceIds ?? []), {
        units: options.units ?? 'm', title: options.title, creator: options.creator,
    });
    if (!r.ok) return r;
    return r.note ? { ok: true, text: r.text, note: r.note } : { ok: true, text: r.text };
}
