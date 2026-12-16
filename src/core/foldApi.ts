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
import type { LengthUnit } from './kernelShapes';
import { buildFold, foldTextFor } from './io/fold/foldIO';
import type { Refusal } from './kernelShapes';
import { refusalFields } from './kernelShapes';
import { withDeprecatedNames } from './deprecatedNames';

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
    | {
        readonly ok: true;
        readonly mesh: HalfEdgeMesh;
        readonly title: string;
        /** How many steps the fold sequence has; `stepFrames` names the frame each came from. */
        readonly foldStepCount: number;
        /** The earlier name of `foldStepCount`, kept until 0.2.0. @deprecated Use `foldStepCount`. */
        readonly foldSteps: number;
        readonly vertexIds: readonly (string | null)[];
        readonly stepFrames: readonly number[];
        readonly ledger: readonly LedgerEntry[];
    }
    | {
          ok: false;
          /** Why: its code and the sentence a host may show. */
          readonly error: Refusal<'unreadable' | 'rejected'>;
          /** @deprecated Read `error.code`; this field goes in 0.2.0. */
          readonly code: 'unreadable' | 'rejected';
          /** @deprecated Read `error.message`; this field goes in 0.2.0. */
          readonly message: string;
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
 * orders and other frames are counted, not read.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function readFold(file: string | Uint8Array, options: { readonly name?: string } = {}): FoldReadResult {
    const text = typeof file === 'string' ? file : new TextDecoder().decode(file);
    const r = buildFold(text, options.name ?? 'FOLD sheet');
    if (!r.ok) return { ok: false, ...refusalFields(r.code, r.why), ledger: r.ledger };
    const built = r.built.find((b) => b.status === 'built' && b.mesh);
    const definition = r.ir.definitions[0];
    if (!built?.mesh) return { ok: false, ...refusalFields('rejected', 'nothing could be built'), ledger: r.ledger };
    const read = { ok: true as const, mesh: built.mesh, title: definition.name ?? options.name ?? 'FOLD sheet', foldStepCount: r.stepFrames.length, vertexIds: r.vertexIds, stepFrames: r.stepFrames, ledger: r.ledger };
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
    readonly faceIds?: readonly string[];
    /** The unit the sheet is written in; meters when left out. FOLD has no foot: feet are written as inches. */
    readonly units?: LengthUnit;
    readonly title?: string;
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
    | { readonly ok: true; readonly text: string; readonly note?: string }
    | {
          ok: false;
          /** Why: `unwritable`, and the sentence a host may show. */
          readonly error: Refusal<'unwritable'>;
          /** @deprecated Read `error.message`; this field goes in 0.2.0. */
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
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function writeFold(mesh: HalfEdgeMesh, options: FoldWriteOptions = {}): FoldWriteResult {
    const r = foldTextFor(mesh, new Set(options.faceIds ?? []), {
        units: options.units ?? 'm', title: options.title, creator: options.creator,
    });
    if (!r.ok) return { ok: false, error: { code: 'unwritable', message: r.message }, message: r.message };
    return r.note ? { ok: true, text: r.text, note: r.note } : { ok: true, text: r.text };
}
