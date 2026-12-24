/**
 * The split of a Bézier-kind curve (cubic, rational cubic, general degree,
 * rational general degree) at a parameter: de Casteljau, in homogeneous
 * coordinates for the rational kinds, so each piece is the same curve, not
 * a re-fit. Pure math, shared by the edge split (`CurvedEdgeOps`) and the
 * by-value rail sections (`RailPairSurface.railSectionCurve`).
 * @internal
 */
import { Vector3 } from './linear';
import { bezierOfKind, bezierWeights, type BezierKindCurve } from '../half-edge/EdgeCurve';

/** The Bezier kinds: control points, with weights on the rational ones.
 * @internal */
export type BezierKind = BezierKindCurve;

/** de Casteljau in homogeneous coordinates: the control polygons of `[0, t]` and `[t, 1]`. */
function splitControlPolygon(
    controls: readonly Vector3[],
    weights: readonly number[] | null,
    t: number,
): { left: Vector3[]; leftW: number[]; right: Vector3[]; rightW: number[] } {
    const n = controls.length;
    // Homogeneous points (w·P, w); w ≡ 1 for the polynomial kinds.
    let level = controls.map((p, i) => {
        const w = weights ? weights[i] : 1;
        return [p.x * w, p.y * w, p.z * w, w];
    });
    const leftH: number[][] = [level[0]];
    const rightH: number[][] = [level[n - 1]];
    for (let r = 1; r < n; r++) {
        const next: number[][] = [];
        for (let i = 0; i + 1 < level.length; i++) {
            const a = level[i], b = level[i + 1];
            next.push([
                a[0] + (b[0] - a[0]) * t,
                a[1] + (b[1] - a[1]) * t,
                a[2] + (b[2] - a[2]) * t,
                a[3] + (b[3] - a[3]) * t,
            ]);
        }
        level = next;
        leftH.push(level[0]);
        rightH.push(level[level.length - 1]);
    }
    rightH.reverse();
    const project = (h: number[]) => new Vector3(h[0] / h[3], h[1] / h[3], h[2] / h[3]);
    return {
        left: leftH.map(project),
        leftW: leftH.map((h) => h[3]),
        right: rightH.map(project),
        rightW: rightH.map((h) => h[3]),
    };
}

/**
 * The two pieces of a Bezier-kind curve split at `t`: `[0, t]` then
 * `[t, 1]`, each of the same kind and degree (de Casteljau; in
 * homogeneous coordinates for the rational kinds, so each piece is the
 * same curve, not a re-fit). The shared end control is `junction` when
 * given, so both pieces end exactly on the vertex put there.
 * @internal
 */
export function splitBezierKindAt(
    curve: BezierKind,
    t: number,
    junction?: Vector3,
): [BezierKind, BezierKind] {
    const weights = bezierWeights(curve);
    const s = splitControlPolygon(curve.controls, weights, t);
    if (junction) {
        s.left[s.left.length - 1] = junction.clone();
        s.right[0] = junction.clone();
    }
    const piece = (controls: Vector3[], w: number[]): BezierKind => bezierOfKind(curve.type, controls, weights ? w : null);
    return [piece(s.left, s.leftW), piece(s.right, s.rightW)];
}

/**
 * The piece of a Bézier-kind curve over `[lo, hi]` (two splits), the same
 * kind and degree.
 * @internal
 */
export function bezierKindPiece<T extends BezierKind>(curve: T, lo: number, hi: number, eps: number): T {
    let piece: BezierKind = curve;
    const cutHi = hi < 1 - eps;
    if (cutHi) piece = splitBezierKindAt(piece, hi)[0];
    if (lo > eps) piece = splitBezierKindAt(piece, lo / (cutHi ? hi : 1))[1];
    if (piece === curve) {
        // Nothing cut off: still the caller's own copy.
        piece = 'weights' in curve
            ? { ...curve, controls: curve.controls.map((p) => p.clone()), weights: [...curve.weights] } as BezierKind
            : { ...curve, controls: curve.controls.map((p) => p.clone()) } as BezierKind;
    }
    return piece as T;
}

/**
 * A copy of a Bézier-kind curve with its end control points at `start`
 * and `end` and every other control point and weight as they were.
 * @internal
 */
export function bezierKindWithEnds(curve: BezierKind, start: Vector3, end: Vector3): BezierKind {
    const controls = curve.controls.map((p) => p.clone());
    controls[0] = start.clone();
    controls[controls.length - 1] = end.clone();
    const weights = bezierWeights(curve);
    return bezierOfKind(curve.type, controls, weights ? [...weights] : null);
}
