/**
 * The FOLD package's 0.1 surface: the names the package exports, declared
 * here under the names it gives them. It reads a FOLD file (`.fold`, the
 * JSON format origami software exchanges crease patterns and folded
 * states in; Demaine, Ku and Lang, https://github.com/edemaine/fold) into
 * a kernel sheet, and writes a kernel sheet as one. The sheet is the
 * kernel package's `HalfEdgeMesh`. The host's own import and export do not
 * load this file.
 */
import type { HalfEdgeMesh, Model } from '@commonplace-technologies/kernel/step-support';
import { meshOf, modelOf } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import type { LengthUnit } from '@commonplace-technologies/kernel/step-support';
import { buildFold, foldTextFor } from './io/fold/foldIO';
import { ReadTicker, type ReadProgress, type ReadSignal } from '@commonplace-technologies/kernel/step-support';
import { foldWriteLedger } from '@commonplace-technologies/kernel/step-support';
import type { Refusal } from '@commonplace-technologies/kernel/step-support';
import { refusalFields } from '@commonplace-technologies/kernel/step-support';
import { withDeprecatedNames } from '@commonplace-technologies/kernel/step-support';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';

/**
 * The old name of `LengthUnit` here.
 *
 * @deprecated Use `LengthUnit`; this name goes in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldUnits = LengthUnit;

/**
 * What `readFold` read: the sheet (`model`, in meters; each face of the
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
    | {
          /** The file was read. */
          readonly ok: true;
          /** The sheet, in meters. */
          readonly model: Model;
          /**
           * The sheet's mesh.
           * @deprecated Read `model`; this field goes in 0.3.0.
           */
          readonly mesh: HalfEdgeMesh;
          /** The file's title. */
          readonly title: string;
          /** How many fold steps the sheet carries; `stepFrames` names the frame each came from. */
          readonly foldStepCount: number;
          /** The earlier name of `foldStepCount`, kept until 0.2.0. @deprecated Use `foldStepCount`. */
          readonly foldSteps: number;
          /** The mesh vertex each of the file's vertices became, by index; `null` for one no face or crease uses. */
          readonly vertexIds: readonly (string | null)[];
          /** The file frame each fold step came from, by step. */
          readonly stepFrames: readonly number[];
          /** What was kept, changed, assumed and left out, in sentences. */
          readonly ledger: readonly LedgerEntry[];
      }
    | {
          ok: false;
          /** Why: its code and the sentence a host may show. */
          readonly error: Refusal<'unreadable' | 'rejected'>;
          /** The same code as `error.code`. @deprecated Read `error.code`; this field goes in 0.2.0. */
          readonly code: 'unreadable' | 'rejected';
          /** The same sentence as `error.message`. @deprecated Read `error.message`; this field goes in 0.2.0. */
          readonly message: string;
          /** What was read before the file was refused, in sentences. */
          ledger: LedgerEntry[];
      };

/**
 * Read a FOLD file (spec 1.1 and earlier) into a kernel sheet. The file's
 * key frame is the sheet, laid flat: a key frame that is a folded state
 * comes in as the crease pattern a frame gives, or as its faces developed
 * into the plane, and the folded state is the first step of its fold
 * sequence. Each further frame of the sheet's mesh that states its fold
 * angles, or its folded coordinates to read them from, is a step. A file
 * of edges alone has its faces traced from them, split where they cross.
 * A cut (marked `C`, or made by doubling vertices) stays cut; layer
 * orders and other frames are counted, not read. `signal` stops the
 * read (the promise rejects with its reason) and `onProgress` reports the
 * `parse` and `build` stages.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export async function readFold(file: string | Uint8Array, options: {
    /** The sheet's name when the file states no title. Default `'FOLD sheet'`. */
    readonly name?: string;
    /** Stops the read: the promise rejects with the signal's reason. */
    readonly signal?: ReadSignal;
    /** Called as the read goes, and when it is done. */
    readonly onProgress?: (progress: ReadProgress) => void;
} = {}): Promise<FoldReadResult> {
    const ticker = new ReadTicker(options);
    await ticker.step('parse', 0, 1);
    const text = typeof file === 'string' ? file : new TextDecoder().decode(file);
    ticker.progress('parse', 1, 1);
    await ticker.step('build', 0, 1);
    const r = buildFold(text, options.name ?? 'FOLD sheet');
    ticker.check();
    ticker.progress('build', 1, 1);
    if (!r.ok) return { ok: false, ...refusalFields(r.code, r.why), ledger: r.ledger };
    const built = r.built.find((b) => b.status === 'built' && b.mesh);
    const definition = r.ir.definitions[0];
    if (!built?.mesh) return { ok: false, ...refusalFields('rejected', sentences(say('rejected#nothing-built'))), ledger: r.ledger };
    const read = { ok: true as const, model: modelOf(built.mesh), mesh: built.mesh, title: definition.name ?? options.name ?? 'FOLD sheet', foldStepCount: r.stepFrames.length, vertexIds: r.vertexIds, stepFrames: r.stepFrames, ledger: r.ledger };
    return withDeprecatedNames(read, { foldSteps: 'foldStepCount' });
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
    /** The faces to write. Default: every face of the mesh. */
    readonly faceIds?: readonly string[];
    /** The unit the sheet is written in; meters when left out. FOLD has no foot: feet are written as inches. */
    readonly units?: LengthUnit;
    /** The file's title. Default: none. */
    readonly title?: string;
    /** The program named as the file's creator. Default `'Commonplace kernel'`. */
    readonly creator?: string;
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
export type FoldWriteResult =
    | {
          /** The sheet was written. */
          readonly ok: true;
          /** The file's text. */
          readonly text: string;
          /** What went into the file, and what could not go in as it is. */
          readonly ledger: readonly LedgerEntry[];
          /**
           * What could not go in as it is, in a sentence, when something could not.
           * @deprecated Read `ledger`; this field goes in 0.3.0.
           */
          readonly note?: string;
      }
    | {
          ok: false;
          /** Why: `unwritable`, and the sentence a host may show. */
          readonly error: Refusal<'unwritable'>;
          /** The same sentence as `error.message`. @deprecated Read `error.message`; this field goes in 0.2.0. */
          readonly message: string;
      };

/**
 * Write a kernel sheet as a FOLD file: the crease pattern laid flat in
 * the top-level frame (each mountain and valley crease at the angle its
 * mark asks for), then the sheet's stored fold sequence as further
 * frames, or, when the sheet is folded and has none, its folded state.
 * A sheet with a curved side is refused; a curved crease is written as
 * straight pieces and the note says so.
 *
 * The file depends on the sheet alone, not on the order the mesh keeps
 * it in: a sheet read from a file written here is written again as the
 * same file.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function writeFold(sheet: Model | HalfEdgeMesh, options: FoldWriteOptions = {}): FoldWriteResult {
    const r = foldTextFor(meshOf(sheet), new Set(options.faceIds ?? []), {
        units: options.units ?? 'm', title: options.title, creator: options.creator,
    });
    if (!r.ok) return { ok: false, error: { code: 'unwritable', message: r.message, kind: 'geometry' }, message: r.message };
    const ledger = foldWriteLedger(r.note, options.units ?? 'm');
    return r.note ? { ok: true, text: r.text, ledger, note: r.note } : { ok: true, text: r.text, ledger };
}
