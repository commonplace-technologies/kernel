/**
 * Plan 202 K1 and K3:
 * every edge curve read as one of five edge carriers, and the two trim
 * kinds read as one carrier, a curve on a surface, in two bindings.
 *
 * - `surface-trim` names its host face by id and reads the surface off it;
 * - `trim-rim` carries the host's rail pair by value.
 *
 * Both are `S(uv(t)) + offset·N(uv(t))` on the host. Readers that only ask
 * "is this curve read off a surface?" or "what is its `(u, v)` curve and
 * offset?" go through {@link isSurfaceBorne} and {@link curveOnSurfaceOf}
 * instead of naming the kinds. A view, not a representation: nothing is
 * stored, and the kinds stay what the document saves.
 *
 * Type-only imports: a leaf, safe on the first-paint path.
 * @internal
 */
import type { EdgeCurve, SurfaceTrim, UVArc, UVLine } from './EdgeCurve';
import type { RailPairValue, RailTrimRim } from '../math/RailPairEval';
import * as libm from '../math/fdlibm';

/**
 * The five edge carriers (conics stay split into `arc` and `ellipse`
 * readers until K9; the carrier is one).
 * @internal
 */
export type CurveCarrierKind = 'line' | 'conic' | 'nurbs-curve' | 'curve-on-surface' | 'intersection';

/**
 * The carrier of each edge-curve kind. A `Record` over the kind union, so
 * a new kind does not compile until it is given a carrier.
 * @internal
 */
export const EDGE_KIND_CARRIER: Record<EdgeCurve['type'], CurveCarrierKind> = {
    'line': 'line',
    'arc': 'conic',
    'ellipse': 'conic',
    'bezier-cubic': 'nurbs-curve',
    'rational-bezier-cubic': 'nurbs-curve',
    'bezier-general': 'nurbs-curve',
    'rational-bezier-general': 'nurbs-curve',
    'surface-trim': 'curve-on-surface',
    'trim-rim': 'curve-on-surface',
    'surface-intersection': 'intersection',
    'patch-intersection': 'intersection',
};

/**
 * The carrier an edge curve is on. An absent curve is a line.
 * @internal
 */
export function curveCarrierKind(curve: Pick<EdgeCurve, 'type'> | null | undefined): CurveCarrierKind {
    return curve ? EDGE_KIND_CARRIER[curve.type] : 'line';
}

/**
 * The kinds on the `curve-on-surface` carrier.
 * @internal
 */
export type CurveOnSurfaceKind = SurfaceTrim | RailTrimRim;

/**
 * The type tags of the kinds read off one or two surfaces: the
 * `curve-on-surface` and `intersection` carriers.
 * @internal
 */
export type SurfaceBorneType = 'surface-trim' | 'trim-rim' | 'surface-intersection' | 'patch-intersection';

/**
 * Is this curve read off a surface (a trim) or two (an intersection),
 * with no closed form of its own in space? Such a curve lies on its
 * faces already: it is never welded, imprinted again or handed to a
 * space-curve solver as is.
 * @internal
 */
export function isSurfaceBorne<T extends { type: string }>(c: T): c is Extract<T, { type: SurfaceBorneType }> {
    return c.type === 'surface-trim' || c.type === 'trim-rim'
        || c.type === 'surface-intersection' || c.type === 'patch-intersection';
}

/**
 * Is this curve on the `curve-on-surface` carrier (either trim kind)?
 * @internal
 */
export function isCurveOnSurface<T extends { type: string }>(c: T): c is Extract<T, { type: 'surface-trim' | 'trim-rim' }> {
    return c.type === 'surface-trim' || c.type === 'trim-rim';
}

/**
 * Is this curve on the `intersection` carrier: the curve two surfaces
 * share, as a chart of nodes `[u, v, s, t]` on both (`surface-intersection`
 * on two rail pairs, `patch-intersection` with a grid surface)?
 * @internal
 */
export function isIntersection<T extends { type: string }>(c: T): c is Extract<T, { type: 'surface-intersection' | 'patch-intersection' }> {
    return c.type === 'surface-intersection' || c.type === 'patch-intersection';
}

/**
 * Is this curve read off surfaces it carries by value: an intersection
 * (both surfaces travel with it) or a trim rim (its host does)? Such a
 * curve needs no mesh to evaluate, only its lazy evaluator, and is read
 * through it, never along its chord. A `surface-trim` (host by id) is the
 * one surface-borne kind that is not.
 * @internal
 */
export function isByValueSurfaceBorne<T extends { type: string }>(c: T): c is Extract<T, { type: 'surface-intersection' | 'patch-intersection' | 'trim-rim' }> {
    return isIntersection(c) || c.type === 'trim-rim';
}

/**
 * Where a curve on a surface finds its host: a face of the mesh, by id,
 * or a rail pair it carries by value.
 * @internal
 */
export type CurveOnSurfaceHost =
    | { binding: 'by-id'; hostFaceId: string }
    | { binding: 'by-value'; rails: RailPairValue };

/**
 * A curve on a surface, read the same way for both kinds: its `(u, v)`
 * curve, its normal offset (0 when absent) and its host. The objects are
 * the curve's own, not copies.
 * @internal
 */
export interface CurveOnSurface {
    uvCurve: SurfaceTrim['uvCurve'];
    offset: number;
    host: CurveOnSurfaceHost;
}

/**
 * The curve-on-surface view of a trim, or `null` for any other kind.
 * @internal
 */
export function curveOnSurfaceOf(c: Pick<EdgeCurve, 'type'>): CurveOnSurface | null {
    const e = c as EdgeCurve;
    if (e.type === 'surface-trim') {
        return { uvCurve: e.uvCurve, offset: e.offset ?? 0, host: { binding: 'by-id', hostFaceId: e.hostFaceId } };
    }
    if (e.type === 'trim-rim') {
        return { uvCurve: e.uvCurve, offset: e.offset, host: { binding: 'by-value', rails: e.host } };
    }
    return null;
}

/**
 * A `uv-line` or `uv-arc`: the `(u, v)` curves a curve on a surface reads
 * the same way in either binding (a developed arc or geodesic circle is
 * read through its host's development or metric instead).
 * @internal
 */
export type PlainUVCurve = UVLine | UVArc;

/**
 * The `(u, v)` of a plain `(u, v)` curve at its parameter `t`: a line by
 * interpolation, an arc as `center + radius·(cos, sin)` of
 * `startAngle + t·sweepAngle`.
 * @internal
 */
export function uvCurveAt(uv: PlainUVCurve, t: number): [number, number] {
    if (uv.type === 'uv-line') {
        return [uv.start[0] + (uv.end[0] - uv.start[0]) * t, uv.start[1] + (uv.end[1] - uv.start[1]) * t];
    }
    const angle = uv.startAngle + t * uv.sweepAngle;
    return [uv.center[0] + uv.radius * libm.cos(angle), uv.center[1] + uv.radius * libm.sin(angle)];
}

/**
 * The stretch `[t0, t1]` of a plain `(u, v)` curve, as a curve of the same
 * type: a line cut by interpolation at both ends, an arc by its angle.
 * Exact; the arrays are new.
 * @internal
 */
export function sliceUVCurve<T extends PlainUVCurve>(uv: T, t0: number, t1: number): T {
    if (uv.type === 'uv-line') {
        return { type: 'uv-line', start: uvCurveAt(uv, t0), end: uvCurveAt(uv, t1) } as PlainUVCurve as T;
    }
    const arc = uv as UVArc;
    return {
        ...arc,
        center: [arc.center[0], arc.center[1]],
        startAngle: arc.startAngle + t0 * arc.sweepAngle,
        sweepAngle: (t1 - t0) * arc.sweepAngle,
    } as PlainUVCurve as T;
}

/**
 * A plain `(u, v)` curve cut at `t` into two of the same type that meet
 * there. A line's outer ends are the curve's own, copied; an arc's pieces
 * share its circle.
 * @internal
 */
export function splitUVCurve<T extends PlainUVCurve>(uv: T, t: number): [T, T] {
    if (uv.type === 'uv-line') {
        const mid = uvCurveAt(uv, t);
        return [
            { type: 'uv-line', start: [uv.start[0], uv.start[1]], end: [mid[0], mid[1]] } as PlainUVCurve as T,
            { type: 'uv-line', start: [mid[0], mid[1]], end: [uv.end[0], uv.end[1]] } as PlainUVCurve as T,
        ];
    }
    const arc = uv as UVArc;
    const piece = (startAngle: number, sweepAngle: number): T => ({
        type: 'uv-arc', center: [arc.center[0], arc.center[1]], radius: arc.radius, startAngle, sweepAngle,
    } as PlainUVCurve as T);
    return [piece(arc.startAngle, arc.sweepAngle * t), piece(arc.startAngle + arc.sweepAngle * t, arc.sweepAngle * (1 - t))];
}
