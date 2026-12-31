/**
 * A paper model's page (`PaperCraft.paperModel`) as a DXF drawing, in
 * millimeters: one layer per line type (`cut`, `mountain`, `valley`,
 * `flat`, `fold`, `score`, `guide`, `registration`, as the SVG names
 * them) and `text`. A line with a curve (`PageLine.curve`) is written as
 * the curve: a whole circle as CIRCLE, an arc as ARC, an elliptic arc as
 * ELLIPSE, a Bézier spline as SPLINE (rational when weighted); any other
 * line as an LWPOLYLINE.
 * @internal
 */
import { toDegrees } from '@commonplace-technologies/kernel/step-support';
import type { PageDrawing, PageLine, PageText, PaperLayer } from '@commonplace-technologies/kernel/step-support';
import { pageRadians, type PageBezier, type PageCurve, type PagePoint } from '@commonplace-technologies/kernel/step-support';
import { principalAxes } from '@commonplace-technologies/kernel/step-support';
import type { DxfDrawing, DxfEntity, DxfLayer } from './dxfTypes';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/**
 * The layers a page is written on, with the AutoCAD color and line type
 * each is given (the cut red, a laser cutter's usual cut color).
 * @internal
 */
const PAPER_DXF_LAYERS: readonly DxfLayer[] = [
    { name: 'cut', color: 1, lineType: 'Continuous' },
    { name: 'mountain', color: 5, lineType: 'DASHDOT' },
    { name: 'valley', color: 3, lineType: 'DASHED' },
    { name: 'flat', color: 8, lineType: 'DOT' },
    { name: 'fold', color: 6, lineType: 'DOT' },
    { name: 'score', color: 4, lineType: 'DOT' },
    { name: 'guide', color: 8, lineType: 'DASHED' },
    { name: 'registration', color: 7, lineType: 'Continuous' },
    { name: 'visible', color: 7, lineType: 'Continuous' },
    { name: 'silhouette', color: 7, lineType: 'Continuous' },
    { name: 'hidden', color: 8, lineType: 'DASHED' },
    { name: 'ghost', color: 9, lineType: 'Continuous' },
    { name: 'text', color: 7, lineType: 'Continuous' },
] satisfies readonly (DxfLayer & { name: PaperLayer | 'text' })[];

/** A text's cap height over its font size (Helvetica's): DXF sizes text by its capitals. */
const CAP_HEIGHT = 0.7;

const TURN = 2 * Math.PI;

/** An angle moved into `[from, from + 2π)`. */
const wrapFrom = (a: number, from: number) => from + (((a - from) % TURN) + TURN) % TURN;

/**
 * The entities of one page curve.
 * @internal
 */
export function curveEntities(c: PageCurve, layer: string): DxfEntity[] | null {
    switch (c.kind) {
        case 'line':
            return [{ kind: 'line', layer, from: c.from, to: c.to }];
        case 'arc': {
            if (Math.abs(c.sweepDegrees) >= 360) return [{ kind: 'circle', layer, center: c.center, radius: c.radius }];
            const { start: a0, sweep } = pageRadians(c);
            const a = sweep > 0 ? a0 : a0 + sweep;
            const start = wrapFrom(a, 0), end = wrapFrom(a + Math.abs(sweep), 0);
            return [{ kind: 'arc' as const, layer, center: c.center, radius: c.radius, startDegrees: toDegrees(start), endDegrees: toDegrees(end) }];
        }
        case 'ellipse': {
            const ax = principalAxes(c);
            if (!(ax.ry > 0)) return null;
            const major: PagePoint = [ax.rx * libm.cos(ax.rotation), ax.rx * libm.sin(ax.rotation)];
            const minorDir: PagePoint = [-libm.sin(ax.rotation), libm.cos(ax.rotation)];
            // DXF's parameter of a point of the page ellipse.
            const paramOf = (th: number) => {
                const x = libm.cos(th) * c.axisU[0] + libm.sin(th) * c.axisV[0], y = libm.cos(th) * c.axisU[1] + libm.sin(th) * c.axisV[1];
                return libm.atan2((x * minorDir[0] + y * minorDir[1]) / ax.ry, (x * major[0] + y * major[1]) / (ax.rx * ax.rx));
            };
            const base = { kind: 'ellipse' as const, layer, center: c.center, majorAxis: major, ratio: ax.ry / ax.rx };
            if (Math.abs(c.sweepDegrees) >= 360) return [{ ...base, startParam: 0, endParam: TURN }];
            const { start: a0, sweep } = pageRadians(c);
            const ccwOnPage = ax.ccw === sweep > 0;
            const t0 = paramOf(a0), t1 = paramOf(a0 + sweep);
            const [s, e] = ccwOnPage ? [t0, t1] : [t1, t0];
            const start = wrapFrom(s, 0);
            return [{ ...base, startParam: start, endParam: wrapFrom(e, start) }];
        }
        case 'bezier': {
            const out: DxfEntity[] = [];
            // One SPLINE per run of segments of one degree.
            let run: PageBezier[] = [];
            const flush = () => { if (run.length) out.push(bezierSpline(run, layer)); run = []; };
            for (const s of c.segments) {
                if (s.controls.length < 2) return null;
                if (run.length && run[0].controls.length !== s.controls.length) flush();
                run.push(s);
            }
            flush();
            return out;
        }
    }
}

/** Bézier segments of one degree as one clamped spline: interior knots of multiplicity `degree`, weights matched across joins. */
function bezierSpline(run: readonly PageBezier[], layer: string): DxfEntity {
    const p = run[0].controls.length - 1;
    const controls: PagePoint[] = [], weights: number[] = [], knots: number[] = [];
    const rational = run.some((s) => s.weights && s.weights.some((w) => w !== s.weights![0]));
    run.forEach((s, i) => {
        const w = s.weights ?? s.controls.map(() => 1);
        // A rational segment is unchanged by scaling its weights: scale it so its first weight is the last one written.
        const k = i === 0 ? 1 : weights[weights.length - 1] / w[0];
        s.controls.forEach((q, j) => {
            if (i > 0 && j === 0) return;
            controls.push(q);
            weights.push(w[j] * k);
        });
    });
    for (let j = 0; j <= p; j++) knots.push(0);
    for (let i = 1; i < run.length; i++) for (let j = 0; j < p; j++) knots.push(i);
    for (let j = 0; j <= p; j++) knots.push(run.length);
    return { kind: 'spline', layer, degree: p, knots, controls, ...(rational ? { weights } : {}) };
}

/** A line's points as a polyline, closed when it ends where it starts. */
function polylineOf(points: readonly PagePoint[], layer: string): DxfEntity | null {
    if (points.length < 2) return null;
    const first = points[0], last = points[points.length - 1];
    const closed = points.length > 2 && first[0] === last[0] && first[1] === last[1];
    if (points.length === 2) return { kind: 'line', layer, from: first, to: last };
    return { kind: 'polyline', layer, points: closed ? points.slice(0, -1) : points, closed };
}

function lineEntities(l: PageLine, layer: string): DxfEntity[] {
    const curve = l.curve ? curveEntities(l.curve, layer) : null;
    if (curve) return curve;
    const pl = polylineOf(l.points, layer);
    return pl ? [pl] : [];
}

/**
 * Where each item of a page goes in its DXF drawing: a layer's name (with
 * the page's look when it is one of `PAPER_DXF_LAYERS`, the defaults
 * otherwise), a layer with its own look, or `null` to leave the item out.
 * A function left out keeps the page's own layers (`line.layer`, `text`).
 * @internal
 */
export interface PageDxfLayers {
    /** A page line's layer, from its line type and, on a fold, its signed angle (degrees, mountain positive) and whether it is a flap's base. */
    readonly line?: (line: {
        /** The line's type. */
        readonly layer: PaperLayer;
        /** A fold's signed angle, in degrees, mountain positive. */
        readonly degrees?: number;
        /** Whether the line is the base of a glue flap. */
        readonly flap?: boolean;
    }) => string | DxfLayer | null;
    /** A page text's layer, from its kind (`part`, `edge-id`, `angle`, `page`) and its text. */
    readonly text?: (text: {
        /** What the text labels. */
        readonly kind: PageText['kind'];
        /** The text itself. */
        readonly text: string;
    }) => string | DxfLayer | null;
}

const sameLook = (a: DxfLayer, b: DxfLayer) =>
    a.color === b.color && a.lineType === b.lineType && a.lineWeight === b.lineWeight && a.plot === b.plot;

/**
 * Texts on a layer per kind: part numbers on `text-part`, seam numbers on
 * `text-edge-id`, fold angles on `text-angle`, page numbers on `text-page`.
 * @internal
 */
export const PAGE_DXF_TEXT_BY_KIND: PageDxfLayers = { text: (t) => `text-${t.kind}` };

/**
 * A page of a paper model, or a view drawing, as a DXF drawing in
 * millimeters, `y` up as on the page. A tile page's window is not cut: its
 * parts are drawn whole. `layers` says which layer each line and text goes
 * on ({@link PageDxfLayers}).
 * @internal
 */
export function paperPageDrawing(page: PageDrawing, options: { texts?: boolean; layers?: PageDxfLayers } = {}): DxfDrawing {
    const look = new Map<string, DxfLayer>(PAPER_DXF_LAYERS.map((l) => [l.name, l]));
    const own = new Map<string, DxfLayer>();
    const place = (to: string | DxfLayer | null): string | null => {
        if (to === null) return null;
        if (typeof to === 'string') return to;
        const seen = own.get(to.name);
        if (seen && !sameLook(seen, to)) throw new Error(`paperPageDxf: layer "${to.name}" is given two different looks`);
        own.set(to.name, to);
        return to.name;
    };
    const entities: DxfEntity[] = [];
    // A view line's widened end is a pen effect, not a shape: DXF draws its lines at their layer's weight.
    for (const l of page.lines) {
        if (l.fill && l.layer !== 'registration') continue;
        const layer = place(options.layers?.line ? options.layers.line({ layer: l.layer, ...(l.degrees !== undefined ? { degrees: l.degrees } : {}), ...(l.flap ? { flap: true } : {}) }) : l.layer);
        if (layer !== null) pushAll(entities, lineEntities(l, layer));
    }
    if (options.texts ?? true) {
        for (const t of page.texts) {
            const layer = place(options.layers?.text ? options.layers.text({ kind: t.kind, text: t.text }) : 'text');
            if (layer !== null) entities.push({ kind: 'text' as const, layer, at: t.at, height: t.size * CAP_HEIGHT, degrees: t.degrees, text: t.text });
        }
    }
    const used = new Set(entities.map((e) => e.layer));
    const layers = [...used].map((name) => own.get(name) ?? look.get(name) ?? { name });
    // The page's layers first, in their usual order, then the caller's.
    const order = (n: string) => { const i = PAPER_DXF_LAYERS.findIndex((l) => l.name === n); return i < 0 ? PAPER_DXF_LAYERS.length : i; };
    layers.sort((a, b) => order(a.name) - order(b.name));
    return { units: 'mm', layers, entities };
}
