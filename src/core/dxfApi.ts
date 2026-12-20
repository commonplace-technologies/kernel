/**
 * The DXF package's 0.1 surface: the names the package exports, declared
 * here under the names it gives them. It writes a flat drawing, or a page
 * of a paper model, as a DXF file (AutoCAD 2000) with its curves as the
 * entities they are, and reads a DXF file's model space back as a flat
 * drawing, which it can draw into a kernel model. The host's own import
 * and export do not load this file.
 */
import type { PaperModel } from '@commonplace-technologies/kernel/step-support';
import type { MeshVerbContext } from '@commonplace-technologies/kernel/step-support';
import type {
    DxfDrawing as DxfDrawingImpl,
    DxfEntity as DxfEntityImpl,
    DxfLayer as DxfLayerImpl,
    DxfPoint as DxfPointImpl,
    DxfUnits as DxfUnitsImpl,
} from './io/dxf-file/dxfTypes';
import { DxfUnwritable, dxfWriteLedger, writeDxfText } from './io/dxf-file/dxfWrite';
import { readDxfText } from './io/dxf-file/dxfRead';
import { binaryDxfToText, isBinaryDxf } from './io/dxf-file/dxfBinary';
import { PAGE_DXF_TEXT_BY_KIND as PAGE_DXF_TEXT_BY_KIND_IMPL, paperPageDrawing, type PageDxfLayers as PageDxfLayersImpl } from './io/dxf-file/paperDxf';
import { drawDxfDrawing, type DxfDrawOutcome } from './io/dxf-file/dxfDraw';
import type { Refusal } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { ReadTicker, type ReadProgress, type ReadSignal } from '@commonplace-technologies/kernel/step-support';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';
import { refusalFields } from '@commonplace-technologies/kernel/step-support';

/**
 * A point of a drawing, `[x, y]`, in the drawing's unit.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DxfPoint = DxfPointImpl;

/**
 * The unit a drawing is in (DXF `$INSUNITS`): `unitless` when a file
 * states none.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DxfUnits = DxfUnitsImpl;

/**
 * An entity of a drawing, on a named layer: a line, circle, arc
 * (counterclockwise from `startAngle` to `endAngle`, radians), elliptic
 * arc (center, major semi-axis as a vector, minor over major, and the
 * parameter range), NURBS spline (degree, clamped knots, controls, and
 * weights when rational), polyline (closed or not, with each piece's
 * bulge) or text (centered on `at`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DxfEntity = DxfEntityImpl;

/**
 * A layer: its name, its AutoCAD color index, its line type, its line
 * weight in millimeters (written as the nearest standard DXF weight) and
 * `plot: false` for a layer that shows but does not print.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DxfLayer = DxfLayerImpl;

/**
 * A flat drawing: its unit, layers and entities.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DxfDrawing = DxfDrawingImpl;

/**
 * What `writeDxf` wrote: the file's text and its ledger (what went into
 * the file as it is, what changed on the way out). Or why the drawing
 * cannot be written (`unwritable`: a value that is not a finite number,
 * a negative line weight, a layer name DXF does not allow).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DxfWriteResult =
    | {
          /** The drawing was written. */
          readonly ok: true;
          /** The file's text, `\r\n` lines. */
          readonly text: string;
          /** What went into the file, and what could not go in as it is. */
          readonly ledger: readonly LedgerEntry[];
      }
    | {
          readonly ok: false;
          /** Why: `unwritable`, and the sentence a host may show. */
          readonly error: Refusal<'unwritable'>;
      };

/**
 * Write a flat drawing as a DXF file (AutoCAD 2000, `AC1015`), each curve
 * as the entity it is: LINE, CIRCLE, ARC, ELLIPSE, SPLINE and LWPOLYLINE
 * with bulges, and TEXT. The unit is the drawing's.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function writeDxf(drawing: DxfDrawing): DxfWriteResult {
    try {
        const text = writeDxfText(drawing);
        return { ok: true, text, ledger: dxfWriteLedger(drawing) };
    } catch (e) {
        if (e instanceof DxfUnwritable) return { ok: false, error: { code: 'unwritable', message: e.message, kind: 'geometry' } };
        throw e;
    }
}

/**
 * Which layer each line and text of a page goes on when it is written as
 * DXF, for a cutter's tool layers or a drafting standard's layer names.
 * `line` is given a line's type (`cut`, `mountain`, `valley`, `score`,
 * `guide`, a view's `visible`, `hidden`… ) and, on a fold, its signed
 * angle in degrees (mountain positive) and whether it is a flap's base;
 * `text` is given a text's kind (`part`, `edge-id` for a seam's number,
 * `angle`, `page`) and its text. Each returns a layer's name (with the
 * page's look when it is one of the page's own layers, the defaults
 * otherwise), a `DxfLayer` with its own look, or `null` to leave the item
 * out. Left out, lines keep their own layer and texts go on `text`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PageDxfLayers = PageDxfLayersImpl;

/**
 * Texts on a layer per kind: `text-part` (part numbers), `text-edge-id`
 * (seam numbers), `text-angle` (fold angles) and `text-page` (page
 * numbers). Pass it as `paperPageDxf(page, { layers: PAGE_DXF_TEXT_BY_KIND })`,
 * or spread it into layers of your own.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const PAGE_DXF_TEXT_BY_KIND: PageDxfLayers = PAGE_DXF_TEXT_BY_KIND_IMPL;

/**
 * A page of a paper model (the kernel's `paperModel`), or a view drawing
 * (`viewDrawing`), as a flat drawing in millimeters, one layer per line
 * type (`cut`, `mountain`, `valley`, `flat`, `fold`, `score`, `guide`,
 * `registration`, a view's `visible`, `silhouette`, `hidden`, `ghost`, as
 * the SVG names them) and `text`, or on the layers `options.layers`
 * chooses ({@link PageDxfLayers}). A curved edge is its true curve: a
 * circle, arc, elliptic arc or spline, not points along it. `texts: false`
 * leaves the numbers and angles out. Write it with `writeDxf`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperPageDxf(page: PaperModel['pages'][number], options: {
    /** When `false`, the numbers and angles are left out. */
    readonly texts?: boolean;
    /** The layers each kind of line goes on. */
    readonly layers?: PageDxfLayers;
} = {}): DxfDrawing {
    return paperPageDrawing(page, options);
}

/**
 * What `readDxf` read: the drawing (`ok`) with the file's version, and a
 * ledger of the entities it left out, by type; or why it could not
 * (`error`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DxfReadResult =
    | {
          /** The file was read. */
          readonly ok: true;
          /** The drawing read. */
          readonly drawing: DxfDrawing;
          /** The file's version, as it states it. */
          readonly version: string;
          /** What the read left out: one entry per type of entity, with how many. */
          readonly ledger: readonly LedgerEntry[];
          /**
           * How many entities of each type were left out, by type.
           * @deprecated Read `ledger`; this field goes in 0.3.0.
           */
          readonly skipped: Record<string, number>;
      }
    | {
          ok: false;
          /** Why: its code and the sentence a host may show. */
          readonly error: Refusal<'unreadable'>;
          /** The same code as `error.code`. @deprecated Read `error.code`; this field goes in 0.2.0. */
          readonly code: 'unreadable';
          /** The same sentence as `error.message`. @deprecated Read `error.message`; this field goes in 0.2.0. */
          readonly message: string;
      };

/**
 * Read a DXF file (ASCII or binary, R12 and later) as a flat drawing of its model
 * space, in the file's unit: lines, circles, arcs, ellipses, splines,
 * polylines with bulges and text, on their layers, each block an INSERT
 * places drawn in place. Entities out of the drawing's plane, hatches,
 * dimensions and other types are not read; the ledger counts them.
 * `signal` stops the read (the promise rejects with its reason) and
 * `onProgress` reports the `parse` stage.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export async function readDxf(file: string | Uint8Array, options: {
    /** Stops the read: the promise rejects with the signal's reason. */
    readonly signal?: ReadSignal;
    /** Called as the read goes, and when it is done. */
    readonly onProgress?: (progress: ReadProgress) => void;
} = {}): Promise<DxfReadResult> {
    const ticker = new ReadTicker(options);
    await ticker.step('parse', 0, 1);
    if (typeof file !== 'string' && isBinaryDxf(file)) {
        const binary = binaryDxfToText(file);
        if (!binary.ok) return { ok: false, ...refusalFields('unreadable', binary.message) };
        file = binary.text;
    }
    const text = typeof file === 'string' ? file : decode(file);
    const r = readDxfText(text);
    ticker.check();
    ticker.progress('parse', 1, 1);
    if (!r.ok) return { ok: false, ...refusalFields('unreadable', r.message) };
    const ledger: LedgerEntry[] = Object.entries(r.skipped).map(([what, count]) => ({
        stage: 'adapter', effect: 'lost', subject: what, count, reversible: 'from-source', detail: sentences(say('ledger.read.not-read')),
    }));
    return { ...r, ledger };
}

/** A file's bytes as text: UTF-8 from AutoCAD 2007 (`AC1021`) on, Windows-1252 before. */
function decode(bytes: Uint8Array): string {
    const utf8 = new TextDecoder('utf-8').decode(bytes);
    const version = /\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(AC\d{4})/.exec(utf8)?.[1];
    if (version !== undefined && version >= 'AC1021') return utf8;
    return new TextDecoder('windows-1252').decode(bytes);
}

/**
 * What `drawDxf` drew: how many of the drawing's entities, those it could
 * not draw exactly (by kind: an elliptic arc short of a whole turn, a
 * rational spline or one above degree 3), and any refusal of the drawing
 * verbs (the entity's index and the verb's sentence).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DxfDrawResult = DxfDrawOutcome;

/**
 * Draw a flat drawing (from `readDxf`) into a kernel model, in the plane
 * `z = 0`, in meters, with the kernel's drawing verbs: lines, polylines
 * (their bulges as arcs), circles, arcs, whole ellipses, and splines of
 * degree 1 to 3 as cubic Béziers. Ends that meet weld and a closed loop
 * becomes a face, as when drawn by hand. `units` says what a unitless
 * drawing is in (millimeters when left out). Text is left out.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function drawDxf(ctx: MeshVerbContext, drawing: DxfDrawing, options: {
    /** What a unitless drawing is in. Default millimeters. */
    readonly units?: Exclude<DxfUnits, 'unitless'>;
} = {}): Promise<DxfDrawResult> {
    return drawDxfDrawing(ctx, drawing, options);
}
