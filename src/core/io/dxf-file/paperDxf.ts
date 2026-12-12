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
import type { PageDrawing, PageLine, PaperLayer } from '../../analysis/PaperCraft';
import type { PageBezier, PageCurve, PagePoint } from '../../analysis/PageCurves';
import { principalAxes } from '../../analysis/PageCurveDraw';
import type { DxfDrawing, DxfEntity, DxfLayer } from './dxfTypes';

/**
 * The layers a page is written on, with the AutoCAD color and line type
 * each is given (the cut red, a laser cutter's usual cut color).
 * @internal
 */
export const PAPER_DXF_LAYERS: readonly DxfLayer[] = [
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
            if (Math.abs(c.sweepAngle) >= TURN) return [{ kind: 'circle', layer, center: c.center, radius: c.radius }];
            const a = c.sweepAngle > 0 ? c.startAngle : c.startAngle + c.sweepAngle;
            return [{ kind: 'arc', layer, center: c.center, radius: c.radius, startAngle: wrapFrom(a, 0), endAngle: wrapFrom(a + Math.abs(c.sweepAngle), 0) }];
        }
        case 'ellipse': {
            const ax = principalAxes(c);
            if (!(ax.ry > 0)) return null;
            const major: PagePoint = [ax.rx * Math.cos(ax.rotation), ax.rx * Math.sin(ax.rotation)];
            const minorDir: PagePoint = [-Math.sin(ax.rotation), Math.cos(ax.rotation)];
            // DXF's parameter of a point of the page ellipse.
            const paramOf = (th: number) => {
                const x = Math.cos(th) * c.axisU[0] + Math.sin(th) * c.axisV[0], y = Math.cos(th) * c.axisU[1] + Math.sin(th) * c.axisV[1];
                return Math.atan2((x * minorDir[0] + y * minorDir[1]) / ax.ry, (x * major[0] + y * major[1]) / (ax.rx * ax.rx));
            };
            const base = { kind: 'ellipse' as const, layer, center: c.center, majorAxis: major, ratio: ax.ry / ax.rx };
            if (Math.abs(c.sweepAngle) >= TURN) return [{ ...base, startParam: 0, endParam: TURN }];
            const ccwOnPage = ax.ccw === c.sweepAngle > 0;
            const t0 = paramOf(c.startAngle), t1 = paramOf(c.startAngle + c.sweepAngle);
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

function lineEntities(l: PageLine): DxfEntity[] {
    const curve = l.curve ? curveEntities(l.curve, l.layer) : null;
    if (curve) return curve;
    const pl = polylineOf(l.points, l.layer);
    return pl ? [pl] : [];
}

/**
 * A page of a paper model as a DXF drawing in millimeters, `y` up as on
 * the page. A tile page's window is not cut: its parts are drawn whole.
 * @internal
 */
export function paperPageDrawing(page: PageDrawing, options: { texts?: boolean } = {}): DxfDrawing {
    // A view line's widened end is a pen effect, not a shape: DXF draws its lines at their layer's weight.
    const entities: DxfEntity[] = page.lines.filter((l) => !l.fill || l.layer === 'registration').flatMap(lineEntities);
    if (options.texts ?? true) {
        for (const t of page.texts) entities.push({ kind: 'text', layer: 'text', at: t.at, height: t.size * CAP_HEIGHT, angle: t.angle, text: t.text });
    }
    const used = new Set(entities.map((e) => e.layer));
    return { units: 'mm', layers: PAPER_DXF_LAYERS.filter((l) => used.has(l.name)), entities };
}
