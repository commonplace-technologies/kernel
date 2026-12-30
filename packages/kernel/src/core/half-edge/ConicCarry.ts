/**
 * The image of one conic (an arc or an ellipse) under an affine map.
 *
 * Split out of `CarryTransform.ts`, which carries a whole vertex set's
 * geometry through a gizmo transform and loads with the lazy gizmo: the
 * curve reconciler (`CurveReconciler`, run after every command, so on
 * first paint) needs only these two functions, and importing them from
 * `CarryTransform` put the whole module on the critical path.
 * `CarryTransform` re-exports them.
 */
import { Matrix3, Matrix4, Quaternion, Vector3 } from '../math/linear';
import { ARC_BASIS_FIXED_POINT_EPS, normalizeArcBasis, type ArcCurve, type EllipseCurve } from './EdgeCurve';
import { ellipseFromArc, ellipseNormal, isEllipseCollapsed, normalizeConic, pointOnEllipse } from '../math/EllipseMath';
import { pointOnArc } from '../math/ArcMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import type { WritableRecord } from '../math/Writable';

/**
 * A copy of `arc` with its own vectors.
 * @internal
 */
export function cloneArc(arc: ArcCurve): WritableRecord<ArcCurve> {
    return { ...arc, center: arc.center.clone(), normal: arc.normal.clone(), refAxis: arc.refAxis.clone() };
}

/**
 * Replace `arc` (in place) by its image under the affine map `matrix`,
 * when that image is a circular arc. Returns `false`, leaving `arc`
 * untouched, when the map would stretch it into an ellipse or flatten it.
 *
 * `startAngle` and `sweepAngle` are measured in the arc's own basis and
 * do not change: the basis itself is carried (`refAxis` and the in-plane
 * bitangent `normal × refAxis` take the linear part of `matrix`), so a
 * reflection comes out with the normal the carried basis implies.
 * @internal
 */
export function carryArc(arc: WritableRecord<ArcCurve>, matrix: Matrix4): boolean {
    const linear = new Matrix3().setFromMatrix4(matrix);
    const a = arc.refAxis.clone().applyMatrix3(linear);
    const b = new Vector3().crossVectors(arc.normal, arc.refAxis).applyMatrix3(linear);
    const la = a.length();
    const lb = b.length();
    const scale = Math.max(la, lb);
    if (!(scale > 0) || !Number.isFinite(scale)) return false;
    if (Math.abs(la - lb) > TOLERANCES.carrySimilarityRel * scale) return false;
    if (Math.abs(a.dot(b)) > TOLERANCES.carrySimilarityRel * la * lb) return false;
    const normal = new Vector3().crossVectors(a, b);
    const nLen = normal.length();
    if (!(nLen > 0)) return false;

    arc.center.applyMatrix4(matrix);
    // A translation or an even scale leaves the basis where it was: keep
    // its bits, so a carried arc is still a serialization fixed point.
    normal.divideScalar(nLen);
    a.divideScalar(la);
    if (a.distanceTo(arc.refAxis) > ARC_BASIS_FIXED_POINT_EPS || normal.distanceTo(arc.normal) > ARC_BASIS_FIXED_POINT_EPS) {
        arc.normal.copy(normal);
        arc.refAxis.copy(a);
        const basis = normalizeArcBasis(arc);
        arc.normal.copy(basis.normal);
        arc.refAxis.copy(basis.refAxis);
    }
    // A rigid motion keeps the radius bit for bit.
    if (Math.abs(la - 1) > ARC_BASIS_FIXED_POINT_EPS) arc.radius *= la;
    return true;
}

/**
 * ADR-107 D3 — the image of a conic under the affine map `matrix`, as an
 * ellipse (`C′ = M·C`, `U′ = L·U`, `V′ = L·V`, the angles unchanged),
 * normalized by D5 (a round image is the arc it is). `null` when the map
 * flattens the curve's plane.
 * @internal
 */
export function conicImage(c: ArcCurve | EllipseCurve, matrix: Matrix4): ArcCurve | EllipseCurve | null {
    const e = c.type === 'arc' ? ellipseFromArc(c) : c;
    const linear = new Matrix3().setFromMatrix4(matrix);
    const image: EllipseCurve = {
        type: 'ellipse',
        center: e.center.clone().applyMatrix4(matrix),
        axisU: e.axisU.clone().applyMatrix3(linear),
        axisV: e.axisV.clone().applyMatrix3(linear),
        startAngle: e.startAngle,
        sweepAngle: e.sweepAngle,
    };
    if (isEllipseCollapsed(image)) return null;
    return normalizeConic(image);
}

/**
 * The least turn taking direction `from` to direction `to`; a half turn
 * goes about `about`.
 * @internal
 */
export function leastTurn(from: Vector3, to: Vector3, about: Vector3): Quaternion {
    const a = from.clone().normalize();
    const b = to.clone().normalize();
    // Nearly opposite: a half turn about the normal, then the small turn
    // left. `setFromUnitVectors` alone reads directions within 1e-8 of
    // opposite as opposite and turns half way about an axis of its own
    // choosing, out of the conic's plane and short of `to` by the angle
    // between them (a chord turned 1.6e-7 short of a half turn left the
    // re-fitted arc's end 1.6e-7 off its vertex, hunt bucket 34fae581e3).
    // The small turn is taken whenever the half turn leaves one: `1 + a·b`
    // is the square of the angle left over halved, so a test on it reads
    // every direction within 4.2e-8 rad of opposite as opposite (a chord
    // 3.5e-8 rad short of a half turn, the same bucket's third case).
    if (a.dot(b) < 0) {
        const half = new Quaternion().setFromAxisAngle(about, Math.PI);
        const turned = a.clone().applyQuaternion(half);
        if (turned.dot(b) >= 0) return new Quaternion().setFromUnitVectors(turned, b).multiply(half);
        // Opposite directions have no least turn. Turning about the
        // conic's own normal keeps it in its plane.
        if (1 + a.dot(b) < 4 * FLOAT64_EPSILON) return half;
    }
    return new Quaternion().setFromUnitVectors(a, b);
}

/**
 * The similarity `x ↦ to + k · R (x − from)`.
 * @internal
 */
export function similarityAbout(from: Vector3, to: Vector3, turn: Quaternion, k: number): Matrix4 {
    return new Matrix4().makeTranslation(to.x, to.y, to.z)
        .multiply(new Matrix4().makeRotationFromQuaternion(turn))
        .multiply(new Matrix4().makeScale(k, k, k))
        .multiply(new Matrix4().makeTranslation(-from.x, -from.y, -from.z));
}

/**
 * A copy of the conic `c` that starts at `start` and ends at `end`: its
 * image under the similarity that takes its own two ends there with the
 * least turn (the curve reconciler's rule 2). A closed conic (its two
 * ends one point) turns and resizes about its center to put its rim
 * through `start`. `null` when a chord or a spoke is not longer than
 * `tol`, or the image is not a conic.
 * @internal
 */
export function conicThroughEnds(
    c: ArcCurve | EllipseCurve, start: Vector3, end: Vector3, tol: number,
): ArcCurve | EllipseCurve | null {
    const at = (t: number): Vector3 => (c.type === 'arc' ? pointOnArc(c, t) : pointOnEllipse(c, t));
    const n = c.type === 'arc' ? c.normal : ellipseNormal(c);
    if (!n) return null;
    const p0 = at(0);
    const oldChord = at(1).sub(p0);
    let m: Matrix4;
    if (oldChord.length() <= tol) {
        const oldSpoke = p0.clone().sub(c.center);
        const newSpoke = start.clone().sub(c.center);
        if (oldSpoke.length() <= tol || newSpoke.length() <= tol) return null;
        m = similarityAbout(c.center, c.center, leastTurn(oldSpoke, newSpoke, n), newSpoke.length() / oldSpoke.length());
    } else {
        const newChord = end.clone().sub(start);
        if (newChord.length() <= tol) return null;
        m = similarityAbout(p0, start, leastTurn(oldChord, newChord, n), newChord.length() / oldChord.length());
    }
    if (c.type === 'arc') {
        const arc = cloneArc(c);
        return carryArc(arc, m) ? arc : null;
    }
    return conicImage(c, m);
}
