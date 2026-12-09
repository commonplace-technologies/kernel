/**
 * Points of an imprint curve (`ImprintCurve`) at its own parameter: the
 * evaluator the imprint plans its stretches by, shared with the solid
 * imprint's tube tests (`ImprintTubes.ts`).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { isIntrinsicCircleTrim, surfaceTrimHostCache } from './EdgeCurve';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { railHostOf } from './RailHostView';
import { pointOnEllipse } from '../math/EllipseMath';
import { pointOnArc } from '../math/ArcMath';
import { parametricCurveOf } from './CurvedEdgeOps';
import type { ImprintCurve } from './Imprint';

/**
 * The curve's point at its own parameter `t`, or `null` when it cannot be evaluated.
 * @internal
 */
export function imprintCurvePoint(ic: ImprintCurve, mesh: HalfEdgeMesh): ((t: number) => Vector3) | null {
    const c = ic.curve;
    if (c.type === 'line') return (t) => ic.start.clone().lerp(ic.end, t);
    if (c.type === 'arc') return (t) => pointOnArc(c, t);
    if (c.type === 'ellipse') return (t) => pointOnEllipse(c, t);
    // ADR-026 4c-X — a developed circle, whole or an arc, through its
    // development (`parametricCurveOf` reads arcs only: a ring is closed);
    // a geodesic circle through its ring (ADR-108 D7).
    if (isIntrinsicCircleTrim(c) && (c.offset ?? 0) === 0) {
        const impl = developedArcImplOrNull();
        const face = mesh.faces.get(c.hostFaceId) ?? surfaceTrimHostCache(c);
        const host = face ? railHostOf(face) : null;
        if (!impl || !host) return null;
        try {
            impl.developedArcPoints(c, host, [0]);
        } catch {
            return null;
        }
        return (t) => impl.developedArcPoints(c, host, [t])[0];
    }
    return parametricCurveOf(c, mesh);
}

/**
 * `n` points of `ic` evenly over `[t0, t1]` of its own parameter, both
 * included (its own end points at `0` and `1`); `null` when it cannot be
 * evaluated.
 * @internal
 */
export function imprintCurveSamples(ic: ImprintCurve, mesh: HalfEdgeMesh, n: number, t0 = 0, t1 = 1): Vector3[] | null {
    const at = imprintCurvePoint(ic, mesh);
    if (!at) return null;
    const out: Vector3[] = [];
    for (let i = 0; i < n; i++) {
        const t = n === 1 ? t0 : t0 + (t1 - t0) * (i / (n - 1));
        out.push(t === 0 ? ic.start.clone() : t === 1 ? ic.end.clone() : at(t));
    }
    return out;
}
