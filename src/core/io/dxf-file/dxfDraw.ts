/**
 * A flat drawing drawn into a kernel model, in the plane `z = 0`, in
 * meters, with the kernel's own drawing verbs: lines and polylines,
 * circles and arcs (a polyline's bulges as arcs), whole ellipses, and
 * splines of degree 1 to 3 as cubic Béziers (split at their knots by
 * Boehm's knot insertion, quadratics raised to cubics). Ends that meet
 * weld, and a closed loop becomes a face, as when drawn by hand. What the
 * verbs cannot draw exactly (an elliptic arc short of a whole turn, a
 * rational spline or one above degree 3) is counted, not drawn; text is
 * left out.
 * @internal
 */
import type { MeshVerbContext } from '../../verbs/VerbCore';
import { drawPolyline } from '../../verbs/lineVerb';
import { drawCircle, drawEllipse } from '../../verbs/circleVerb';
import { drawCenterRadiusArc, drawCenterRadiusArcParams } from '../../verbs/arcVerb';
import { drawCurve } from '../../verbs/curveVerb';
import { hypot2 } from '../../math/hypot';
import { bulgeArc } from './dxfRead';
import type { DxfDrawing, DxfEntity, DxfPoint, DxfUnits } from './dxfTypes';

/** Meters per drawing unit. */
const METERS_PER: Record<Exclude<DxfUnits, 'unitless'>, number> = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254, ft: 0.3048 };

const TURN = 2 * Math.PI;

/**
 * What `drawDxfDrawing` drew: how many entities, those it could not draw
 * exactly by type, and the verbs' refusals (the entity's index and the
 * verb's sentence).
 * @internal
 */
export interface DxfDrawOutcome {
    drawn: number;
    notDrawn: Record<string, number>;
    refusals: { entity: number; message: string }[];
}

type Point3 = [number, number, number];

/**
 * A clamped spline split into its Bézier pieces: each interior knot
 * inserted (Boehm's algorithm) until its multiplicity is the degree.
 * @internal
 */
export function bezierPieces(degree: number, knots: readonly number[], controls: readonly DxfPoint[]): DxfPoint[][] {
    const U = [...knots];
    let P = controls.map((q) => [q[0], q[1]] as DxfPoint);
    const p = degree;
    const lo = U[p], hi = U[U.length - p - 1];
    const interior = [...new Set(U.filter((u) => u > lo && u < hi))];
    for (const u of interior) {
        for (;;) {
            const s = U.filter((x) => x === u).length;
            if (s >= p) break;
            let k = p;
            while (k + 1 < U.length - p - 1 && U[k + 1] <= u) k++;
            const Q: DxfPoint[] = [];
            for (let i = 0; i <= P.length; i++) {
                if (i <= k - p) Q.push(P[i]);
                else if (i <= k - s) {
                    const a = (u - U[i]) / (U[i + p] - U[i]);
                    Q.push([(1 - a) * P[i - 1][0] + a * P[i][0], (1 - a) * P[i - 1][1] + a * P[i][1]]);
                } else Q.push(P[i - 1]);
            }
            U.splice(k + 1, 0, u);
            P = Q;
        }
    }
    const pieces: DxfPoint[][] = [];
    for (let i = 0; i + p < P.length; i += p) pieces.push(P.slice(i, i + p + 1));
    return pieces;
}

/** A Bézier of degree 1 to 3 as the cubic it is. */
function cubicOf(b: readonly DxfPoint[]): [DxfPoint, DxfPoint, DxfPoint, DxfPoint] {
    const lerp = (u: DxfPoint, v: DxfPoint, t: number): DxfPoint => [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
    if (b.length === 4) return [b[0], b[1], b[2], b[3]];
    if (b.length === 3) return [b[0], lerp(b[0], b[1], 2 / 3), lerp(b[2], b[1], 2 / 3), b[2]];
    return [b[0], lerp(b[0], b[1], 1 / 3), lerp(b[0], b[1], 2 / 3), b[1]];
}

/**
 * Draw a flat drawing into the model of `ctx`, in the plane `z = 0`.
 * `units` says what a unitless drawing is in (millimeters when left out).
 * @internal
 */
export async function drawDxfDrawing(ctx: MeshVerbContext, drawing: DxfDrawing, options: { units?: Exclude<DxfUnits, 'unitless'> } = {}): Promise<DxfDrawOutcome> {
    const k = METERS_PER[drawing.units === 'unitless' ? options.units ?? 'mm' : drawing.units];
    const at = (p: DxfPoint): Point3 => [p[0] * k, p[1] * k, 0];
    const out: DxfDrawOutcome = { drawn: 0, notDrawn: {}, refusals: [] };
    const skip = (what: string) => { out.notDrawn[what] = (out.notDrawn[what] ?? 0) + 1; };

    const arc = (center: DxfPoint, radius: number, start: number, sweep: number) => drawCenterRadiusArc(ctx, drawCenterRadiusArcParams.parse({
        center: at(center), start: at([center[0] + radius * Math.cos(start), center[1] + radius * Math.sin(start)]), sweep,
    }));
    /** The verbs one entity takes. */
    const stepsOf = (e: DxfEntity): (() => Promise<{ ok: boolean; error?: { message: string } }>)[] | null => {
        switch (e.kind) {
            case 'line': return [() => drawPolyline(ctx, { points: [at(e.from), at(e.to)] })];
            case 'circle': return [() => drawCircle(ctx, { center: at(e.center), radius: e.radius * k, normal: [0, 0, 1] })];
            case 'arc': {
                let sweep = ((e.endAngle - e.startAngle) % TURN + TURN) % TURN;
                if (sweep === 0) sweep = TURN;
                if (sweep >= TURN) return [() => drawCircle(ctx, { center: at(e.center), radius: e.radius * k, normal: [0, 0, 1] })];
                return [() => arc(e.center, e.radius, e.startAngle, sweep)];
            }
            case 'ellipse': {
                const whole = Math.abs(e.endParam - e.startParam) >= TURN;
                if (!whole) return null;
                const len = hypot2(e.majorAxis[0], e.majorAxis[1]);
                return [() => drawEllipse(ctx, { center: at(e.center), axis: [e.majorAxis[0] * k, e.majorAxis[1] * k, 0], secondRadius: len * e.ratio * k, normal: [0, 0, 1] })];
            }
            case 'spline': {
                if ((e.weights && e.weights.some((w) => w !== e.weights![0])) || e.degree < 1 || e.degree > 3) return null;
                const pieces = bezierPieces(e.degree, e.knots, e.controls);
                if (e.degree === 1) return [() => drawPolyline(ctx, { points: pieces.map((b) => at(b[0])).concat([at(pieces[pieces.length - 1][1])]) })];
                return pieces.map((b) => () => drawCurve(ctx, { controls: cubicOf(b).map(at) as [Point3, Point3, Point3, Point3] }));
            }
            case 'polyline': {
                const pts = e.points.filter((q, i) => i === 0 || q[0] !== e.points[i - 1][0] || q[1] !== e.points[i - 1][1]);
                if (pts.length < 2) return [];
                if (!(e.bulges ?? []).some((b) => b !== 0)) return [() => drawPolyline(ctx, { points: pts.map(at), closed: e.closed && pts.length > 2 })];
                const n = e.closed ? e.points.length : e.points.length - 1;
                const steps: (() => Promise<{ ok: boolean; error?: { message: string } }>)[] = [];
                for (let i = 0; i < n; i++) {
                    const p = e.points[i], q = e.points[(i + 1) % e.points.length], b = e.bulges?.[i] ?? 0;
                    if (p[0] === q[0] && p[1] === q[1]) continue;
                    if (b === 0) steps.push(() => drawPolyline(ctx, { points: [at(p), at(q)] }));
                    else { const a = bulgeArc(p, q, b); steps.push(() => arc(a.center, a.radius, a.start, a.sweep)); }
                }
                return steps;
            }
            case 'text': return [];
        }
    };

    for (const [i, e] of drawing.entities.entries()) {
        const steps = stepsOf(e);
        if (steps === null) {
            skip(e.kind === 'ellipse' ? 'elliptic arc' : 'spline (rational or above degree 3)');
            continue;
        }
        if (steps.length === 0) continue;
        let ok = true;
        for (const step of steps) {
            const r = await step();
            if (!r.ok) { ok = false; out.refusals.push({ entity: i, message: r.error?.message ?? 'refused' }); }
        }
        if (ok) out.drawn++;
    }
    return out;
}
