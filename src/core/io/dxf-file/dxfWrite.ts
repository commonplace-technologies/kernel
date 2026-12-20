/**
 * A flat drawing written as a DXF file, AutoCAD 2000 (`AC1015`): the
 * header (version, unit, extents, next handle), the tables a 2000 reader
 * expects (viewport, line types, layers, text style, application ids,
 * dimension style, block records), the model and paper space blocks, the
 * entities, and the root dictionary. Every object has a handle and names
 * its owner. Curves are written as the entities they are: LINE, CIRCLE,
 * ARC, ELLIPSE, SPLINE (NURBS, rational when weighted) and LWPOLYLINE with
 * bulges.
 * @internal
 */
import { radiansOperand, toDegrees } from '@commonplace-technologies/kernel/step-support';
import { hypot2 } from '@commonplace-technologies/kernel/step-support';
import { say, sentences, type Said } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { writeEntry } from '@commonplace-technologies/kernel/step-support';
import type { DxfDrawing, DxfEntity, DxfLayer, DxfPoint, DxfUnits } from './dxfTypes';

/**
 * `$INSUNITS` codes.
 * @internal
 */
const DXF_INSUNITS: Record<DxfUnits, number> = { unitless: 0, in: 1, ft: 2, mm: 4, cm: 5, m: 6 };

/** Line type patterns (dash positive, gap negative, dot 0), in millimeters, scaled to the drawing's unit. */
const LINE_TYPES: Record<Exclude<DxfLayer['lineType'], undefined>, { description: string; pattern: number[] }> = {
    Continuous: { description: 'Solid line', pattern: [] },
    DASHED: { description: 'Dashed __ __ __', pattern: [2, -1.4] },
    DASHDOT: { description: 'Dash dot __ . __ .', pattern: [3, -1, 0, -1] },
    DOT: { description: 'Dotted . . . .', pattern: [0, -1] },
};

/** Millimeters per drawing unit (1 for a unitless drawing). */
const MM_PER: Record<DxfUnits, number> = { unitless: 1, mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/**
 * Why a drawing cannot be written as DXF, as a host may show it: `writeDxf` returns it as an `unwritable` refusal.
 * @internal
 */
export class DxfUnwritable extends Error {
    readonly said: Said<'unwritable'>;
    constructor(said: Said<'unwritable'>) {
        super(sentences(said));
        this.said = said;
    }
}

/** A number as DXF writes it: as JavaScript prints it, never `-0`. */
function num(v: number): string {
    if (!Number.isFinite(v)) throw new DxfUnwritable(say('unwritable#not-a-number', { value: String(v) }));
    return Object.is(v, -0) ? '0' : String(v);
}

/** AutoCAD's control codes for the symbols drawings use most: every reader since R12 knows them. */
const CONTROL_CODES: Record<string, string> = { '°': '%%d', '±': '%%p', 'Ø': '%%c', '%': '%%%' };

/**
 * A string as an AutoCAD 2000 file holds it: ASCII, a control code, or `\U+XXXX`. A backslash that a reader would
 * take for the start of `\U+XXXX` is written as one itself, except in MTEXT (`mtext`), which has escaped every
 * backslash as `\\` before this.
 */
function text(s: string, mtext = false): string {
    let out = '';
    let i = 0;
    for (const ch of s) {
        const c = ch.codePointAt(0)!;
        const at = i;
        i += ch.length;
        if (ch === '\\' && !mtext && /^U\+[0-9A-Fa-f]{4}/.test(s.slice(at + 1, at + 7))) out += '\\U+005C';
        else if (CONTROL_CODES[ch] !== undefined) out += CONTROL_CODES[ch];
        else if (c === 0x0a || c === 0x0d) out += ' ';
        else if (c < 0x80) out += ch;
        else if (c <= 0xffff) out += `\\U+${c.toString(16).toUpperCase().padStart(4, '0')}`;
        else out += '?';
    }
    return out;
}

/** An entity's angle in degrees, given under `name`, or in radians under `earlier` (read until 0.2.0). */
const degreesOf = (e: object, name: string, earlier: string): number => {
    const v = (e as Record<string, number>)[name];
    return typeof v === 'number' ? v : toDegrees((e as Record<string, number>)[earlier]);
};

/** Group-code pairs, one per two lines. */
class Groups {
    readonly lines: string[] = [];
    add(code: number, value: string | number): this {
        this.lines.push(String(code).padStart(3, ' '), typeof value === 'number' ? num(value) : value);
        return this;
    }
    point(code: number, p: DxfPoint): this {
        return this.add(code, p[0]).add(code + 10, p[1]).add(code + 20, 0);
    }
}

/** The extents of the drawing's entities (by their defining points; arcs by their circles). */
function extents(entities: readonly DxfEntity[]): { min: DxfPoint; max: DxfPoint } {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const grow = (p: DxfPoint, r = 0) => {
        x0 = Math.min(x0, p[0] - r); y0 = Math.min(y0, p[1] - r); x1 = Math.max(x1, p[0] + r); y1 = Math.max(y1, p[1] + r);
    };
    for (const e of entities) {
        switch (e.kind) {
            case 'line': grow(e.from); grow(e.to); break;
            case 'circle': case 'arc': grow(e.center, e.radius); break;
            case 'ellipse': grow(e.center, hypot2(e.majorAxis[0], e.majorAxis[1])); break;
            case 'spline': for (const p of e.controls) grow(p); break;
            case 'polyline': for (const p of e.points) grow(p); break;
            case 'text': grow(e.at, e.height); break;
        }
    }
    return Number.isFinite(x0) ? { min: [x0, y0], max: [x1, y1] } : { min: [0, 0], max: [0, 0] };
}

/** DXF's standard line weights, hundredths of a millimeter (group 370 takes no others). */
const LINE_WEIGHTS = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];

/** A weight in millimeters as the nearest standard weight, hundredths of a millimeter. */
function standardWeight(mm: number, layer: string): number {
    if (!(mm >= 0)) throw new DxfUnwritable(say('unwritable#line-weight', { layer, weight: String(mm) }));
    let best = LINE_WEIGHTS[0];
    for (const w of LINE_WEIGHTS) if (Math.abs(w - 100 * mm) < Math.abs(best - 100 * mm)) best = w;
    return best;
}

/**
 * The drawing as the text of a DXF file (AutoCAD 2000, `\r\n` lines).
 * @internal
 */
export function writeDxfText(drawing: DxfDrawing): string {
    let next = 1;
    const handle = () => (next++).toString(16).toUpperCase();
    const g = new Groups();
    const body = new Groups();

    // Layers: those listed, then any an entity names, then 0.
    const layers = new Map<string, DxfLayer>([['0', { name: '0' }]]);
    for (const l of drawing.layers) layers.set(l.name, l);
    for (const e of drawing.entities) if (!layers.has(e.layer)) layers.set(e.layer, { name: e.layer });
    for (const name of layers.keys()) {
        if (!/^[^<>/\\":;?*|=`]{1,255}$/.test(name)) throw new DxfUnwritable(say('unwritable#layer-name', { layer: name }));
    }
    const mmPer = MM_PER[drawing.units];

    // Handles fixed up front, so owners can name them.
    const H = {
        vportTable: handle(), ltypeTable: handle(), layerTable: handle(), styleTable: handle(), viewTable: handle(), ucsTable: handle(),
        appidTable: handle(), dimstyleTable: handle(), blockRecordTable: handle(),
        modelRecord: handle(), paperRecord: handle(), rootDict: handle(), groupDict: handle(),
    };

    // ── Tables ──────────────────────────────────────────────────────────
    const tables = new Groups();
    const table = (name: string, own: string, entries: ((t: Groups) => void)[], dimstyle = false) => {
        tables.add(0, 'TABLE').add(2, name).add(5, own).add(330, '0').add(100, 'AcDbSymbolTable').add(70, entries.length);
        if (dimstyle) tables.add(100, 'AcDbDimStyleTable').add(71, 0);
        for (const e of entries) e(tables);
        tables.add(0, 'ENDTAB');
    };
    const record = (t: Groups, type: string, sub: string, own: string, name: string, handleCode = 5) =>
        t.add(0, type).add(handleCode, handle()).add(330, own).add(100, 'AcDbSymbolTableRecord').add(100, sub).add(2, name).add(70, 0);

    const ext = extents(drawing.entities);
    const center: DxfPoint = [(ext.min[0] + ext.max[0]) / 2, (ext.min[1] + ext.max[1]) / 2];
    const viewHeight = Math.max(ext.max[1] - ext.min[1], (ext.max[0] - ext.min[0]) / 1.5, 1);
    table('VPORT', H.vportTable, [(t) => {
        record(t, 'VPORT', 'AcDbViewportTableRecord', H.vportTable, '*Active')
            .point(10, [0, 0]).point(11, [1, 1]).point(12, center).point(13, [0, 0]).point(14, [10, 10]).point(15, [10, 10])
            .add(16, 0).add(26, 0).add(36, 1).point(17, [0, 0]).add(40, viewHeight).add(41, 1.5).add(42, 50).add(43, 0).add(44, 0)
            .add(50, 0).add(51, 0).add(71, 0).add(72, 100).add(73, 1).add(74, 3).add(75, 0).add(76, 0).add(77, 0).add(78, 0);
    }]);
    const usedTypes = new Set<keyof typeof LINE_TYPES>(['Continuous']);
    for (const l of layers.values()) if (l.lineType) usedTypes.add(l.lineType);
    table('LTYPE', H.ltypeTable, [
        (t) => record(t, 'LTYPE', 'AcDbLinetypeTableRecord', H.ltypeTable, 'ByBlock').add(3, '').add(72, 65).add(73, 0).add(40, 0),
        (t) => record(t, 'LTYPE', 'AcDbLinetypeTableRecord', H.ltypeTable, 'ByLayer').add(3, '').add(72, 65).add(73, 0).add(40, 0),
        ...[...usedTypes].map((name) => (t: Groups) => {
            const { description, pattern } = LINE_TYPES[name];
            const p = pattern.map((v) => v / mmPer);
            record(t, 'LTYPE', 'AcDbLinetypeTableRecord', H.ltypeTable, name).add(3, description).add(72, 65).add(73, p.length)
                .add(40, p.reduce((s, v) => s + Math.abs(v), 0));
            for (const v of p) t.add(49, v).add(74, 0);
        }),
    ]);
    table('LAYER', H.layerTable, [...layers.values()].map((l) => (t: Groups) => {
        const r = record(t, 'LAYER', 'AcDbLayerTableRecord', H.layerTable, text(l.name)).add(62, l.color ?? 7).add(6, l.lineType ?? 'Continuous');
        if (l.plot === false) r.add(290, 0);
        r.add(370, l.lineWeight === undefined ? -3 : standardWeight(l.lineWeight, l.name));
    }));
    table('STYLE', H.styleTable, [(t) =>
        record(t, 'STYLE', 'AcDbTextStyleTableRecord', H.styleTable, 'Standard').add(40, 0).add(41, 1).add(50, 0).add(71, 0).add(42, 2.5).add(3, 'txt').add(4, '')]);
    table('VIEW', H.viewTable, []);
    table('UCS', H.ucsTable, []);
    table('APPID', H.appidTable, [(t) => record(t, 'APPID', 'AcDbRegAppTableRecord', H.appidTable, 'ACAD')]);
    table('DIMSTYLE', H.dimstyleTable, [(t) => record(t, 'DIMSTYLE', 'AcDbDimStyleTableRecord', H.dimstyleTable, 'Standard', 105)], true);
    // The block records carry the handles the blocks and entities name as their owner.
    tables.add(0, 'TABLE').add(2, 'BLOCK_RECORD').add(5, H.blockRecordTable).add(330, '0').add(100, 'AcDbSymbolTable').add(70, 2);
    for (const [h, name] of [[H.modelRecord, '*Model_Space'], [H.paperRecord, '*Paper_Space']] as const) {
        tables.add(0, 'BLOCK_RECORD').add(5, h).add(330, H.blockRecordTable).add(100, 'AcDbSymbolTableRecord').add(100, 'AcDbBlockTableRecord').add(2, name);
    }
    tables.add(0, 'ENDTAB');

    // ── Blocks ──────────────────────────────────────────────────────────
    const blocks = new Groups();
    for (const [own, name, paper] of [[H.modelRecord, '*Model_Space', false], [H.paperRecord, '*Paper_Space', true]] as const) {
        blocks.add(0, 'BLOCK').add(5, handle()).add(330, own).add(100, 'AcDbEntity');
        if (paper) blocks.add(67, 1);
        blocks.add(8, '0').add(100, 'AcDbBlockBegin').add(2, name).add(70, 0).point(10, [0, 0]).add(3, name).add(1, '');
        blocks.add(0, 'ENDBLK').add(5, handle()).add(330, own).add(100, 'AcDbEntity');
        if (paper) blocks.add(67, 1);
        blocks.add(8, '0').add(100, 'AcDbBlockEnd');
    }

    // ── Entities ────────────────────────────────────────────────────────
    for (const e of drawing.entities) writeEntity(body, e, handle(), H.modelRecord);

    // ── Header (last: it states the next free handle) ───────────────────
    g.add(0, 'SECTION').add(2, 'HEADER')
        .add(9, '$ACADVER').add(1, 'AC1015')
        .add(9, '$DWGCODEPAGE').add(3, 'ANSI_1252')
        .add(9, '$INSBASE').point(10, [0, 0])
        .add(9, '$EXTMIN').point(10, ext.min)
        .add(9, '$EXTMAX').point(10, ext.max)
        .add(9, '$INSUNITS').add(70, DXF_INSUNITS[drawing.units])
        .add(9, '$MEASUREMENT').add(70, drawing.units === 'in' || drawing.units === 'ft' ? 0 : 1)
        .add(9, '$LUNITS').add(70, 2)
        .add(9, '$HANDSEED').add(5, (next + 1).toString(16).toUpperCase())
        .add(0, 'ENDSEC');
    g.add(0, 'SECTION').add(2, 'CLASSES').add(0, 'ENDSEC');
    g.add(0, 'SECTION').add(2, 'TABLES');
    g.lines.push(...tables.lines);
    g.add(0, 'ENDSEC').add(0, 'SECTION').add(2, 'BLOCKS');
    g.lines.push(...blocks.lines);
    g.add(0, 'ENDSEC').add(0, 'SECTION').add(2, 'ENTITIES');
    g.lines.push(...body.lines);
    g.add(0, 'ENDSEC').add(0, 'SECTION').add(2, 'OBJECTS')
        .add(0, 'DICTIONARY').add(5, H.rootDict).add(330, '0').add(100, 'AcDbDictionary').add(281, 1).add(3, 'ACAD_GROUP').add(350, H.groupDict)
        .add(0, 'DICTIONARY').add(5, H.groupDict).add(330, H.rootDict).add(100, 'AcDbDictionary').add(281, 1)
        .add(0, 'ENDSEC').add(0, 'EOF');
    return g.lines.join('\r\n') + '\r\n';
}

function writeEntity(g: Groups, e: DxfEntity, h: string, owner: string): void {
    const start = (type: string) => g.add(0, type).add(5, h).add(330, owner).add(100, 'AcDbEntity').add(8, text(e.layer));
    switch (e.kind) {
        case 'line':
            start('LINE').add(100, 'AcDbLine').point(10, e.from).point(11, e.to);
            return;
        case 'circle':
            start('CIRCLE').add(100, 'AcDbCircle').point(10, e.center).add(40, e.radius);
            return;
        case 'arc':
            start('ARC').add(100, 'AcDbCircle').point(10, e.center).add(40, e.radius)
                .add(100, 'AcDbArc').add(50, degreesOf(e, 'startDegrees', 'startAngle')).add(51, degreesOf(e, 'endDegrees', 'endAngle'));
            return;
        case 'ellipse':
            start('ELLIPSE').add(100, 'AcDbEllipse').point(10, e.center).point(11, e.majorAxis)
                .add(210, 0).add(220, 0).add(230, 1).add(40, e.ratio).add(41, e.startParam).add(42, e.endParam);
            return;
        case 'spline': {
            const rational = e.weights !== undefined && e.weights.some((w) => w !== 1);
            // 8 planar, 4 rational.
            start('SPLINE').add(100, 'AcDbSpline').add(210, 0).add(220, 0).add(230, 1)
                .add(70, 8 | (rational ? 4 : 0)).add(71, e.degree).add(72, e.knots.length).add(73, e.controls.length).add(74, 0);
            for (const k of e.knots) g.add(40, k);
            if (rational) for (const w of e.weights!) g.add(41, w);
            for (const p of e.controls) g.point(10, p);
            return;
        }
        case 'polyline': {
            start('LWPOLYLINE').add(100, 'AcDbPolyline').add(90, e.points.length).add(70, e.closed ? 1 : 0).add(43, 0);
            e.points.forEach((p, i) => {
                g.add(10, p[0]).add(20, p[1]);
                const b = e.bulges?.[i] ?? 0;
                if (b !== 0) g.add(42, b);
            });
            return;
        }
        case 'text':
            if (/[\r\n]/.test(e.text)) {
                // Text of more than one line is MTEXT (TEXT holds one), attached by its middle center (71 = 5) at `at`,
                // its lines `\P` apart, a backslash or brace written as MTEXT's own escape. A value past 250 characters
                // goes in 3 groups before the last 1 (AutoCAD's limit for one group).
                const body = e.text.split(/\r\n|\r|\n/).map((l) => text(l.replace(/[\\{}]/g, (c) => `\\${c}`), true)).join('\\P');
                start('MTEXT').add(100, 'AcDbMText').point(10, e.at).add(40, e.height).add(71, 5).add(72, 1)
                    .point(11, [Math.cos(radiansOperand(e, 'degrees', 'angle')!), Math.sin(radiansOperand(e, 'degrees', 'angle')!)]);
                let rest = body;
                while (rest.length > 250) { g.add(3, rest.slice(0, 250)); rest = rest.slice(250); }
                g.add(1, rest);
                return;
            }
            // Centered on `at` (horizontal 1 center, vertical 2 middle): the alignment point is the one that counts.
            start('TEXT').add(100, 'AcDbText').point(10, e.at).add(40, e.height).add(1, text(e.text)).add(50, degreesOf(e, 'degrees', 'angle'))
                .add(72, 1).point(11, e.at).add(100, 'AcDbText').add(73, 2);
            return;
    }
}

/** The unit words of the writer ledger, by DXF unit. */
const UNIT_TERMS: Record<Exclude<DxfUnits, 'unitless'>, string> = { mm: 'term.unit-mm', cm: 'term.unit-cm', m: 'term.unit-m', in: 'term.unit-in', ft: 'term.unit-ft' };

/** A character beyond U+FFFF, which an AutoCAD 2000 file cannot hold (written as `?`). */
const BEYOND_BMP = /[\u{10000}-\u{10FFFF}]/u;

/**
 * The ledger of a DXF write: line weights moved to DXF's standard ones, text characters the file cannot hold, and
 * the unit.
 * @internal
 */
export function dxfWriteLedger(drawing: DxfDrawing): LedgerEntry[] {
    const L: LedgerEntry[] = [];
    const moved = drawing.layers.filter((l) => l.lineWeight !== undefined && standardWeight(l.lineWeight, l.name) !== 100 * l.lineWeight).length;
    if (moved > 0) {
        L.push(writeEntry({ effect: 'changed', subject: 'line weights', count: moved, reversible: 'from-source', detail: sentences(say('ledger.write.nearest-line-weight')) }));
    }
    const texts = drawing.entities.filter((e) => e.kind === 'text' && BEYOND_BMP.test(e.text)).length;
    if (texts > 0) {
        L.push(writeEntry({ effect: 'lost', subject: 'texts', count: texts, reversible: 'from-source', detail: sentences(say('ledger.write.dxf-characters')) }));
    }
    L.push(drawing.units === 'unitless'
        ? writeEntry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.no-unit')) })
        : writeEntry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.units', { unit: UNIT_TERMS[drawing.units] })) }));
    return L;
}
