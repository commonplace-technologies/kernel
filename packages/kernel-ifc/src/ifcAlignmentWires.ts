/**
 * Alignment axes as wires: an `IfcAlignment`'s curve (`ifcAlignmentCurve.ts`)
 * as straight pieces, circular arcs and cubic Béziers the kernel draws as
 * detached wires (`ifcCurveSetBuild.ts`), tagged with the curve's entity.
 *
 * A flat curve's lines and circles come in exactly as lines and arcs.
 * Everything else (spirals, a polynomial curve, any piece with a profile or
 * a cant over it) is fitted by cubic Hermite interpolation of the curve's
 * points and tangents, each span halved until it stands within `tolerance`
 * of the curve at seven points inside it, and counted as fitted.
 * @internal
 */
import type { StepEntity } from '@commonplace-technologies/kernel/step-support';
import { headingRadians } from '@commonplace-technologies/kernel/step-support';
import type { AlignmentCurve } from './ifcAlignmentCurve';
import { IfcAlignmentCurves } from './ifcAlignmentCurve';
import { hypot2, hypot3, say, sentences } from '@commonplace-technologies/kernel/step-support';
import { getLinearRel } from '@commonplace-technologies/kernel/step-support';
import { IfcUnsupported, listOf, str, type IfcModel, type V3 } from './ifcModel';
import type { CurveSet, PathPiece3 } from './ifcSweptDisk';
import { libm } from '@commonplace-technologies/kernel/step-support';

/** The alignment classes whose Axis representation holds the curve, from the whole to its layouts. */
const LAYOUTS = ['IFCALIGNMENTCANT', 'IFCALIGNMENTVERTICAL', 'IFCALIGNMENTHORIZONTAL'];

/** The curve kinds an alignment's axis can be, the fullest first. */
/** Other curves an alignment's Axis may hold (a pre-release or exporter's own): read as lines and arcs. */
const OTHER = ['IFCINDEXEDPOLYCURVE', 'IFCPOLYLINE', 'IFCTRIMMEDCURVE'];

const RANK = ['IFCSEGMENTEDREFERENCECURVE', 'IFCGRADIENTCURVE', 'IFCCOMPOSITECURVE', 'IFCCURVESEGMENT'];

/** Halvings of one span at most: past this the span is kept as it is (a curve this far from smooth is refused upstream). */
const MAX_DEPTH = 24;

/** Fitted pieces at most in one curve: past this the curve is refused rather than drawn in millions of pieces. */
const MAX_PIECES = 100_000;

const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const dist = (a: V3, b: V3): number => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The point at `t` of the cubic Bézier `p0, c1, c2, p1` (de Casteljau's algorithm). */
function bezierAt(p0: V3, c1: V3, c2: V3, p1: V3, t: number): V3 {
    const a = lerp3(p0, c1, t), b = lerp3(c1, c2, t), c = lerp3(c2, p1, t);
    return lerp3(lerp3(a, b, t), lerp3(b, c, t), t);
}

/** The curve's point and its derivative by distance along the plan (the tangent scaled to a unit plan step). */
function pointAndRate(curve: AlignmentCurve, u: number): { p: V3; d: V3 } {
    const f = curve.frame(u);
    const h = hypot2(f.t[0], f.t[1]);
    return { p: f.p, d: [f.t[0] / h, f.t[1] / h, f.t[2] / h] };
}

/** Cubic Hermite spans over `[a, b]` within `tolerance` of the curve, appended to `out`. */
function fit(curve: AlignmentCurve, a: number, b: number, tolerance: number, out: PathPiece3[], depth = 0): void {
    const A = pointAndRate(curve, a), B = pointAndRate(curve, b);
    const h = b - a;
    const c1: V3 = [A.p[0] + (A.d[0] * h) / 3, A.p[1] + (A.d[1] * h) / 3, A.p[2] + (A.d[2] * h) / 3];
    const c2: V3 = [B.p[0] - (B.d[0] * h) / 3, B.p[1] - (B.d[1] * h) / 3, B.p[2] - (B.d[2] * h) / 3];
    let worst = 0;
    for (let k = 1; k < 8; k++) worst = Math.max(worst, dist(bezierAt(A.p, c1, c2, B.p, k / 8), curve.frame(a + (h * k) / 8).p));
    if (worst <= tolerance || depth >= MAX_DEPTH) {
        if (out.length >= MAX_PIECES) throw new IfcUnsupported(curve.what, sentences(say('ifc-why.too-many-pieces', { count: MAX_PIECES })));
        out.push({ from: A.p, to: B.p, bezier: [c1, c2] });
        return;
    }
    const m = (a + b) / 2;
    fit(curve, a, m, tolerance, out, depth + 1);
    fit(curve, m, b, tolerance, out, depth + 1);
}

/**
 * An alignment curve as wire pieces in its own frame: exact lines and arcs
 * where the curve is flat and its parents are lines or circles, fitted
 * cubics elsewhere (`fitted` counts them).
 * @internal
 */
function alignmentPath(curve: AlignmentCurve, tolerance: number): { path: PathPiece3[]; fitted: number } {
    if (curve.path) return { path: [...curve.path], fitted: 0 };
    const path: PathPiece3[] = [];
    let fitted = 0;
    if (!curve.graded) {
        for (const piece of curve.plan) {
            if (!(piece.length > tolerance)) continue;
            const s = piece.segment, a = s.at(0), b = s.at(piece.length);
            const from: V3 = [a.point[0], a.point[1], 0], to: V3 = [b.point[0], b.point[1], 0];
            if (s.parentKind === 'line') { path.push({ from, to }); continue; }
            if (s.parentKind === 'circle' && a.curvature !== 0) {
                const r = 1 / a.curvature;
                const center: V3 = [a.point[0] - libm.sin(headingRadians(a)) * r, a.point[1] + libm.cos(headingRadians(a)) * r, 0];
                path.push({ from, to, arc: { center, normal: [0, 0, Math.sign(r)], sweep: piece.length / Math.abs(r) } });
                continue;
            }
            const before = path.length;
            fit(curve, piece.from, piece.from + piece.length, tolerance, path);
            fitted += path.length - before;
        }
    } else {
        const breaks = curve.breaks;
        for (let k = 0; k + 1 < breaks.length; k++) {
            if (!(breaks[k + 1] - breaks[k] > tolerance)) continue;
            const before = path.length;
            fit(curve, breaks[k], breaks[k + 1], tolerance, path);
            fitted += path.length - before;
        }
    }
    // Pieces meet exactly: each starts where the last ended (the ends of one evaluation). One whose ends
    // then lie closer than the kernel welds points in a drawing of this size (two joints a hair apart, as
    // some files write them) is no piece: drawn, the kernel would weld its ends into one and refuse it.
    for (let k = 1; k < path.length; k++) path[k] = { ...path[k], from: path[k - 1].to };
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of path) for (const q of [p.from, p.to]) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], q[c]); hi[c] = Math.max(hi[c], q[c]); }
    const weld = Math.max(tolerance, getLinearRel() * hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
    const kept = path.filter((p, k) => p.arc || dist(p.from, p.to) > weld || (path.length === 1 && k === 0));
    fitted -= path.filter((p) => !kept.includes(p) && p.bezier).length;
    for (let k = 1; k < kept.length; k++) kept[k] = { ...kept[k], from: kept[k - 1].to };
    if (!kept.length) throw new IfcUnsupported(curve.what, sentences(say('ifc-why.alignment-curve-no-length')));
    return { path: kept, fitted };
}

/**
 * The curve that stands for an alignment: the fullest curve (cant, then
 * gradient, then plan) in its own Axis representation or those of the
 * layouts it nests (`IfcRelNests`). Null when it has none.
 * @internal
 */
export function alignmentAxis(g: IfcModel, alignment: StepEntity, nested: (id: number) => StepEntity[]): StepEntity | null {
    const axisItems = (product: StepEntity): StepEntity[] => {
        const pds = g.maybe(product.args[6]);
        if (!pds || pds.type !== 'IFCPRODUCTDEFINITIONSHAPE') return [];
        return listOf(pds.args[2]).map((r) => g.maybe(r))
            .filter((r): r is StepEntity => r?.type === 'IFCSHAPEREPRESENTATION' && str(r.args[1]).toUpperCase() === 'AXIS')
            .flatMap((r) => listOf(r.args[3]).map((it) => g.maybe(it)).filter((x): x is StepEntity => !!x && (IfcAlignmentCurves.reads(x) || OTHER.includes(x.type))));
    };
    const layouts = nested(alignment.id).filter((e) => LAYOUTS.includes(e.type));
    const all = [alignment, ...layouts].flatMap(axisItems);
    const rank = (e: StepEntity) => (RANK.includes(e.type) ? RANK.indexOf(e.type) : RANK.length);
    return all.sort((x, y) => rank(x) - rank(y))[0] ?? null;
}

/**
 * An alignment's axis as a curve set of one wire, tagged with the curve's
 * entity number.
 * @internal
 */
export function alignmentWire(curves: IfcAlignmentCurves, axis: StepEntity, tolerance: number): { set: CurveSet; fitted: number } {
    const { path, fitted } = alignmentPath(curves.curve(axis), tolerance);
    return { set: { what: 'curves', wires: [{ entity: axis.id, path }], points: [] }, fitted };
}
