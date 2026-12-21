/**
 * CurveFrame — the mesh's 3D edge curves in a plane's 2D frame and back
 * (ADR-108 K6, the D4 sync's curve half).
 *
 * An arc whose normal is the plane's normal (either way round) and a Bézier
 * whose control points lie on the plane become a {@link Curve2D} with the
 * same parameter; every other curve (an arc tilted out of the plane, a
 * surface trim, an ADR-106 intersection curve) has no 2D form here and the
 * sync declines it to the legacy route.
 *
 * Lifting back: an arc keeps the 3D basis of the curve it came from (its
 * normal, reference axis and center), so a split arc is the same circle bit
 * for bit; a Bézier's control points are lifted from the plane.
 * @internal
 */
import { Vector3 } from '../math/linear';
import {
    bezierWeights,
    narrowestBezierKind,
    normalizeArcBasis,
    type ArcCurve,
    type EdgeCurve,
} from '../half-edge/EdgeCurve';
import { isBezierKind } from '../half-edge/CurvedEdgeGeometry';
import { pointOnArc } from '../math/ArcMath';
import { planeDistance, planePointToWorld, projectToPlane, type PlaneFrame } from './PlanarClusters';
import { reverseCurve, type Curve2D } from './Curve2D';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import * as libm from '../math/fdlibm';

/**
 * The z = 0 sketch plane as a frame (`u = x`, `v = y`, `normal = z`): the
 * projection is the identity on `(x, y)`, bit for bit.
 * @internal
 */
export const SKETCH_FRAME: PlaneFrame = {
    origin: new Vector3(0, 0, 0),
    u: new Vector3(1, 0, 0),
    v: new Vector3(0, 1, 0),
    normal: new Vector3(0, 0, 1),
};

/** An arc's normal must be the plane's within this (1 − |cos|). */
const NORMAL_PARALLEL = PARAM_RESOLUTION;

/**
 * `curve` (a mesh edge's curve, between `origin` and `dest`) in `frame`'s 2D
 * coordinates, walked from `origin` (`t = 0`) to `dest`. `null` when the
 * curve does not lie in the plane, or is not an arc or a Bézier.
 * @internal
 */
export function curveTo2D(
    curve: EdgeCurve,
    origin: Vector3,
    dest: Vector3,
    frame: PlaneFrame,
    planeTol: number,
): Curve2D | null {
    let c: Curve2D;
    let p0: Vector3;
    if (curve.type === 'arc') {
        const nd = curve.normal.dot(frame.normal) / curve.normal.length();
        if (!(Math.abs(Math.abs(nd) - 1) <= NORMAL_PARALLEL)) return null;
        if (Math.abs(planeDistance(frame, curve.center)) > planeTol) return null;
        if (!(curve.radius > 0)) return null;
        const cc = projectToPlane(frame, curve.center);
        const alpha = libm.atan2(curve.refAxis.dot(frame.v), curve.refAxis.dot(frame.u));
        const s = nd > 0 ? 1 : -1;
        c = {
            kind: 'arc', cx: cc.x, cy: cc.y, r: curve.radius,
            a0: alpha + s * curve.startAngle,
            sweep: s * curve.sweepAngle,
            src: { ref: curve, t0: 0, t1: 1 },
        };
        p0 = pointOnArc(curve, 0);
    } else if (isBezierKind(curve)) {
        for (const q of curve.controls) if (Math.abs(planeDistance(frame, q)) > planeTol) return null;
        const ws = bezierWeights(curve);
        const weights = ws ? [...ws] : undefined;
        c = {
            kind: 'bezier',
            ctrl: curve.controls.map((q) => projectToPlane(frame, q)),
            ...(weights ? { w: weights } : {}),
            src: { ref: curve, t0: 0, t1: 1 },
        };
        p0 = curve.controls[0];
    } else {
        return null;
    }
    if (origin === dest || origin.equals(dest)) return c;
    return p0.distanceToSquared(origin) <= p0.distanceToSquared(dest) ? c : reverseCurve(c);
}

/**
 * The 3D curve of a 2D fragment: an arc from the basis of the arc it came
 * from (its `src`), else on the plane's own axes; a Bézier lifted control by
 * control, of the kind it came from when the degree and weights allow.
 * @internal
 */
export function liftCurve(c: Curve2D, frame: PlaneFrame): EdgeCurve {
    if (c.kind === 'arc') {
        const src = c.src?.ref as EdgeCurve | undefined;
        if (src && src.type === 'arc' && c.src) {
            const a: ArcCurve = src;
            return normalizeArcBasis({
                type: 'arc',
                center: a.center.clone(),
                normal: a.normal.clone(),
                radius: a.radius,
                refAxis: a.refAxis.clone(),
                startAngle: a.startAngle + c.src.t0 * a.sweepAngle,
                sweepAngle: (c.src.t1 - c.src.t0) * a.sweepAngle,
            });
        }
        return normalizeArcBasis({
            type: 'arc',
            center: planePointToWorld(frame, { x: c.cx, y: c.cy }),
            normal: frame.normal.clone(),
            radius: c.r,
            refAxis: frame.u.clone(),
            startAngle: c.a0,
            sweepAngle: c.sweep,
        });
    }
    const controls = c.ctrl.map((p) => planePointToWorld(frame, p));
    return narrowestBezierKind(controls, c.w ? [...c.w] : null);
}

/**
 * Does walking `arc` forward (`t: 0 → 1`) run counter-clockwise about the
 * frame's normal?
 * @internal
 */
export function arcRunsCounterClockwise(arc: ArcCurve, frame: PlaneFrame): boolean {
    return arc.normal.dot(frame.normal) * arc.sweepAngle > 0;
}
