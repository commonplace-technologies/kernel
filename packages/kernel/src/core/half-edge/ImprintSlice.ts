/**
 * A stretch of an imprint curve as a curve of its own (`Imprint.ts` cuts
 * a curve into the stretches each face holds).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { LINE_CURVE, isIntrinsicCircleTrim, type ArcCurve, type EdgeCurve, type EllipseCurve } from './EdgeCurve';
import { developedSubArc } from './DevelopedArcSplit';
import { sliceRowEdge } from './RowEdge';
import { splitCurveAt } from './CurvedEdgeOps';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { newHalfEdge, newVertex } from './KernelJournal';
import type { ImprintCurve } from './Imprint';

/** A curve of one edge, the shape `splitCurveAt` reads: a twinned pair in no mesh. */
function looseEdge(curve: EdgeCurve, a: Vector3, b: Vector3): HalfEdge {
    const va: Vertex = newVertex({ id: 'imprint-a', position: a.clone(), halfEdge: null });
    const vb: Vertex = newVertex({ id: 'imprint-b', position: b.clone(), halfEdge: null });
    const free = { next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve } as const;
    const h: HalfEdge = newHalfEdge({ id: 'imprint-h', vertex: vb, twin: null, ...free });
    h.twin = newHalfEdge({ id: 'imprint-t', vertex: va, twin: h, ...free });
    return h;
}

/**
 * The stretch `[t0, t1]` of `ic` as a curve of its own, from `p0` to `p1`
 * (its points at `t0`, `t1`, which the caller has placed). `null` when the
 * curve has no stretch of its own here.
 * @internal
 */
export function sliceImprintCurve(
    ic: ImprintCurve, t0: number, t1: number, p0: Vector3, p1: Vector3, mesh: HalfEdgeMesh,
): ImprintCurve | null {
    const c = ic.curve;
    if (t0 <= 0 && t1 >= 1) return { curve: c, start: p0.clone(), end: p1.clone() };
    if (c.type === 'line') return { curve: LINE_CURVE, start: p0.clone(), end: p1.clone() };
    if (c.type === 'arc') {
        const arc: ArcCurve = {
            ...c,
            center: c.center.clone(), normal: c.normal.clone(), refAxis: c.refAxis.clone(),
            startAngle: c.startAngle + t0 * c.sweepAngle,
            sweepAngle: (t1 - t0) * c.sweepAngle,
        };
        return { curve: arc, start: p0.clone(), end: p1.clone() };
    }
    if (c.type === 'ellipse') {
        const e: EllipseCurve = {
            ...c, center: c.center.clone(), axisU: c.axisU.clone(), axisV: c.axisV.clone(),
            startAngle: c.startAngle + t0 * c.sweepAngle,
            sweepAngle: (t1 - t0) * c.sweepAngle,
        };
        return { curve: e, start: p0.clone(), end: p1.clone() };
    }
    if (c.type === 'surface-intersection') {
        const impl = surfaceIntersectionImplOrNull();
        const s = impl?.slice(c, t0, t1, [p0, p1]) ?? null;
        return s ? { curve: s, start: p0.clone(), end: p1.clone() } : null;
    }
    if (c.type === 'trim-rim') {
        // A row is cut in its own `(u, v)` curve.
        const r = sliceRowEdge(c, t0, t1);
        return r ? { curve: r, start: p0.clone(), end: p1.clone() } : null;
    }
    if (c.type === 'patch-intersection') {
        // ADR-108 K4 — the chart's nodes inside the stretch, its ends
        // solved onto both surfaces at `p0`, `p1`.
        const impl = patchIntersectionImplOrNull();
        const s = impl?.slice(c, t0, t1, [p0, p1]) ?? null;
        return s ? { curve: s, start: s.points[0].clone(), end: s.points[s.points.length - 1].clone() } : null;
    }
    // ADR-026 4c-X — a developed (or geodesic) circle's stretch is a sweep span.
    if (isIntrinsicCircleTrim(c) && (c.offset ?? 0) === 0) {
        const u = c.uvCurve;
        return { curve: developedSubArc(c, u.startAngle + t0 * u.sweepAngle, (t1 - t0) * u.sweepAngle), start: p0.clone(), end: p1.clone() };
    }
    // A Bézier or a trim: split at `p1`, then the first piece at `p0`.
    let curve: EdgeCurve = c;
    let end = ic.end;
    if (t1 < 1) {
        const r = splitCurveAt(looseEdge(curve, ic.start, end), p1, mesh);
        if (!r) return null;
        curve = r.first;
        end = p1;
    }
    if (t0 > 0) {
        const r = splitCurveAt(looseEdge(curve, ic.start, end), p0, mesh);
        if (!r) return null;
        curve = r.second;
    }
    return { curve, start: p0.clone(), end: p1.clone() };
}
