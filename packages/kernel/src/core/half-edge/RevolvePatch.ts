import { Matrix4, Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { pointOnArc } from '../math/ArcMath';
import { pointOnEllipse } from '../math/EllipseMath';
export { patchPoleSide } from '../math/RationalBezierSurfaceMath';
export { patchMidNormal, reversePatchU } from './PatchNetOps';
import { pointOnBezier } from '../math/BezierMath';
import { pointOnRationalBezier } from '../math/RationalBezierMath';
import { bezierKindPiece } from '../math/BezierKindSplit';
import {
    normalizeArcBasis,
    type ArcCurve,
    type BezierCurve,
    type EdgeCurve,
    type EllipseCurve,
    type RationalBezierCubic,
} from './EdgeCurve';
import type { RationalBezierBicubicPatchFaceSurface } from './FaceSurface';
import * as libm from '../math/fdlibm';

/**
 * ADR-028 R4 slice 3 — the exact surface an arc or ellipse profile edge
 * sweeps about the axis: a sphere zone, a torus band, a spheroid, or (where
 * the edge ends on the axis) a cap.
 *
 * A circle or ellipse arc of less than a half-turn is a rational quadratic
 * Bézier `(P₀, P₁, P₂; 1, w, 1)`, `w = cos(Δ/2)`, `P₁` where the end
 * tangents meet. A point turned about the axis through `θ < π` is one too:
 * `(Q, F + R(θ/2)(Q − F)/cos(θ/2), R(θ)Q; 1, cos(θ/2), 1)` with `F` its foot
 * on the axis. Their tensor product is exactly the surface the arc sweeps
 * (Piegl and Tiller, *The NURBS Book*, §8.5); raising both directions to
 * degree 3 in homogeneous coordinates gives the kernel's
 * `rational-bezier-bicubic-patch`, the `sphereOctant` construction. No new
 * face kind.
 *
 * `u` (the net's first index `i`) runs round the axis, `v` (`j`) along the
 * profile piece. A profile end on the axis turns to one point: that `v`-row
 * of the net is the pole, every control in it the same value (so a carry
 * keeps it one point, and readers find it by equality).
 *
 * **Slice 4: cubic Bézier edges.** A cubic Bézier profile edge (polynomial,
 * or rational with positive weights) is already a rational cubic in `v`;
 * turned through the station it is the tensor product of that cubic and
 * the station's rational quadratic, a rational patch of degree 3 × 2,
 * raised to bicubic in `u` alone. Exact for any cubic: a turn is linear,
 * so the net of the turned curve is the turned net. An end on the axis is
 * a pole row as for an arc.
 * @internal
 */

/**
 * A curve a profile edge may carry and still revolve exact.
 * @internal
 */
export type ConicCurve = ArcCurve | EllipseCurve;

/**
 * Is `c` a curve slice 3 revolves exactly (a circle or ellipse arc)?
 * @internal
 */
export function isConicCurve(c: EdgeCurve): c is ConicCurve {
    return c.type === 'arc' || c.type === 'ellipse';
}

/**
 * A cubic Bézier profile edge, polynomial or rational (slice 4).
 * @internal
 */
export type CubicProfileCurve = BezierCurve | RationalBezierCubic;

/**
 * A curve a profile edge may carry and still revolve exact: a circle or
 * ellipse arc (slice 3) or a cubic Bézier (slice 4).
 * @internal
 */
export type ProfileCurve = ConicCurve | CubicProfileCurve;

/**
 * Is `c` a cubic Bézier slice 4 revolves exactly?
 * @internal
 */
export function isCubicProfileCurve(c: EdgeCurve): c is CubicProfileCurve {
    return c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic';
}

/**
 * Is `c` a curve a profile edge may carry and revolve exactly?
 * @internal
 */
export function isProfileCurve(c: EdgeCurve): c is ProfileCurve {
    return isConicCurve(c) || isCubicProfileCurve(c);
}

/**
 * One edge of a revolve's profile: its ends and the curve it carries
 * (`null` for a straight edge).
 * @internal
 */
export interface ProfileSegment {
    readonly a: Vector3;
    readonly b: Vector3;
    readonly curve: ProfileCurve | null;
}

/**
 * A profile curve as a rational Bézier of degree 2 (a conic piece) or 3
 * (a cubic), walked from one end: control points and weights.
 * @internal
 */
export interface ProfileNet {
    p: Vector3[];
    w: number[];
}

/**
 * The point of a conic profile curve at `t`.
 * @internal
 */
export function pointOnConic(c: ConicCurve, t: number): Vector3 {
    return c.type === 'arc' ? pointOnArc(c, t) : pointOnEllipse(c, t);
}

/**
 * The point of a profile curve at its own parameter `t`.
 * @internal
 */
export function pointOnProfileCurve(c: ProfileCurve, t: number): Vector3 {
    if (c.type === 'bezier-cubic') return pointOnBezier(c, t);
    if (c.type === 'rational-bezier-cubic') return pointOnRationalBezier(c, t);
    return pointOnConic(c, t);
}

/**
 * How far a profile curve turns: an arc's or ellipse's sweep, and for a
 * cubic Bézier the turn of its control polygon (the sum of the angles
 * between its legs), which bounds the turn of a planar curve
 * (variation diminishing). It sets how many pieces a curve is cut into.
 * @internal
 */
export function profileCurveTurn(c: ProfileCurve): number {
    if (isConicCurve(c)) return Math.abs(c.sweepAngle);
    const legs: Vector3[] = [];
    for (let i = 0; i < 3; i++) {
        const d = new Vector3().subVectors(c.controls[i + 1], c.controls[i]);
        if (d.lengthSq() > 0) legs.push(d);
    }
    let turn = 0;
    for (let i = 0; i + 1 < legs.length; i++) turn += legs[i].angleTo(legs[i + 1]);
    return turn;
}

/** The most pieces a cubic Bézier profile edge is cut into. */
const MAX_CUBIC_PIECES = 24;

/**
 * How many pieces a profile curve is cut into so that none turns more
 * than `maxTurn` ({@link profileCurveTurn}); a cubic is cut into at most
 * {@link MAX_CUBIC_PIECES} (a cusp's polygon never turns less).
 * @internal
 */
export function profileCurvePieces(c: ProfileCurve, maxTurn: number): number {
    const n = Math.max(1, Math.ceil(profileCurveTurn(c) / maxTurn - TOLERANCES.derivedFollowRel));
    return isConicCurve(c) ? n : Math.min(MAX_CUBIC_PIECES, n);
}

/** A piece shorter than this is not a piece (no curve to sweep). */
const MIN_SWEEP = TOLERANCES.retagFullCircleSweep;

/**
 * The rational quadratic of a conic arc, walked from its end at `from`.
 * `null` for a sweep of a half-turn or more (its tangents do not meet) or
 * none.
 */
function conicOf(c: ConicCurve, from: Vector3): ProfileNet | null {
    const s = Math.abs(c.sweepAngle);
    if (!(s > MIN_SWEEP) || s >= Math.PI) return null;
    const p0 = pointOnConic(c, 0);
    const m = pointOnConic(c, 0.5);
    const p2 = pointOnConic(c, 1);
    const w = libm.cos(s / 2);
    // The tangents at the ends meet on the ray from the center through the
    // middle, at `1 / cos(Δ/2)` of its distance (an affine image of the
    // circle's, for an ellipse).
    const p1 = c.center.clone().add(m.sub(c.center).divideScalar(w));
    const p = p0.distanceToSquared(from) <= p2.distanceToSquared(from) ? [p0, p1, p2] : [p2, p1, p0];
    return { p, w: [1, w, 1] };
}

/**
 * The net of a profile curve walked from its end at `from`.
 * @internal
 */
export function profileNetOf(c: ProfileCurve, from: Vector3): ProfileNet | null {
    if (isConicCurve(c)) return conicOf(c, from);
    const p = c.controls.map((q) => q.clone());
    const w = c.type === 'rational-bezier-cubic' ? [...c.weights] : [1, 1, 1, 1];
    if (!w.every((x) => x > 0)) return null;
    if (p[0].distanceToSquared(from) > p[3].distanceToSquared(from)) { p.reverse(); w.reverse(); }
    return { p, w };
}

/** The turn about `axis` (unit `dir` through `origin`) by `angle`. */
function turnAbout(origin: Vector3, dir: Vector3, angle: number): Matrix4 {
    const to = new Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z);
    const r = new Matrix4().makeRotationAxis(dir, angle);
    const back = new Matrix4().makeTranslation(origin.x, origin.y, origin.z);
    return back.multiply(r).multiply(to);
}

/**
 * The profile curve turned about the axis by `angle`: the curve of the
 * profile edge at that station. An arc is put on the basis a load gives
 * it; a Bézier's controls are turned (its weights kept).
 * @internal
 */
export function turnProfileCurve<C extends ProfileCurve>(c: C, axis: { origin: Vector3; direction: Vector3 }, angle: number): C;
export function turnProfileCurve(c: ProfileCurve, axis: { origin: Vector3; direction: Vector3 }, angle: number): ProfileCurve {
    const dir = axis.direction.clone().normalize();
    const m = turnAbout(axis.origin, dir, angle);
    if (c.type === 'bezier-cubic') {
        const [a, b, d, e] = c.controls.map((q) => q.clone().applyMatrix4(m));
        return { type: 'bezier-cubic', controls: [a, b, d, e] };
    }
    if (c.type === 'rational-bezier-cubic') {
        const [a, b, d, e] = c.controls.map((q) => q.clone().applyMatrix4(m));
        const [w0, w1, w2, w3] = c.weights;
        return { type: 'rational-bezier-cubic', controls: [a, b, d, e], weights: [w0, w1, w2, w3] };
    }
    if (c.type === 'arc') {
        return normalizeArcBasis({
            type: 'arc',
            center: c.center.clone().applyMatrix4(m),
            normal: c.normal.clone().transformDirection(m),
            radius: c.radius,
            startAngle: c.startAngle,
            sweepAngle: c.sweepAngle,
            refAxis: c.refAxis.clone().transformDirection(m),
        });
    }
    // The semi-axes are vectors: turned, not moved, and their lengths kept.
    const r = new Matrix4().makeRotationAxis(dir, angle);
    return {
        type: 'ellipse',
        center: c.center.clone().applyMatrix4(m),
        axisU: c.axisU.clone().applyMatrix4(r),
        axisV: c.axisV.clone().applyMatrix4(r),
        startAngle: c.startAngle,
        sweepAngle: c.sweepAngle,
    };
}

/**
 * The surface a profile piece (a conic of less than a half-turn, or a
 * cubic Bézier) sweeps from one station through a further turn `theta`
 * (`|theta| < π`), as a rational bicubic patch, degree-raised where it is
 * of lower degree: `curve` is the piece at the first station, walked from
 * `from`; `pole` names the points that are on the axis (they turn to
 * themselves: a collapsed row, written as that one value). `null` when the
 * piece or the turn is out of range.
 * @internal
 */
export function revolvedProfilePatch(
    curve: ProfileCurve,
    from: Vector3,
    axis: { origin: Vector3; direction: Vector3 },
    theta: number,
    onAxis: (p: Vector3) => Vector3 | null,
): RationalBezierBicubicPatchFaceSurface | null {
    const prof = profileNetOf(curve, from);
    if (!prof || !(Math.abs(theta) > MIN_SWEEP) || Math.abs(theta) >= Math.PI) return null;
    const dir = axis.direction.clone().normalize();
    const half = turnAbout(axis.origin, dir, theta / 2);
    const full = turnAbout(axis.origin, dir, theta);
    const wr = libm.cos(theta / 2);
    // `m` profile controls: 3 for a conic, 4 for a cubic.
    const m = prof.p.length;
    const last = m - 1;
    // Homogeneous 3 × m net: H[k][l] = rotation control k of profile control l.
    const H: number[][][] = [[], [], []];
    const poles: (Vector3 | null)[] = [];
    for (let l = 0; l < m; l++) {
        const q = prof.p[l];
        const wl = prof.w[l];
        // Only an end of the curve is a pole (an inner control on the axis
        // turns to itself too, but its row is not the surface's).
        const pole = l === 0 || l === last ? onAxis(q) : null;
        poles[l] = pole;
        const foot = axis.origin.clone().addScaledVector(dir, new Vector3().subVectors(q, axis.origin).dot(dir));
        const r0 = pole ?? q;
        const r1 = pole ?? foot.clone().add(q.clone().applyMatrix4(half).sub(foot).divideScalar(wr));
        const r2 = pole ?? q.clone().applyMatrix4(full);
        [r0, r1, r2].forEach((p, k) => {
            const w = wl * (k === 1 ? wr : 1);
            H[k][l] = [p.x * w, p.y * w, p.z * w, w];
        });
    }
    // Raise a quadratic to a cubic: Q₀ = P₀, Q₁ = (P₀ + 2P₁)/3, Q₂ = (2P₁ + P₂)/3, Q₃ = P₂.
    const raise = (a: number[], b: number[], c: number[]): number[][] => [
        a,
        a.map((x, n) => (x + 2 * b[n]) / 3),
        b.map((x, n) => (2 * x + c[n]) / 3),
        c,
    ];
    const byL = H.map((row) => (m === 3 ? raise(row[0], row[1], row[2]) : row)); // [k][j]
    const net: number[][][] = [[], [], [], []]; // [i][j]
    for (let j = 0; j < 4; j++) {
        const col = raise(byL[0][j], byL[1][j], byL[2][j]);
        for (let i = 0; i < 4; i++) net[i][j] = col[i];
    }
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            const [x, y, z, w] = net[i][j];
            // A pole row is the pole itself, bit for bit.
            const pole = j === 0 ? poles[0] : j === 3 ? poles[last] : null;
            controls.push(pole ? pole.clone() : new Vector3(x / w, y / w, z / w));
            weights.push(w);
        }
    }
    return { kind: 'rational-bezier-bicubic-patch', controls, weights };
}

/**
 * ADR-028 R4 slice 3 — a revolve's profile with every arc and ellipse
 * piece cut so none turns more than `maxSweep`: the points to revolve and
 * the curve of each piece. A closed profile's last segment runs back to
 * its first point. Pieces are the curve between the cut parameters, on
 * the same center and basis; nothing is moved.
 * @internal
 */
export function splitProfileSegments(
    points: readonly Vector3[],
    curves: readonly (ProfileCurve | null)[],
    closed: boolean,
    maxSweep: number,
): { points: Vector3[]; curves: (ProfileCurve | null)[]; source: number[] } {
    const n = points.length;
    const segs = closed ? n : n - 1;
    const outP: Vector3[] = [];
    const outC: (ProfileCurve | null)[] = [];
    // `source[i]`: the input point `points[i]` came from, or −1 for a cut.
    const source: number[] = [];
    for (let k = 0; k < segs; k++) {
        const a = points[k];
        outP.push(a.clone());
        source.push(k);
        const c = curves[k] ?? null;
        if (!c) { outC.push(null); continue; }
        const forward = pointOnProfileCurve(c, 0).distanceToSquared(a) <= pointOnProfileCurve(c, 1).distanceToSquared(a);
        const pieces = profileCurvePieces(c, maxSweep);
        for (let q = 0; q < pieces; q++) {
            // Piece `q` from the end at `a`: curve parameters [t0, t1].
            const s0 = q / pieces, s1 = (q + 1) / pieces;
            const [t0, t1] = forward ? [s0, s1] : [1 - s1, 1 - s0];
            outC.push(subCurve(c, t0, t1));
            if (q + 1 < pieces) { outP.push(pointOnProfileCurve(c, forward ? s1 : 1 - s1)); source.push(-1); }
        }
    }
    if (!closed) { outP.push(points[n - 1].clone()); source.push(n - 1); }
    return { points: outP, curves: outC, source };
}

/**
 * The part of a profile curve between parameters `t0 < t1` (de Casteljau
 * for a Bézier), on the same center and basis for a conic.
 * @internal
 */
export function subCurve(c: ProfileCurve, t0: number, t1: number): ProfileCurve {
    if (t0 === 0 && t1 === 1) return c;
    if (isCubicProfileCurve(c)) return bezierKindPiece(c, t0, t1, 0);
    const startAngle = c.startAngle + t0 * c.sweepAngle;
    const sweepAngle = (t1 - t0) * c.sweepAngle;
    return c.type === 'arc'
        ? normalizeArcBasis({ ...c, center: c.center.clone(), normal: c.normal.clone(), refAxis: c.refAxis.clone(), startAngle, sweepAngle })
        : { ...c, center: c.center.clone(), axisU: c.axisU.clone(), axisV: c.axisV.clone(), startAngle, sweepAngle };
}

/**
 * The largest distance of a conic arc from its chord over a piece turning
 * `delta` (an upper bound for an ellipse: its larger semi-axis).
 * @internal
 */
export function conicSagitta(c: ConicCurve, delta: number): number {
    const r = c.type === 'arc' ? c.radius : Math.max(c.axisU.length(), c.axisV.length());
    return r * (1 - libm.cos(Math.min(Math.PI, Math.abs(delta)) / 2));
}

/**
 * A profile curve as chords for the meridian proof
 * (`revolveMeridianIsSimple`): the points inside it, walked from its end at
 * `from`, and for each chord how far the curve may stand off it. A conic's
 * is its sagitta; a cubic's is the farthest control of the piece from the
 * piece's chord (a Bézier with positive weights lies in the hull of its
 * controls).
 * @internal
 */
export function profileCurveChords(c: ProfileCurve, from: Vector3, maxTurn: number, minCuts: number): { inner: Vector3[]; sag: number[] } {
    const forward = pointOnProfileCurve(c, 0).distanceToSquared(from) <= pointOnProfileCurve(c, 1).distanceToSquared(from);
    const cuts = Math.max(minCuts, Math.ceil(profileCurveTurn(c) / maxTurn));
    const inner: Vector3[] = [];
    for (let q = 1; q < cuts; q++) inner.push(pointOnProfileCurve(c, forward ? q / cuts : 1 - q / cuts));
    const sag: number[] = [];
    for (let q = 0; q < cuts; q++) {
        if (isConicCurve(c)) { sag.push(conicSagitta(c, Math.abs(c.sweepAngle) / cuts)); continue; }
        const [t0, t1] = forward ? [q / cuts, (q + 1) / cuts] : [1 - (q + 1) / cuts, 1 - q / cuts];
        const piece = bezierKindPiece(c, t0, t1, 0);
        const a = piece.controls[0], b = piece.controls[3];
        sag.push(Math.max(...piece.controls.map((p) => pointToSegment(p, a, b))));
    }
    return { inner, sag };
}

/** The distance from `p` to the segment `ab`. */
function pointToSegment(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = new Vector3().subVectors(b, a);
    const len2 = ab.lengthSq();
    const t = len2 > 0 ? Math.min(1, Math.max(0, new Vector3().subVectors(p, a).dot(ab) / len2)) : 0;
    return p.distanceTo(a.clone().addScaledVector(ab, t));
}
