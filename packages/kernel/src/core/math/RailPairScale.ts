/**
 * The two rail-pair helpers a first-paint module needs (`FaceBounds` pads a
 * `trimmed-rail` face's bounds by the surface's scale). They live apart from
 * `RailPairSurface.ts` so that module, which only the lazy trimmed-rail
 * chunks otherwise use, stays out of the first-paint bundle: a module shared
 * by an eager importer and a lazy chunk is bundled whole with the eager one.
 * `RailPairSurface.ts` re-exports both, so its callers are unchanged.
 *
 * @internal
 */
import { Vector3, type Matrix4 } from './linear';
import { pointOnArc } from './ArcMath';
import { pointOnBezier } from './BezierMath';
import { pointOnRationalBezier } from './RationalBezierMath';
import { pointOnBezierGeneral, pointOnRationalBezierGeneral } from './BezierGeneralMath';
import { pointOnEllipse } from './EllipseMath';
import { SurfaceTrimUnresolved } from '../half-edge/EdgeCurve';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import type { RailCurveValue, RailPairValue, RailTrimRim } from './RailPairSurface';
import type { PatchIntersectionCurve } from '../half-edge/EdgeCurve';
import { patchIntersectionImplOrNull, type PatchIntersectionImpl } from '../half-edge/PatchIntersectionCore';
import { TINY } from './tolerances/basis';
import { pointSetDiameter } from './PointSetDiameter';

/**
 * ADR-108 K4 — the lazy evaluator of a {@link RailTrimRim} (a rail that is
 * a curve on another rail-pair surface): `half-edge/TrimRimRail.ts`,
 * registered on the developed-arc implementation.
 * @internal
 */
export interface TrimRimEvaluator {
    point(c: RailTrimRim, u: number): Vector3;
    derivative(c: RailTrimRim, u: number): Vector3;
    /** `dC/dt` of a rational or general-degree Bézier rail (exact). Lazy
     * with the rest: only a by-value surface (a Boolean's, the chunk's own)
     * holds one. */
    bezierDerivative(controls: readonly Vector3[], weights: readonly number[] | null, t: number): Vector3;
}

/**
 * The registered trim-rim evaluator; throws `SurfaceTrimUnresolved`
 * (`evaluator-not-loaded`), never a chord, while it is still loading (and
 * starts the load).
 * @internal
 */
export function trimRimEvaluator(): TrimRimEvaluator {
    const impl = developedArcImplOrNull()?.trimRim;
    if (!impl) {
        throw new SurfaceTrimUnresolved(
            'evaluator-not-loaded',
            '',
            /* internal */ 'a by-value trim rail: await loadDevelopedArcEvaluator()',
        );
    }
    return impl;
}

/**
 * A trim rim's image under `matrix` through the lazy evaluator
 * (`RailValueTransform.trimRimImage`); `null` when the map is not a
 * similarity, a host rail is refused, or the evaluator has not loaded (a
 * trim rim exists only once it has).
 * @internal
 */
export function trimRimImageOrNull(
    c: RailTrimRim,
    matrix: Matrix4,
    moveRail: (r: RailCurveValue) => RailCurveValue | null,
): RailTrimRim | null {
    return developedArcImplOrNull()?.trimRim.image(c, matrix, moveRail) ?? null;
}

/**
 * The `patch-intersection` evaluator, for a rail that is such a curve (the
 * wall a freeform face's shift sweeps from one, `FreeformShift.ts`); throws
 * `SurfaceTrimUnresolved` (`evaluator-not-loaded`), never a chord, while it
 * is still loading. Such a rail is built only once it has.
 * @internal
 */
export function patchIntersectionRail(): PatchIntersectionImpl {
    const impl = patchIntersectionImplOrNull();
    if (!impl) throw new SurfaceTrimUnresolved('evaluator-not-loaded', '', /* internal */ 'a patch-intersection rail: await loadDevelopedArcEvaluator()');
    return impl;
}

/** A `patch-intersection` rail's point at `u`; past an end, along the
 * end's tangent (the chart holds `[0, 1]` only, and a solve stepping past
 * an end must not meet a surface frozen there).
 * @internal */
function patchIntersectionRailPoint(c: PatchIntersectionCurve, u: number): Vector3 {
    const impl = patchIntersectionRail();
    if (u >= 0 && u <= 1) return impl.pointsAt(c, [u])[0];
    const end = u < 0 ? 0 : 1;
    return impl.pointsAt(c, [end])[0].addScaledVector(impl.tangentAt(c, end), u - end);
}

/** Point on a rail at `u`.
 * @internal */
export function railPoint(c: RailCurveValue, u: number): Vector3 {
    switch (c.type) {
        case 'arc': return pointOnArc(c, u);
        case 'ellipse': return pointOnEllipse(c, u);
        case 'bezier-cubic': return pointOnBezier(c, u);
        case 'rational-bezier-cubic': return pointOnRationalBezier(c, u);
        case 'bezier-general': return pointOnBezierGeneral(c, u);
        case 'rational-bezier-general': return pointOnRationalBezierGeneral(c, u);
        case 'trim-rim': return trimRimEvaluator().point(c, u);
        case 'patch-intersection': return patchIntersectionRailPoint(c, u);
        case 'segment': return new Vector3().lerpVectors(c.a, c.b, u);
    }
}

/** A length scale of the surface: the diameter of a coarse sample of its
 * rails (17 points on each, {@link pointSetDiameter}), the same in every
 * frame. The diagonal of the samples' axis-aligned box, which it
 * replaces, grew by up to √3 as the surface turned.
 * @internal */
export function railPairScale(s: RailPairValue): number {
    let pad = 0;
    // A trim rim whose evaluator has not loaded yet is bounded by its
    // host's samples, grown by its offset: a scale, not a point on it.
    const sample = (c: RailCurveValue, u: number): Vector3[] => {
        if (c.type !== 'trim-rim' || developedArcImplOrNull()?.trimRim) return [railPoint(c, u)];
        pad = Math.max(pad, Math.abs(c.offset));
        return [railPoint(c.host.railA, u), railPoint(c.host.railB, u)];
    };
    const pts: Vector3[] = [];
    for (let i = 0; i <= 16; i++) {
        const u = i / 16;
        pts.push(...sample(s.railA, u), ...sample(s.railB, u));
    }
    return Math.max(pointSetDiameter(pts) + 2 * pad, TINY);
}
