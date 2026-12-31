/**
 * ADR-108 K5 — the curves of a section cut: each `intersectPlaneFace`
 * record placed in the world and evaluated, sampled within a chord
 * deviation, stitched into closed loops, and a loop's exact area.
 *
 * `SectionCut.ts` cuts the bodies and orients the loops; this module holds
 * what it does with one record or one set of records.
 * @internal
 */
import { Vector3, type Matrix4Elements } from '../math/linear';
import type { PlaneFaceCurve } from '../math/PlaneFaceIntersection';
import { renderDeviationFor } from '../half-edge/RenderDeviation';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { PARAM_RESOLUTION, RESOLUTION_REL } from '../math/tolerances/basis';
import { SECTION_JOIN_NEAR_REL, SECTION_JOIN_WIDE_REL, SECTION_QUADRATURE_REL, SECTION_TRACE_DIFF_STEP } from '../math/tolerances/scene';
import { distToSegment } from './SectionCutRings';
import * as libm from '../math/fdlibm';

// ─── Types ───────────────────────────────────────────────────────────

/**
 * Work counters for the cost tests (count-based, never wall-clock):
 * `faceSolves` is the number of `intersectPlaneFace` calls, `samples` the
 * number of curve points evaluated for rings and traces, `shiftedCuts` the
 * number of degenerate cuts whose on-plane curves did not close and were
 * taken a hair off the plane instead.
 * @internal
 */
export const SECTION_CUT_STATS = { faceSolves: 0, samples: 0, shiftedCuts: 0 };

/**
 * An ellipse or circle arc of a cut, world space:
 * `center + cos θ·axisU + sin θ·axisV`, `θ = startAngle + s·sweepAngle`
 * (radians).
 * @internal
 */
export interface SectionConic {
    center: Vector3;
    axisU: Vector3;
    axisV: Vector3;
    startAngle: number;
    sweepAngle: number;
}

/**
 * One curve of a section loop: where the cut meets one face, in the loop's
 * direction.
 * @internal
 */
export interface SectionCurve {
    faceId: string;
    /** The `intersectPlaneFace` record, in the body's own frame. */
    record: PlaneFaceCurve;
    /** The loop runs the record from `s = 1` to `s = 0`. */
    reversed: boolean;
    /** The point at `s ∈ [0, 1]` in the loop's direction, world space. */
    point(s: number): Vector3;
    /** `d point / ds`, world space. */
    derivative(s: number): Vector3;
    /** The exact ellipse or circle arc, world space, in the loop's direction. */
    conic: SectionConic | null;
}

/**
 * A closed loop of a section: the outline of a filled region, or a hole.
 * @internal
 */
export interface SectionLoop {
    /** The cut body's index. */
    body: number;
    curves: SectionCurve[];
    /**
     * The loop sampled within the deviation, world space: each node (where
     * two curves meet) once, then the curve's interior samples.
     */
    points: Vector3[];
    /** `+1`: counter-clockwise in the cut's frame (material); `−1`: a hole. */
    orientation: 1 | -1;
}

// ─── Placement ───────────────────────────────────────────────────────

/**
 * `L·d`: the linear part of `M` applied to a free vector.
 * @internal
 */
export function linearPart(M: Matrix4Elements, d: Vector3): Vector3 {
    const e = M.elements;
    return new Vector3(
        e[0] * d.x + e[4] * d.y + e[8] * d.z,
        e[1] * d.x + e[5] * d.y + e[9] * d.z,
        e[2] * d.x + e[6] * d.y + e[10] * d.z,
    );
}

/**
 * The world plane `n·X = n·P` in the body's frame: `(Lᵀn)·x = n·P − n·t`.
 * Null when the placement collapses the plane's direction.
 * @internal
 */
export function localPlaneOf(M: Matrix4Elements, point: Vector3, normal: Vector3): { point: Vector3; normal: Vector3 } | null {
    const e = M.elements;
    const n = normal;
    const nl = new Vector3(
        e[0] * n.x + e[1] * n.y + e[2] * n.z,
        e[4] * n.x + e[5] * n.y + e[6] * n.z,
        e[8] * n.x + e[9] * n.y + e[10] * n.z,
    );
    const l2 = nl.lengthSq();
    if (!(l2 > 0) || !Number.isFinite(l2)) return null;
    const d = n.dot(point) - (n.x * e[12] + n.y * e[13] + n.z * e[14]);
    return { point: nl.clone().multiplyScalar(d / l2), normal: nl };
}

// ─── A record, evaluated ─────────────────────────────────────────────

/** `d point / ds` of a record in its own frame (closed form where there is one). */
function recordDerivative(rec: PlaneFaceCurve, s: number): Vector3 {
    switch (rec.kind) {
        case 'segment':
        case 'ruling':
            // Both are linear in `s` (a ruling is linear in `v`).
            return rec.end.clone().sub(rec.start);
        case 'ellipse':
        case 'circle': {
            const th = rec.startAngle + s * rec.sweepAngle;
            return rec.axisU.clone().multiplyScalar(-libm.sin(th) * rec.sweepAngle)
                .addScaledVector(rec.axisV, libm.cos(th) * rec.sweepAngle);
        }
        case 'conic-rational-bezier': {
            const n = rec.pieces.length;
            const x = Math.min(n, Math.max(0, s * n));
            const i = Math.min(n - 1, Math.floor(x));
            const t = x - i, mt = 1 - t;
            const { controls: [P0, P1, P2], weights: [w0, w1, w2] } = rec.pieces[i];
            const b = [mt * mt * w0, 2 * mt * t * w1, t * t * w2];
            const db = [-2 * mt * w0, (2 - 4 * t) * w1, 2 * t * w2];
            const W = b[0] + b[1] + b[2], dW = db[0] + db[1] + db[2];
            const N = P0.clone().multiplyScalar(b[0]).addScaledVector(P1, b[1]).addScaledVector(P2, b[2]);
            const dN = P0.clone().multiplyScalar(db[0]).addScaledVector(P1, db[1]).addScaledVector(P2, db[2]);
            return dN.multiplyScalar(W).addScaledVector(N, -dW).multiplyScalar(n / (W * W));
        }
        default: {
            // A traced section: a five-point central difference inside
            // [0, 1], a one-sided three-point one at the ends.
            const h = SECTION_TRACE_DIFF_STEP;
            if (s - 2 * h >= 0 && s + 2 * h <= 1) {
                return rec.point(s - 2 * h).multiplyScalar(1)
                    .addScaledVector(rec.point(s - h), -8)
                    .addScaledVector(rec.point(s + h), 8)
                    .addScaledVector(rec.point(s + 2 * h), -1)
                    .multiplyScalar(1 / (12 * h));
            }
            const sgn = s - 2 * h < 0 ? 1 : -1;
            return rec.point(s).multiplyScalar(-3)
                .addScaledVector(rec.point(s + sgn * h), 4)
                .addScaledVector(rec.point(s + 2 * sgn * h), -1)
                .multiplyScalar(sgn / (2 * h));
        }
    }
}

/** The record's exact conic, world space, in the loop's direction; null if it is not one. */
function worldConic(rec: PlaneFaceCurve, reversed: boolean, M: Matrix4Elements): SectionConic | null {
    if (rec.kind !== 'ellipse' && rec.kind !== 'circle') return null;
    return {
        center: rec.center.clone().applyMatrix4(M),
        axisU: linearPart(M, rec.axisU),
        axisV: linearPart(M, rec.axisV),
        startAngle: reversed ? rec.startAngle + rec.sweepAngle : rec.startAngle,
        sweepAngle: reversed ? -rec.sweepAngle : rec.sweepAngle,
    };
}

/**
 * A record placed by `M` and run in the loop's direction.
 * @internal
 */
export function sectionCurve(faceId: string, rec: PlaneFaceCurve, reversed: boolean, M: Matrix4Elements): SectionCurve {
    const at = (s: number) => (reversed ? 1 - s : s);
    return {
        faceId, record: rec, reversed,
        point: (s) => rec.point(at(s)).applyMatrix4(M),
        derivative: (s) => {
            const d = linearPart(M, recordDerivative(rec, at(s)));
            return reversed ? d.negate() : d;
        },
        conic: worldConic(rec, reversed, M),
    };
}

// ─── Sampling ────────────────────────────────────────────────────────

/** Deepest bisection of a curve's samples. */
const MAX_SAMPLE_DEPTH = 20;
/** Points a section curve's own size is read from ({@link curveOwnDeviation}). */
const SIZE_PROBES = 16;

/**
 * How many pieces a record needs at least before the deviation test (so a
 * closed curve is not read as its chord).
 * @internal
 */
export function minSegmentsOf(rec: PlaneFaceCurve): number {
    switch (rec.kind) {
        case 'segment':
        case 'ruling':
            return 1;
        case 'ellipse':
        case 'circle':
            return Math.max(2, Math.ceil(Math.abs(rec.sweepAngle) / (Math.PI / 4)));
        case 'conic-rational-bezier':
            return Math.max(2, 2 * rec.pieces.length);
        default:
            return rec.closed ? 8 : 4;
    }
}

/**
 * A circle's or an ellipse's world size, its larger semi-diameter under
 * `M`; `undefined` for any other record.
 * @internal
 */
export function conicSizeOf(rec: PlaneFaceCurve, M: Matrix4Elements): number | undefined {
    if (rec.kind !== 'circle' && rec.kind !== 'ellipse') return undefined;
    const c = rec.center.clone().applyMatrix4(M);
    const u = rec.center.clone().add(rec.axisU).applyMatrix4(M).sub(c).length();
    const v = rec.center.clone().add(rec.axisV).applyMatrix4(M).sub(c).length();
    return Math.max(u, v);
}

/**
 * The curve's own render deviation (`renderDeviationFor` of half the box
 * diagonal of its points), so a section of a model and of its scaled copy
 * sample alike.
 */
function curveOwnDeviation(f: (s: number) => Vector3, size?: number): number {
    // A circle or an ellipse is sized by its radius, as its edges are
    // (`RenderDeviation.curveWorldSize`), not by its arc's box.
    if (size !== undefined && size > 0) return renderDeviationFor(size);
    const pts: Vector3[] = [];
    for (let i = 0; i <= SIZE_PROBES; i++) pts.push(f(i / SIZE_PROBES));
    return renderDeviationFor(scaleFor(pts) / 2);
}

/**
 * The curve's samples within `deviation` of it (every chord's midpoint
 * test, by bisection), as parameters with their points, `s = 0` and
 * `s = 1` included. `deviation` unset: the curve's own.
 * @internal
 */
export function sampleCurve(
    f: (s: number) => Vector3, dev: number | undefined, minSegments: number, size?: number,
): { s: number; p: Vector3 }[] {
    const deviation = dev ?? curveOwnDeviation(f, size);
    const ev = (s: number) => { SECTION_CUT_STATS.samples++; return f(s); };
    const out: { s: number; p: Vector3 }[] = [];
    const step = 1 / minSegments;
    const rec = (a: number, b: number, pa: Vector3, pb: Vector3, depth: number) => {
        if (depth >= MAX_SAMPLE_DEPTH) return;
        const m = (a + b) / 2;
        const pm = ev(m);
        const split = b - a > step * (1 + PARAM_RESOLUTION) || distToSegment(pm, pa, pb) > deviation;
        if (!split) return;
        rec(a, m, pa, pm, depth + 1);
        out.push({ s: m, p: pm });
        rec(m, b, pm, pb, depth + 1);
    };
    const p0 = ev(0), p1 = ev(1);
    out.push({ s: 0, p: p0 });
    rec(0, 1, p0, p1, 0);
    out.push({ s: 1, p: p1 });
    return out;
}

// ─── Stitching ───────────────────────────────────────────────────────

/** Node-join bands, × the component's extent: tried in order. */
const JOIN_REL = [RESOLUTION_REL, SECTION_JOIN_NEAR_REL, SECTION_JOIN_WIDE_REL];

/**
 * One record and the face it came from, with its ends.
 * @internal
 */
export interface RawCurve {
    rec: PlaneFaceCurve;
    faceId: string;
    p0: Vector3;
    p1: Vector3;
}

/**
 * One record in a loop, and which way the loop runs it.
 * @internal
 */
export interface LoopPart {
    raw: RawCurve;
    reversed: boolean;
    /** The node the part starts at (body frame); null for a closed record. */
    start: Vector3 | null;
}

/** Points within `band` of each other, as one node (the first seen). */
class NodeGrid {
    readonly nodes: Vector3[] = [];
    /** Cells by their integer coordinates, i then j then k: no key strings. */
    private readonly cells = new Map<number, Map<number, Map<number, number[]>>>();
    private readonly band: number;
    constructor(band: number) {
        this.band = band;
    }

    private cell(i: number, j: number, k: number): number[] | undefined {
        return this.cells.get(i)?.get(j)?.get(k);
    }

    find(p: Vector3): number {
        const c = this.band * 2;
        const i = Math.floor(p.x / c), j = Math.floor(p.y / c), k = Math.floor(p.z / c);
        for (let di = -1; di <= 1; di++) {
            const plane = this.cells.get(i + di);
            if (!plane) continue;
            for (let dj = -1; dj <= 1; dj++) {
                const row = plane.get(j + dj);
                if (!row) continue;
                for (let dk = -1; dk <= 1; dk++) {
                    const list = row.get(k + dk);
                    if (!list) continue;
                    for (const n of list) {
                        if (this.nodes[n].distanceTo(p) <= this.band) return n;
                    }
                }
            }
        }
        const id = this.nodes.length;
        this.nodes.push(p.clone());
        const list = this.cell(i, j, k);
        if (list) list.push(id);
        else {
            let plane = this.cells.get(i);
            if (!plane) this.cells.set(i, plane = new Map());
            let row = plane.get(j);
            if (!row) plane.set(j, row = new Map());
            row.set(k, [id]);
        }
        return id;
    }
}

/**
 * Join the curves into closed loops, or null when they do not close. Ends
 * join within `1e-9 × scale`, widened to `1e-7` and `1e-6` only if a node
 * is left with an odd number of curves; each node is one point, the first
 * evaluation of it.
 * @internal
 */
export function stitch(raws: readonly RawCurve[], scale: number): LoopPart[][] | null {
    const loops: LoopPart[][] = [];
    const open: RawCurve[] = [];
    for (const r of raws) {
        if (r.rec.closed) loops.push([{ raw: r, reversed: false, start: null }]);
        else open.push(r);
    }
    if (open.length === 0) return loops;
    for (const rel of JOIN_REL) {
        const band = rel * scale;
        const grid = new NodeGrid(band);
        // A curve shorter than the band is a touch at a node, not a curve.
        const kept = open.filter((r) => r.p0.distanceTo(r.p1) > band || r.rec.point(0.5).distanceTo(r.p0) > band);
        const n0 = kept.map((r) => grid.find(r.p0));
        const n1 = kept.map((r) => grid.find(r.p1));
        const incident: number[][] = grid.nodes.map(() => []);
        kept.forEach((_, i) => { incident[n0[i]].push(i); incident[n1[i]].push(i); });
        if (incident.some((l) => l.length % 2 !== 0)) continue;
        const used = kept.map(() => false);
        const out: LoopPart[][] = [];
        let ok = true;
        for (let i = 0; i < kept.length && ok; i++) {
            if (used[i]) continue;
            used[i] = true;
            const home = n0[i];
            const loop: LoopPart[] = [{ raw: kept[i], reversed: false, start: grid.nodes[home] }];
            let cur = n1[i];
            for (let guard = 0; cur !== home; guard++) {
                const j = guard > kept.length ? undefined : incident[cur].find((k) => !used[k]);
                if (j === undefined) { ok = false; break; }
                used[j] = true;
                if (n0[j] === cur) {
                    loop.push({ raw: kept[j], reversed: false, start: grid.nodes[cur] });
                    cur = n1[j];
                } else {
                    loop.push({ raw: kept[j], reversed: true, start: grid.nodes[cur] });
                    cur = n0[j];
                }
            }
            if (ok) out.push(loop);
        }
        if (ok) return [...loops, ...out];
    }
    return null;
}

// ─── Area ────────────────────────────────────────────────────────────

/** Composite 8-point Gauss–Legendre on [−1, 1]. */
const GL_X = [
    -0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498,
    0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363,
];
const GL_W = [
    0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620,
    0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763,
];

/**
 * The exact signed area a loop encloses in a frame (positive
 * counter-clockwise): Green's theorem, `½∮(x dy − y dx)`, integrated on
 * each curve by composite Gauss–Legendre quadrature with the curve's own
 * derivative, refined until two levels agree. Independent of the loop's
 * samples.
 * @internal
 */
export function sectionLoopArea(loop: SectionLoop, frame: { origin: Vector3; xAxis: Vector3; yAxis: Vector3 }): number {
    const O = loop.points[0] ?? frame.origin;
    let scale = 0;
    for (const p of loop.points) scale = Math.max(scale, p.distanceTo(O));
    let total = 0;
    for (const c of loop.curves) {
        const f = (s: number) => {
            const p = c.point(s).sub(O), d = c.derivative(s);
            const x = p.dot(frame.xAxis), y = p.dot(frame.yAxis);
            return 0.5 * (x * d.dot(frame.yAxis) - y * d.dot(frame.xAxis));
        };
        const integrate = (K: number) => {
            let sum = 0;
            for (let k = 0; k < K; k++) {
                const a = k / K, h = 1 / K;
                for (let g = 0; g < GL_X.length; g++) sum += GL_W[g] * (h / 2) * f(a + (h / 2) * (GL_X[g] + 1));
            }
            return sum;
        };
        let prev = integrate(4);
        for (let K = 8; K <= 4096; K *= 2) {
            const cur = integrate(K);
            const done = Math.abs(cur - prev) <= SECTION_QUADRATURE_REL * Math.max(scale * scale, Math.abs(cur));
            prev = cur;
            if (done) break;
        }
        total += prev;
    }
    return total;
}
