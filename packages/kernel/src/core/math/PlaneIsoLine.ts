/**
 * A plane's section of a face between two segment rails that runs along
 * one line `v = v₀` (`PlaneFaceIntersection`, rail pairs). Such a face is
 * `S(u, v) = (1 − v)·A(u) + v·B(u)` with `A` and `B` linear in `u`, so
 * `S(u, v₀)` is linear in `u`: the section is a segment, not a trace. A
 * plane through one rail of a twisted quad meets it along that rail and
 * along such a line (fuzz hunt fb9ff3ce53, run 104: a sheared box's
 * twisted side on a box's side, read as a trace, had no exact edge to
 * imprint in one frame).
 * @internal
 */
import type { Vector3 } from './linear';
import type { RailPairValue } from './RailPairSurface';
import type { PlaneFaceSegment } from './PlaneFaceIntersection';
import { PARAM_RESOLUTION } from './tolerances/basis';

/** Places along a stretch where `v` is read. */
const ISO_LINE_SAMPLES = 8;

/**
 * The section over `[a, b]` as a segment where its `v(u)` holds one value
 * on a face between two segment rails; `null` where a rail is not a
 * segment, the stretch is closed, or `v` moves. `touches` reads whether
 * the plane is tangent to the face along it.
 * @internal
 */
export function isoLineRecord(
    value: RailPairValue | null | undefined, piece: { a: number; b: number; closed: boolean },
    sec: { vOf: (u: number) => number; point: (u: number) => Vector3 }, touches: (uv: (s: number) => [number, number]) => boolean,
): PlaneFaceSegment | null {
    const { a, b } = piece;
    if (piece.closed || !value || value.railA.type !== 'segment' || value.railB.type !== 'segment') return null;
    const v0 = sec.vOf(a);
    for (let i = 1; i <= ISO_LINE_SAMPLES; i++) if (!(Math.abs(sec.vOf(a + ((b - a) * i) / ISO_LINE_SAMPLES) - v0) <= PARAM_RESOLUTION)) return null;
    const start = sec.point(a), end = sec.point(b);
    const uv = (s: number): [number, number] => [a + s * (b - a), v0];
    return { kind: 'segment', start, end, point: (s) => start.clone().lerp(end, s), uv, tangent: touches(uv), closed: false };
}
