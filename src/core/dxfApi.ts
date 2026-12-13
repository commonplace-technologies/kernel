/**
 * The DXF package's 0.1 surface: the names the package exports, declared
 * here under the names it gives them. It writes a flat drawing, or a page
 * of a paper model, as a DXF file (AutoCAD 2000) with its curves as the
 * entities they are, and reads a DXF file's model space back as a flat
 * drawing, which it can draw into a kernel model. The host's own import
 * and export do not load this file.
 */
import type { PaperModel } from './analysis/PaperCraft';
import type { MeshVerbContext } from './verbs/VerbCore';
import type {
    DxfDrawing as DxfDrawingImpl,
    DxfEntity as DxfEntityImpl,
    DxfLayer as DxfLayerImpl,
    DxfPoint as DxfPointImpl,
    DxfUnits as DxfUnitsImpl,
} from './io/dxf-file/dxfTypes';
import { writeDxfText } from './io/dxf-file/dxfWrite';
import { readDxfText } from './io/dxf-file/dxfRead';
import { binaryDxfToText, isBinaryDxf } from './io/dxf-file/dxfBinary';
import { paperPageDrawing } from './io/dxf-file/paperDxf';
import { drawDxfDrawing, type DxfDrawOutcome } from './io/dxf-file/dxfDraw';
import type { Refusal } from './kernelShapes';
import { refusalFields } from './kernelShapes';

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
 * A layer: its name, its AutoCAD color index and its line type.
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
 * Write a flat drawing as a DXF file (AutoCAD 2000, `AC1015`), each curve
 * as the entity it is: LINE, CIRCLE, ARC, ELLIPSE, SPLINE and LWPOLYLINE
 * with bulges, and TEXT. The unit is the drawing's.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function writeDxf(drawing: DxfDrawing): string {
    return writeDxfText(drawing);
}

/**
 * A page of a paper model (the kernel's `paperModel`) as a flat drawing
 * in millimeters, one layer per line type (`cut`, `mountain`, `valley`,
 * `flat`, `fold`, `score`, `guide`, `registration`, as the SVG names
 * them) and `text`. A curved edge is its true curve: a circle, arc,
 * elliptic arc or spline, not points along it. `texts: false` leaves the
 * numbers and angles out. Write it with `writeDxf`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperPageDxf(page: PaperModel['pages'][number], options: { texts?: boolean } = {}): DxfDrawing {
    return paperPageDrawing(page, options);
}

/**
 * What `readDxf` read: the drawing (`ok`) with the file's version, and
 * how many entities of each type it left out (`skipped`); or why it could
 * not (`message`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DxfReadResult =
    | { ok: true; drawing: DxfDrawing; version: string; skipped: Record<string, number> }
    | {
          ok: false;
          /** Why: its code and the sentence a host may show. */
          error: Refusal<'unreadable'>;
          /** @deprecated Read `error.code`; this field goes in 0.2.0. */
          code: 'unreadable';
          /** @deprecated Read `error.message`; this field goes in 0.2.0. */
          message: string;
      };

/**
 * Read a DXF file (ASCII or binary, R12 and later) as a flat drawing of its model
 * space, in the file's unit: lines, circles, arcs, ellipses, splines,
 * polylines with bulges and text, on their layers, each block an INSERT
 * places drawn in place. Entities out of the drawing's plane, hatches,
 * dimensions and other types are counted in `skipped`, not read.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function readDxf(file: string | Uint8Array): DxfReadResult {
    if (typeof file !== 'string' && isBinaryDxf(file)) {
        const binary = binaryDxfToText(file);
        if (!binary.ok) return { ok: false, ...refusalFields('unreadable', binary.message) };
        file = binary.text;
    }
    const text = typeof file === 'string' ? file : decode(file);
    const r = readDxfText(text);
    return r.ok ? r : { ok: false, ...refusalFields('unreadable', r.message) };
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
export function drawDxf(ctx: MeshVerbContext, drawing: DxfDrawing, options: { units?: Exclude<DxfUnits, 'unitless'> } = {}): Promise<DxfDrawResult> {
    return drawDxfDrawing(ctx, drawing, options);
}
