/**
 * ADR-026 Phase 3 — the parameter-space sampling of a SurfaceTrim's 2D
 * `uvCurve`: the `(u, v)` samples along it and how many to take. Moved out
 * of EdgeTessellation.ts (which re-exports both) for the file-size ratchet.
 */
import type { SurfaceTrim, UVLine, UVArc } from './EdgeCurve';
import { isIntrinsicCircleUV } from './EdgeCurve';
import { uvCurveAt } from './CurveCarrier';
import { PARAM_RESOLUTION, UNIT_ZERO } from '../math/tolerances/basis';
import { MAX_CURVE_SEGMENTS } from '../math/curveBudget';
import * as libm from '../math/fdlibm';

/**
 * ADR-026 Phase 3 — default sample count along a `uv-line` SurfaceTrim
 * curve. Unlike the `uv-arc` case (whose density is driven by the
 * parameter-space arc length), a `uv-line` is straight in `(u, v)` so
 * its *parameter-space* curvature is zero — but the 3D image
 * `S(u(t), v(t))` can still bend with the host surface's curvature
 * (e.g. a constant-`v` segment that spans an angular `u` range on a
 * cylinder). We sample at a fixed density matched to the renderer's
 * curved-face baselines (`MIN_RULED_SUBDIVISIONS` in `RuledSurface.ts`)
 * so the 3D polyline tracks moderate host curvature. A genuinely
 * curvature-adaptive density (sag-driven on the 3D image) is a future
 * refinement, mirroring the general-Bezier uniform-density carve-out.
 */
const SURFACE_TRIM_UV_LINE_SAMPLES = 16;

/**
 * ADR-026 Phase 3 — minimum sample count along a `uv-arc` SurfaceTrim
 * curve. The adaptive count is derived from the parameter-space arc's
 * chord-deviation budget (the same `radius`/`sweep` math as
 * `tessellateArcAdaptive`), then clamped to this floor so a tiny sweep
 * still produces a usable polyline.
 */
const SURFACE_TRIM_UV_ARC_MIN_SAMPLES = 8;

/**
 * Walk a SurfaceTrim's 2D `uvCurve` and return `count` `(u, v)`
 * parameter samples from the curve's start to its end (inclusive of
 * both endpoints). A `uv-line` lerps `start → end`; a `uv-arc` sweeps
 * `center + radius·(cos, sin)` across `[startAngle, startAngle +
 * sweepAngle]`.
 */
/** @internal */
export function sampleUVCurve(
    uvCurve: SurfaceTrim['uvCurve'],
    count: number,
): Array<[number, number]> {
    if (isIntrinsicCircleUV(uvCurve)) {
        // Unreachable: developed arcs and geodesic circles are evaluated
        // by the lazy evaluator (DevelopedArcTrim).
        throw new Error(uvCurve.type);
    }
    const out: Array<[number, number]> = [];
    for (let i = 0; i < count; i++) out.push(uvCurveAt(uvCurve, count === 1 ? 0 : i / (count - 1)));
    return out;
}

/**
 * Choose a sample count for a SurfaceTrim's `uvCurve`. For a `uv-arc`
 * the count follows the parameter-space chord-deviation budget (so a
 * gentle sweep stays cheap and a tight one densifies); a `uv-line`
 * uses the fixed `SURFACE_TRIM_UV_LINE_SAMPLES` (its parameter-space
 * curvature is zero — see that constant's JSDoc).
 */
/** @internal */
export function surfaceTrimSampleCount(
    uvCurve: UVLine | UVArc,
    maxDeviation: number,
): number {
    if (uvCurve.type === 'uv-line') return SURFACE_TRIM_UV_LINE_SAMPLES;
    // Adaptive arc count: same chord-sag relation as the 3D arc path
    // (segments ≈ sweep / (2·acos(1 − dev/radius))), guarded for the
    // degenerate small-radius / tiny-sweep cases.
    const r = Math.abs(uvCurve.radius);
    const sweep = Math.abs(uvCurve.sweepAngle);
    // The radius is in the normalized (u, v) square: dimensionless.
    if (r < UNIT_ZERO || sweep < UNIT_ZERO) return SURFACE_TRIM_UV_ARC_MIN_SAMPLES;
    const ratio = Math.min(1, Math.max(0, maxDeviation / r));
    const anglePerSeg = 2 * libm.acos(1 - ratio);
    if (!Number.isFinite(anglePerSeg) || anglePerSeg < PARAM_RESOLUTION) {
        return SURFACE_TRIM_UV_ARC_MIN_SAMPLES;
    }
    const segments = Math.min(MAX_CURVE_SEGMENTS, Math.ceil(sweep / anglePerSeg));
    return Math.max(segments + 1, SURFACE_TRIM_UV_ARC_MIN_SAMPLES);
}
