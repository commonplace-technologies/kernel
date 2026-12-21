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
import { radiansOperand } from '@commonplace-technologies/kernel/step-support';
import type { MeshVerbContext } from '@commonplace-technologies/kernel/step-support';
import { drawPolyline } from '@commonplace-technologies/kernel/step-support';
import { drawCircle, drawEllipse } from '@commonplace-technologies/kernel/step-support';
import { drawCenterRadiusArc, drawCenterRadiusArcParams } from '@commonplace-technologies/kernel/step-support';
import { drawCurve } from '@commonplace-technologies/kernel/step-support';
import { hypot2 } from '@commonplace-technologies/kernel/step-support';
import { RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { bulgeArc } from './dxfRead';
import type { DxfDrawing, DxfEntity, DxfPoint, DxfUnits } from './dxfTypes';
import type { Writable } from '@commonplace-technologies/kernel/step-support';
import { METERS_PER_LENGTH_UNIT } from '@commonplace-technologies/kernel/step-support';
import { withDeprecatedNames } from '@commonplace-technologies/kernel/step-support';

/** Meters per drawing unit. */
const METERS_PER: Readonly<Record<Exclude<DxfUnits, 'unitless'>, number>> = METERS_PER_LENGTH_UNIT;

const TURN = 2 * Math.PI;

/**
 * What `drawDxfDrawing` drew: how many entities, those it could not draw
 * exactly by type, and the verbs' refusals (the entity's index and the
 * verb's sentence).
 * @internal
 */
export interface DxfDrawOutcome {
    /** How many entities were drawn. */
    readonly drawnCount: number;
    /** The earlier name of `drawnCount`, kept until 0.2.0. @deprecated Use `drawnCount`. */
    readonly drawn: number;
    /** Entities that could not be drawn exactly, counted by type. Text is not drawn either, and is not counted. */
    readonly notDrawn: Record<string, number>;
    /** Entities a drawing verb refused. */
    readonly refusals: readonly {
        /** The entity's index in the drawing's `entities`. */
        readonly entity: number;
        /** The verb's sentence saying why it refused. */
        readonly message: string;
    }[];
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
 * A spline's cubic pieces as they can be drawn: a piece whose points all
 * stand at one point (a control point repeated past the degree) left out,
 * and a piece whose ends meet (a closed loop in one piece) split in two
 * halves by de Casteljau subdivision, which draw as one curve each.
 * Points within {@link RESOLUTION_REL} of the spline's extent are one.
 * @internal
 */
export function drawableCubics(cubics: readonly (readonly [DxfPoint, DxfPoint, DxfPoint, DxfPoint])[]): [DxfPoint, DxfPoint, DxfPoint, DxfPoint][] {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of cubics) for (const p of c) { minX = Math.min(minX, p[0]); minY = Math.min(minY, p[1]); maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]); }
    const same = RESOLUTION_REL * Math.max(hypot2(maxX - minX, maxY - minY), Math.abs(minX), Math.abs(minY), Math.abs(maxX), Math.abs(maxY));
    const at = (u: DxfPoint, v: DxfPoint) => hypot2(u[0] - v[0], u[1] - v[1]) <= same;
    const mid = (u: DxfPoint, v: DxfPoint): DxfPoint => [(u[0] + v[0]) / 2, (u[1] + v[1]) / 2];
    const out: [DxfPoint, DxfPoint, DxfPoint, DxfPoint][] = [];
    for (const [p0, p1, p2, p3] of cubics) {
        if (at(p0, p1) && at(p0, p2) && at(p0, p3)) continue;
        if (!at(p0, p3)) { out.push([p0, p1, p2, p3]); continue; }
        const a = mid(p0, p1), b = mid(p1, p2), c = mid(p2, p3), d = mid(a, b), e = mid(b, c), m = mid(d, e);
        out.push([p0, a, d, m], [m, e, c, p3]);
    }
    return out;
}

/**
 * Draw a flat drawing into the model of `ctx`, in the plane `z = 0`.
 * `units` says what a unitless drawing is in (millimeters when left out).
 * @internal
 */
export async function drawDxfDrawing(ctx: MeshVerbContext, drawing: DxfDrawing, options: { units?: Exclude<DxfUnits, 'unitless'> } = {}): Promise<DxfDrawOutcome> {
    const k = METERS_PER[drawing.units === 'unitless' ? options.units ?? 'mm' : drawing.units];
    const at = (p: DxfPoint): Point3 => [p[0] * k, p[1] * k, 0];
    const out: Omit<Writable<DxfDrawOutcome>, 'drawn'> = { drawnCount: 0, notDrawn: {}, refusals: [] };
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
                const a0 = radiansOperand(e, 'startDegrees', 'startAngle')!, a1 = radiansOperand(e, 'endDegrees', 'endAngle')!;
                let sweep = ((a1 - a0) % TURN + TURN) % TURN;
                if (sweep === 0) sweep = TURN;
                if (sweep >= TURN) return [() => drawCircle(ctx, { center: at(e.center), radius: e.radius * k, normal: [0, 0, 1] })];
                return [() => arc(e.center, e.radius, a0, sweep)];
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
                if (e.degree === 1) {
                    const corners = [...pieces.map((b) => b[0]), pieces[pieces.length - 1][1]].filter((q, i, all) => i === 0 || q[0] !== all[i - 1][0] || q[1] !== all[i - 1][1]);
                    return corners.length < 2 ? [] : [() => drawPolyline(ctx, { points: corners.map(at) })];
                }
                return drawableCubics(pieces.map(cubicOf)).map((b) => () => drawCurve(ctx, { controls: b.map(at) as [Point3, Point3, Point3, Point3] }));
            }
            case 'polyline': {
                const pts = e.points.filter((q, i) => i === 0 || q[0] !== e.points[i - 1][0] || q[1] !== e.points[i - 1][1]);
                // A closed polyline whose file repeats its first point at the end closes once.
                while (e.closed && pts.length > 1 && pts[pts.length - 1][0] === pts[0][0] && pts[pts.length - 1][1] === pts[0][1]) pts.pop();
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
            skip(/* internal */ e.kind === 'ellipse' ? 'elliptic arc' : 'spline (rational or above degree 3)');
            continue;
        }
        if (steps.length === 0) continue;
        let ok = true;
        for (const step of steps) {
            const r = await step();
            if (!r.ok) { ok = false; out.refusals.push({ entity: i, message: r.error?.message ?? 'refused' }); }
        }
        if (ok) out.drawnCount++;
    }
    return withDeprecatedNames(out, { drawn: 'drawnCount' });
}
