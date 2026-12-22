/**
 * ADR-107 slice 0 — the ellipse edge's math.
 *
 * An ellipse is the affine image of a circle: `P(θ) = C + cos θ·U + sin θ·V`
 * with conjugate semi-diameters `U`, `V` (`EdgeCurve.EllipseCurve`). The
 * functions here follow ADR-107 D6's sorting rule:
 *
 * - **Affine-covariant questions** (evaluation, tangent direction,
 *   splitting, the bounding box, crossings with a line or a plane, tangent
 *   lines from a point, sector area and centroid) are answered by pulling
 *   the question back to the unit circle, in closed form.
 * - **Metric questions** (length, nearest point) have their own numerics:
 *   adaptive Gauss–Legendre quadrature for length, a scan and Newton for
 *   the nearest point. Neither has a closed form.
 *
 * Coordinates: every point `p` is written `p = C + x·U + y·V + h·N`, `N`
 * the unit plane normal `U × V / |U × V|`. `(x, y)` are the point's
 * coordinates in the source circle's frame; the curve is `x² + y² = 1`.
 * @internal
 */
import { Matrix3, type Matrix4, Vector3 } from './linear';

import type { ArcCurve, EllipseCurve } from '../half-edge/EdgeCurve';
import { normalizeArcBasis } from '../half-edge/EdgeCurve';
import { TOLERANCES } from './KernelTolerances';
import { angleToParameter, isAngleInArcSpan } from './ArcMath';
import { FLOAT64_EPSILON } from './tolerances/basis';
import { ELLIPSE_LENGTH_REL, ELLIPSE_SKEW_SIN } from './tolerances/math';
import { boundedSegments } from './curveBudget';
import { hypot2, hypot3 } from './hypot';
import * as libm from './fdlibm';

const TWO_PI = 2 * Math.PI;

// ─── Evaluation ──────────────────────────────────────────────────

/**
 * The angle `θ` at parameter `t`.
 * @internal
 */
export function ellipseAngle(e: EllipseCurve, t: number): number {
    return e.startAngle + t * e.sweepAngle;
}

/**
 * The point at parameter `t ∈ [0, 1]`.
 * @internal
 */
export function pointOnEllipse(e: EllipseCurve, t: number): Vector3 {
    const th = ellipseAngle(e, t);
    return e.center.clone().addScaledVector(e.axisU, libm.cos(th)).addScaledVector(e.axisV, libm.sin(th));
}

/**
 * The point at angle `θ` (not a parameter).
 * @internal
 */
export function pointOnEllipseAtAngle(e: EllipseCurve, th: number): Vector3 {
    return e.center.clone().addScaledVector(e.axisU, libm.cos(th)).addScaledVector(e.axisV, libm.sin(th));
}

/**
 * `dP/dt` at `t`: `sweepAngle · (−sin θ·U + cos θ·V)`.
 * @internal
 */
export function ellipseDerivative(e: EllipseCurve, t: number): Vector3 {
    const th = ellipseAngle(e, t);
    return new Vector3()
        .addScaledVector(e.axisU, -libm.sin(th))
        .addScaledVector(e.axisV, libm.cos(th))
        .multiplyScalar(e.sweepAngle);
}

/**
 * The unit tangent at `t`, in the direction of increasing `t`.
 * @internal
 */
export function ellipseTangentAt(e: EllipseCurve, t: number): Vector3 {
    const d = ellipseDerivative(e, t);
    const len = d.length();
    return len > 0 ? d.divideScalar(len) : d;
}

/**
 * The unit normal of the ellipse's plane, `U × V / |U × V|`, or `null`
 * when the semi-diameters are parallel (the curve has collapsed).
 * @internal
 */
export function ellipseNormal(e: Pick<EllipseCurve, 'axisU' | 'axisV'>): Vector3 | null {
    const n = new Vector3().crossVectors(e.axisU, e.axisV);
    const len = n.length();
    if (!(len > TOLERANCES.ellipseCollapseRel * e.axisU.length() * e.axisV.length()) || !Number.isFinite(len)) return null;
    return n.divideScalar(len);
}

/**
 * Whether the curve has collapsed onto a segment (ADR-107 D1's invariant):
 * `|U × V| ≤ ε·|U|·|V|`, or a semi-diameter of zero length.
 * @internal
 */
export function isEllipseCollapsed(e: Pick<EllipseCurve, 'axisU' | 'axisV'>): boolean {
    return ellipseNormal(e) === null;
}

// ─── The principal form ──────────────────────────────────────────

/**
 * The principal axes of an ellipse (ADR-107 D2): the conjugate pair that
 * is perpendicular, `U_φ = cos φ·U + sin φ·V`, `V_φ = −sin φ·U + cos φ·V`
 * with `tan 2φ = 2U·V / (|U|² − |V|²)`, ordered so `major` is the longer.
 * The same curve, the same parameter: `θ_principal = θ − φ`.
 * @internal
 */
export interface EllipsePrincipalForm {
    /** The semi-major axis vector (length `a`). */
    major: Vector3;
    /** The semi-minor axis vector (length `b`), `major`'s conjugate. */
    minor: Vector3;
    /** `a ≥ b`. */
    a: number;
    b: number;
    /** `θ − θ_principal`: the curve's angle at a point minus its principal angle. */
    phi: number;
}

/**
 * The ellipse's principal axes, in closed form (no iteration). For a
 * circle (`U ⟂ V`, `|U| = |V|`) `φ` is 0 and the pair is `U`, `V`.
 * @internal
 */
export function ellipsePrincipalForm(e: Pick<EllipseCurve, 'axisU' | 'axisV'>): EllipsePrincipalForm {
    const U = e.axisU, V = e.axisV;
    const p = U.lengthSq() - V.lengthSq();
    const q = 2 * U.dot(V);
    let phi = p === 0 && q === 0 ? 0 : 0.5 * libm.atan2(q, p);
    const c = libm.cos(phi), s = libm.sin(phi);
    let major = U.clone().multiplyScalar(c).addScaledVector(V, s);
    let minor = U.clone().multiplyScalar(-s).addScaledVector(V, c);
    if (minor.lengthSq() > major.lengthSq()) {
        // φ + π/2: U_φ' = V_φ, V_φ' = −U_φ.
        const m = major;
        major = minor;
        minor = m.negate();
        phi += Math.PI / 2;
    }
    return { major, minor, a: major.length(), b: minor.length(), phi };
}

/**
 * `e` written on its principal axes (`ellipsePrincipalForm`: the same
 * curve, the same parameter, `θ_principal = θ − φ`) where its conjugate
 * semi-diameters are nearly parallel (sine of their angle under
 * {@link ELLIPSE_SKEW_SIN}); `e` itself otherwise. A plane section of a
 * cylinder by a plane all but along its axis has such a pair, each the
 * image of a rail radius stretched by the plane's slope (fuzz hunt
 * 4293349a53: a box side 1e-7 rad off a cylinder's axis, semi-diameters
 * 7e6 long and 1e-14 from antiparallel); through them a point's angle
 * (`ellipseCoordinates`) is read off a canceled determinant, and a split
 * found a point on the edge past its ends.
 * @internal
 */
export function principalIfSkewed(e: EllipseCurve): EllipseCurve {
    const lu = e.axisU.length(), lv = e.axisV.length();
    if (!(lu > 0 && lv > 0) || new Vector3().crossVectors(e.axisU, e.axisV).length() >= ELLIPSE_SKEW_SIN * lu * lv) return e;
    const pf = ellipsePrincipalForm(e);
    if (!(pf.b > 0)) return e;
    return { ...e, center: e.center.clone(), axisU: pf.major, axisV: pf.minor, startAngle: e.startAngle - pf.phi };
}

/**
 * The two foci, `C ± √(a² − b²)·major/a` (ADR-107 Q6), or `null` for a
 * round ellipse (D5's test: its foci are its center) or a collapsed one.
 * @internal
 */
export function ellipseFoci(e: Pick<EllipseCurve, 'center' | 'axisU' | 'axisV'>): [Vector3, Vector3] | null {
    if (isEllipseRound(e) || isEllipseCollapsed(e)) return null;
    const pf = ellipsePrincipalForm(e);
    const c = Math.sqrt(Math.max(0, pf.a * pf.a - pf.b * pf.b));
    if (!(c > 0) || !(pf.a > 0)) return null;
    const dir = pf.major.clone().divideScalar(pf.a);
    return [e.center.clone().addScaledVector(dir, c), e.center.clone().addScaledVector(dir, -c)];
}

/**
 * The semi-major axis length `a` (the largest singular value of `[U V]`).
 * @internal
 */
export function ellipseMajorRadius(e: Pick<EllipseCurve, 'axisU' | 'axisV'>): number {
    // σ_max² = (|U|² + |V|² + √((|U|² − |V|²)² + 4(U·V)²)) / 2
    const uu = e.axisU.lengthSq(), vv = e.axisV.lengthSq(), uv = e.axisU.dot(e.axisV);
    return Math.sqrt((uu + vv + hypot2(uu - vv, 2 * uv)) / 2);
}

// ─── Conversions and the round test (ADR-107 D5) ─────────────────

/**
 * The arc as an ellipse: `U = r·refAxis`, `V = r·(normal × refAxis)`, the
 * same angles. Exact; the parameter is the arc's own.
 * @internal
 */
export function ellipseFromArc(arc: ArcCurve): EllipseCurve {
    const binormal = new Vector3().crossVectors(arc.normal, arc.refAxis);
    return {
        type: 'ellipse',
        center: arc.center.clone(),
        axisU: arc.refAxis.clone().multiplyScalar(arc.radius),
        axisV: binormal.multiplyScalar(arc.radius),
        startAngle: arc.startAngle,
        sweepAngle: arc.sweepAngle,
    };
}

/**
 * Whether the semi-diameters are equal and perpendicular to within
 * `TOLERANCES.ellipseRoundRel` (ADR-107 D5).
 * @internal
 */
export function isEllipseRound(e: Pick<EllipseCurve, 'axisU' | 'axisV'>): boolean {
    const lu = e.axisU.length(), lv = e.axisV.length();
    const eps = TOLERANCES.ellipseRoundRel;
    return Math.abs(lu - lv) <= eps * Math.max(lu, lv) && Math.abs(e.axisU.dot(e.axisV)) <= eps * lu * lv;
}

/**
 * The circular arc a round ellipse is: `refAxis = U/|U|`, `normal = N`,
 * `radius = |U|`, the same angles. `null` when the ellipse is not round
 * or has collapsed.
 * @internal
 */
export function arcFromRoundEllipse(e: EllipseCurve): ArcCurve | null {
    if (!isEllipseRound(e)) return null;
    const n = ellipseNormal(e);
    const r = e.axisU.length();
    if (!n || !(r > 0)) return null;
    return normalizeArcBasis({
        type: 'arc',
        center: e.center.clone(),
        normal: n,
        radius: r,
        startAngle: e.startAngle,
        sweepAngle: e.sweepAngle,
        refAxis: e.axisU.clone().divideScalar(r),
    });
}

/**
 * ADR-107 D5, ruling N1: every write of an ellipse goes through here. A
 * round ellipse comes back as the arc it is; anything else unchanged (the
 * same object).
 * @internal
 */
export function normalizeConic(e: EllipseCurve): ArcCurve | EllipseCurve {
    return arcFromRoundEllipse(e) ?? e;
}

// ─── Coordinates in the source circle's frame ────────────────────

/**
 * How many times larger than the coordinates they give the Gram solve's
 * products may be (ten bits of the 52 lost) before {@link ellipseCoordinates}
 * reads the point against the dual basis instead.
 */
const GRAM_CANCELLATION_LIMIT = 1024;

/**
 * `p = C + x·U + y·V + h·N`. `null` when the ellipse has collapsed.
 *
 * Solved by the Gram system `[U·U U·V; U·V V·V]`, unless its products
 * cancel: on a long, thin ellipse with skewed semi-diameters (a plane a
 * hair off parallel to a cylinder's axis cuts one 1.3e7 across, its center
 * 5e6 away) the solve subtracts two products of 1e20 to get one of 1e13,
 * and the point it read was up to 8e-4 along the curve from the one asked:
 * a seam split at a corner landed beside it (fuzz hunt d51db0e2ea, tenth
 * cause). There the point is read against the dual basis,
 * `x = w·(V × M) / |M|²` and `y = w·(M × U) / |M|²` with `M = U × V` and
 * `w = p − C`: each dual vector is square to the other semi-diameter, so
 * neither dot product cancels. (Elsewhere the Gram solve is kept, to the
 * last bit: some refusals hang on it.)
 * @internal
 */
export function ellipseCoordinates(e: EllipseCurve, p: Vector3): { x: number; y: number; h: number } | null {
    const n = ellipseNormal(e);
    if (!n) return null;
    const w = new Vector3().subVectors(p, e.center);
    const h = w.dot(n);
    const uu = e.axisU.lengthSq(), vv = e.axisV.lengthSq(), uv = e.axisU.dot(e.axisV);
    const det = uu * vv - uv * uv;
    const wu = w.dot(e.axisU), wv = w.dot(e.axisV);
    const nx = vv * wu - uv * wv, ny = uu * wv - uv * wu;
    const products = Math.abs(vv * wu) + Math.abs(uv * wv) + Math.abs(uu * wv) + Math.abs(uv * wu);
    if (products <= GRAM_CANCELLATION_LIMIT * (Math.abs(nx) + Math.abs(ny))) return { x: nx / det, y: ny / det, h };
    const m = new Vector3().crossVectors(e.axisU, e.axisV);
    const mm = m.lengthSq();
    return { x: w.dot(new Vector3().crossVectors(e.axisV, m)) / mm, y: w.dot(new Vector3().crossVectors(m, e.axisU)) / mm, h };
}

/**
 * The angle `θ` of a point, read through the affine pull-back: for a
 * point on the curve, the `θ` it is at; for any other point of the plane,
 * the `θ` of the curve point on the same ray from the center in the source
 * circle's frame. NOT the nearest point (that is metric; see
 * {@link nearestPointOnEllipse}).
 * @internal
 */
export function pointToEllipseAngle(e: EllipseCurve, p: Vector3): number {
    const c = ellipseCoordinates(e, p);
    return c ? libm.atan2(c.y, c.x) : 0;
}

/**
 * The parameter `t` of a point ON the curve (see {@link pointToEllipseAngle}),
 * clamped to `[0, 1]`.
 * @internal
 */
export function ellipseParameterOfPoint(e: EllipseCurve, p: Vector3): number {
    return angleToParameter(pointToEllipseAngle(e, p), e.startAngle, e.sweepAngle);
}

// ─── Splitting ───────────────────────────────────────────────────

/**
 * Split at parameter `t` into `[before, after]`: the same `C`, `U`, `V`,
 * the angle interval cut at `θ(t)`. Exact.
 * @internal
 */
export function splitEllipseAtParameter(e: EllipseCurve, t: number): [EllipseCurve, EllipseCurve] {
    const mk = (startAngle: number, sweepAngle: number): EllipseCurve => ({
        type: 'ellipse',
        center: e.center.clone(),
        axisU: e.axisU.clone(),
        axisV: e.axisV.clone(),
        startAngle,
        sweepAngle,
    });
    return [mk(e.startAngle, t * e.sweepAngle), mk(e.startAngle + t * e.sweepAngle, (1 - t) * e.sweepAngle)];
}

/**
 * The same curve walked the other way: it starts at the old end and its
 * sweep is negated. `C`, `U`, `V` are untouched.
 * @internal
 */
export function reverseEllipse(e: EllipseCurve): EllipseCurve {
    return {
        type: 'ellipse',
        center: e.center.clone(),
        axisU: e.axisU.clone(),
        axisV: e.axisV.clone(),
        startAngle: e.startAngle + e.sweepAngle,
        sweepAngle: -e.sweepAngle,
    };
}

// ─── Tessellation ────────────────────────────────────────────────

/**
 * Segments for a chord deviation of at most `maxDeviation`: uniform in
 * `θ`, counted as for a circle of the major radius `a`. A sub-arc of the
 * unit circle lies within `1 − cos(Δθ/2)` of its chord, and the map
 * `[U V]` stretches no distance by more than `a`, so the image lies within
 * `a·(1 − cos(Δθ/2))` of the image chord (ADR-107 D6, "a safe bound").
 * @internal
 */
export function ellipseSegmentCount(e: EllipseCurve, maxDeviation: number): number {
    const a = ellipseMajorRadius(e);
    if (!(a > 0) || maxDeviation >= a) return 1;
    const thetaPerSeg = 2 * libm.acos(1 - maxDeviation / a);
    // A deviation below a float's resolution of the radius makes the step
    // 0, and a stored sweep may be anything: either asked for unbounded points.
    return boundedSegments(Math.ceil(Math.abs(e.sweepAngle) / thetaPerSeg));
}

/**
 * `segments + 1` points uniform in `θ`.
 * @internal
 */
export function tessellateEllipse(e: EllipseCurve, segments: number): Vector3[] {
    const points: Vector3[] = [];
    for (let i = 0; i <= segments; i++) points.push(pointOnEllipse(e, i / segments));
    return points;
}

/**
 * Adaptive tessellation at a chord deviation of at most `maxDeviation`
 * (see {@link ellipseSegmentCount}).
 * @internal
 */
export function tessellateEllipseAdaptive(e: EllipseCurve, maxDeviation: number): Vector3[] {
    return tessellateEllipse(e, ellipseSegmentCount(e, maxDeviation));
}

// ─── Bounding box ────────────────────────────────────────────────

/**
 * The axis-aligned box, in closed form: coordinate `i` is
 * `C_i + cos θ·U_i + sin θ·V_i`, extreme at `θ = atan2(V_i, U_i)` and
 * `+π` (where the full ellipse reaches `C_i ± √(U_i² + V_i²)`), kept when
 * inside the sweep, with the two end points.
 * @internal
 */
export function ellipseBoundingBox(e: EllipseCurve): { min: Vector3; max: Vector3 } {
    const p0 = pointOnEllipse(e, 0);
    const p1 = pointOnEllipse(e, 1);
    const min = p0.clone().min(p1);
    const max = p0.clone().max(p1);
    const full = Math.abs(e.sweepAngle) >= TWO_PI;
    for (let i = 0; i < 3; i++) {
        const u = e.axisU.getComponent(i), v = e.axisV.getComponent(i);
        const c = e.center.getComponent(i);
        const crit = libm.atan2(v, u);
        for (const th of [crit, crit + Math.PI]) {
            if (!full && !isAngleInArcSpan(th, e.startAngle, e.sweepAngle)) continue;
            const val = c + libm.cos(th) * u + libm.sin(th) * v;
            if (val < min.getComponent(i)) min.setComponent(i, val);
            if (val > max.getComponent(i)) max.setComponent(i, val);
        }
    }
    return { min, max };
}

// ─── Area and centroid ───────────────────────────────────────────

/**
 * The area of the sector from the center over the sweep:
 * `½·|U × V|·|sweepAngle|` (`π·|U × V|` for a full ellipse, `π a b`).
 * @internal
 */
export function ellipseSectorArea(e: EllipseCurve): number {
    return 0.5 * new Vector3().crossVectors(e.axisU, e.axisV).length() * Math.abs(e.sweepAngle);
}

/**
 * The centroid of the sector from the center over the sweep. Affine maps
 * keep centroids, so it is the image of the unit-circle sector's,
 * `(2/3)·(sin θ₁ − sin θ₀, cos θ₀ − cos θ₁) / (θ₁ − θ₀)`.
 * @internal
 */
export function ellipseSectorCentroid(e: EllipseCurve): Vector3 {
    const t0 = e.startAngle, t1 = e.startAngle + e.sweepAngle;
    if (e.sweepAngle === 0) return pointOnEllipse(e, 0);
    const k = 2 / (3 * (t1 - t0));
    const x = k * (libm.sin(t1) - libm.sin(t0));
    const y = k * (libm.cos(t0) - libm.cos(t1));
    return e.center.clone().addScaledVector(e.axisU, x).addScaledVector(e.axisV, y);
}

// ─── Crossings ───────────────────────────────────────────────────

/**
 * Line segment × ellipse, in 3D, by pull-back to the unit circle: 0, 1 or
 * 2 hits. A segment in the ellipse's plane (both ends within
 * `planeTolerance`) is a quadratic in the segment's parameter; one that
 * crosses the plane can meet the curve only there. A tangent contact
 * (the segment passes within `tolerance` of the curve without crossing it)
 * is reported once. Hits outside the segment or the sweep are dropped.
 *
 * `point` is on the segment; `tLine` and `tEllipse` are clamped to `[0, 1]`.
 * @internal
 */
export function intersectLineEllipse(
    lineStart: Vector3,
    lineEnd: Vector3,
    e: EllipseCurve,
    tolerance: number,
    planeTolerance: number = tolerance,
): { point: Vector3; tLine: number; tEllipse: number }[] {
    const out: { point: Vector3; tLine: number; tEllipse: number }[] = [];
    const c0 = ellipseCoordinates(e, lineStart);
    const c1 = ellipseCoordinates(e, lineEnd);
    if (!c0 || !c1) return out;
    const len = lineStart.distanceTo(lineEnd);
    const sSlack = len > 0 ? tolerance / len : 0;
    const keep = (s: number, x: number, y: number) => {
        if (s < -sSlack || s > 1 + sSlack) return;
        const th = libm.atan2(y, x);
        const full = Math.abs(e.sweepAngle) >= TWO_PI;
        if (!full && !isAngleInArcSpan(th, e.startAngle, e.sweepAngle)) return;
        const sc = Math.max(0, Math.min(1, s));
        const point = lineStart.clone().lerp(lineEnd, sc);
        const tEllipse = angleToParameter(th, e.startAngle, e.sweepAngle);
        // The span's slack is an angle: on a long, nearly flat ellipse (a
        // plane 1e-7 rad off a cylinder's axis cuts one 1.5e7 across) it
        // reaches millimeters past an end, so a crossing read as the end
        // must lie at it (fuzz hunt fb9ff3ce53).
        if (!full && (tEllipse <= 0 || tEllipse >= 1) && pointOnEllipse(e, tEllipse).distanceTo(point) > 2 * tolerance) return;
        out.push({ point, tLine: sc, tEllipse });
    };
    /** World distance from the plane point at coordinates `(x, y)` to the curve on its ray. */
    const missAt = (x: number, y: number) => {
        const r = hypot2(x, y);
        if (!(r > 0)) return Infinity;
        const k = 1 - 1 / r;
        return new Vector3().addScaledVector(e.axisU, x * k).addScaledVector(e.axisV, y * k).length();
    };

    if (Math.abs(c0.h) <= planeTolerance && Math.abs(c1.h) <= planeTolerance) {
        const dx = c1.x - c0.x, dy = c1.y - c0.y;
        const a = dx * dx + dy * dy;
        if (!(a > 0)) return out;
        const b = 2 * (c0.x * dx + c0.y * dy);
        const c = c0.x * c0.x + c0.y * c0.y - 1;
        const disc = b * b - 4 * a * c;
        const sMid = -b / (2 * a);
        const xm = c0.x + sMid * dx, ym = c0.y + sMid * dy;
        if (disc <= 0 || missAt(xm, ym) <= tolerance) {
            // Clear of the curve, or touching it: one contact at the closest
            // approach (in the circle's frame), if close enough in the world.
            if (missAt(xm, ym) <= tolerance) keep(sMid, xm, ym);
            return out;
        }
        const sq = Math.sqrt(disc);
        // Stable roots.
        const qr = -0.5 * (b + Math.sign(b || 1) * sq);
        const roots = [qr / a, c / qr].sort((p, q) => p - q);
        for (const s of roots) keep(s, c0.x + s * dx, c0.y + s * dy);
        return out;
    }
    // Crossing the plane: the only candidate is where it does.
    const dh = c0.h - c1.h;
    if (Math.abs(dh) <= 0) return out;
    const s = c0.h / dh;
    const x = c0.x + s * (c1.x - c0.x), y = c0.y + s * (c1.y - c0.y);
    if (missAt(x, y) > planeTolerance) return out;
    keep(s, x, y);
    return out;
}

/**
 * Plane × ellipse: the parameters where the curve crosses the plane
 * `n·p = d`, in closed form (`n·C − d + cos θ·n·U + sin θ·n·V = 0`), in
 * the sweep. A curve lying in the plane (within `tolerance`) returns
 * `'in-plane'`.
 * @internal
 */
export function intersectPlaneEllipse(
    e: EllipseCurve,
    n: Vector3,
    d: number,
    tolerance: number,
): number[] | 'in-plane' {
    const A = n.dot(e.axisU), B = n.dot(e.axisV), K = n.dot(e.center) - d;
    const R = hypot2(A, B);
    if (R <= tolerance && Math.abs(K) <= tolerance) return 'in-plane';
    if (!(R > 0) || Math.abs(K) > R) {
        // No crossing; a touch within tolerance is one contact.
        if (R > 0 && Math.abs(Math.abs(K) - R) <= tolerance) {
            const th = libm.atan2(B, A) + (K > 0 ? Math.PI : 0);
            const full = Math.abs(e.sweepAngle) >= TWO_PI;
            return full || isAngleInArcSpan(th, e.startAngle, e.sweepAngle)
                ? [angleToParameter(th, e.startAngle, e.sweepAngle)] : [];
        }
        return [];
    }
    // A cos θ + B sin θ = −K  ⇔  R cos(θ − α) = −K.
    const alpha = libm.atan2(B, A);
    const delta = libm.acos(Math.max(-1, Math.min(1, -K / R)));
    const full = Math.abs(e.sweepAngle) >= TWO_PI;
    const ths = delta === 0 ? [alpha] : [alpha - delta, alpha + delta];
    return ths
        .filter((th) => full || isAngleInArcSpan(th, e.startAngle, e.sweepAngle))
        .map((th) => angleToParameter(th, e.startAngle, e.sweepAngle))
        .sort((p, q) => p - q);
}

/**
 * The points where lines through `p` (in the ellipse's plane, outside the
 * curve) touch it: the images of the unit circle's tangent points from
 * `(x, y)`, `θ = atan2(y, x) ± acos(1/r)`. As parameters in the sweep.
 * @internal
 */
export function ellipseTangentPointsFrom(e: EllipseCurve, p: Vector3): number[] {
    const c = ellipseCoordinates(e, p);
    if (!c) return [];
    const r = hypot2(c.x, c.y);
    if (!(r > 1)) return [];
    const base = libm.atan2(c.y, c.x);
    const half = libm.acos(1 / r);
    const full = Math.abs(e.sweepAngle) >= TWO_PI;
    return [base - half, base + half]
        .filter((th) => full || isAngleInArcSpan(th, e.startAngle, e.sweepAngle))
        .map((th) => angleToParameter(th, e.startAngle, e.sweepAngle));
}

// ─── Metric: nearest point and length ────────────────────────────

/** Scan samples for the nearest point. */
const NEAREST_SCAN = 32;
/** Newton iterations for the nearest point. */
const NEAREST_NEWTON = 24;

/**
 * The point of the curve nearest `p` (metric, so numeric): a scan of
 * {@link NEAREST_SCAN} samples over the sweep, Newton on
 * `(P(θ) − q)·P′(θ) = 0` from the best two, and the two end points.
 * @internal
 */
export function nearestPointOnEllipse(e: EllipseCurve, p: Vector3): { point: Vector3; t: number; distance: number } {
    let bestT = 0;
    let bestD = Infinity;
    const consider = (t: number) => {
        const tc = Math.max(0, Math.min(1, t));
        const d = pointOnEllipse(e, tc).distanceToSquared(p);
        if (d < bestD) {
            bestD = d;
            bestT = tc;
        }
    };
    const scan: { t: number; d: number }[] = [];
    for (let i = 0; i <= NEAREST_SCAN; i++) {
        const t = i / NEAREST_SCAN;
        scan.push({ t, d: pointOnEllipse(e, t).distanceToSquared(p) });
    }
    consider(0);
    consider(1);
    const seeds = scan.slice().sort((a, b) => a.d - b.d).slice(0, 2);
    const w = new Vector3();
    for (const seed of seeds) {
        let t = seed.t;
        for (let k = 0; k < NEAREST_NEWTON; k++) {
            const th = ellipseAngle(e, t);
            const cs = libm.cos(th), sn = libm.sin(th);
            // In θ: f = (P − p)·P_θ, f' = |P_θ|² + (P − p)·P_θθ, P_θθ = −(P − C).
            const Pt = new Vector3().addScaledVector(e.axisU, -sn).addScaledVector(e.axisV, cs);
            const Pr = new Vector3().addScaledVector(e.axisU, cs).addScaledVector(e.axisV, sn);
            w.copy(e.center).add(Pr).sub(p);
            const f = w.dot(Pt);
            const fp = Pt.lengthSq() - w.dot(Pr);
            if (!(fp > 0)) break;
            const dth = -f / fp;
            const tNext = Math.max(0, Math.min(1, t + dth / e.sweepAngle));
            if (Math.abs(tNext - t) <= FLOAT64_EPSILON) {
                t = tNext;
                break;
            }
            t = tNext;
        }
        consider(t);
    }
    const point = pointOnEllipse(e, bestT);
    return { point, t: bestT, distance: point.distanceTo(p) };
}

/** Relative accuracy of {@link ellipseLength}: `2⁻⁴⁰`, about a thousand ulps of 1. */
const LENGTH_REL = ELLIPSE_LENGTH_REL;

const GL5_X = [-0.906179845938664, -0.5384693101056831, 0, 0.5384693101056831, 0.906179845938664];
const GL5_W = [0.2369268850561891, 0.47862867049936647, 0.5688888888888889, 0.47862867049936647, 0.2369268850561891];

function speedAt(e: EllipseCurve, th: number): number {
    const c = libm.cos(th), s = libm.sin(th);
    const ux = -s * e.axisU.x + c * e.axisV.x;
    const uy = -s * e.axisU.y + c * e.axisV.y;
    const uz = -s * e.axisU.z + c * e.axisV.z;
    return hypot3(ux, uy, uz);
}

function gl5(e: EllipseCurve, a: number, b: number): number {
    const h = (b - a) / 2, m = (a + b) / 2;
    let sum = 0;
    for (let i = 0; i < 5; i++) sum += GL5_W[i] * speedAt(e, m + h * GL5_X[i]);
    return sum * h;
}

function adaptiveLength(e: EllipseCurve, a: number, b: number, whole: number, tol: number, depth: number): number {
    const m = (a + b) / 2;
    const left = gl5(e, a, m), right = gl5(e, m, b);
    if (depth <= 0 || Math.abs(left + right - whole) <= tol) return left + right;
    return adaptiveLength(e, a, m, left, tol / 2, depth - 1) + adaptiveLength(e, m, b, right, tol / 2, depth - 1);
}

/**
 * The length of the curve between parameters `t0` and `t1` (default the
 * whole edge): `∫|P′(θ)| dθ`, an elliptic integral with no closed form
 * (and not `π(a + b)`), by adaptive five-point Gauss–Legendre to a
 * relative {@link LENGTH_REL}.
 * @internal
 */
export function ellipseLength(e: EllipseCurve, t0 = 0, t1 = 1): number {
    const th0 = ellipseAngle(e, Math.min(t0, t1));
    const th1 = ellipseAngle(e, Math.max(t0, t1));
    const lo = Math.min(th0, th1), hi = Math.max(th0, th1);
    if (!(hi > lo)) return 0;
    // Quarter-turn pieces keep each integrand smooth on its interval.
    const pieces = Math.max(1, Math.ceil((hi - lo) / (Math.PI / 4)));
    const scale = ellipseMajorRadius(e) * (hi - lo);
    let total = 0;
    for (let i = 0; i < pieces; i++) {
        const a = lo + ((hi - lo) * i) / pieces, b = lo + ((hi - lo) * (i + 1)) / pieces;
        total += adaptiveLength(e, a, b, gl5(e, a, b), LENGTH_REL * scale / pieces, 30);
    }
    return total;
}

/**
 * The conic `c` (an arc or an ellipse) as the ellipse it is under the
 * affine map `m`: `C ↦ m·C`, `U ↦ L·U`, `V ↦ L·V`, the angles unchanged
 * (ADR-107 D3). Exact for any affine map. Not normalized (D5): a round
 * image stays an ellipse, for readers that ask what it looks like.
 * @internal
 */
export function worldConicOf(c: ArcCurve | EllipseCurve, m: Matrix4): EllipseCurve {
    const e = c.type === 'arc' ? ellipseFromArc(c) : c;
    const L = new Matrix3().setFromMatrix4(m);
    return {
        type: 'ellipse',
        center: e.center.clone().applyMatrix4(m),
        axisU: e.axisU.clone().applyMatrix3(L),
        axisV: e.axisV.clone().applyMatrix3(L),
        startAngle: e.startAngle,
        sweepAngle: e.sweepAngle,
    };
}

// ─── A conic's plane frame ───────────────────────────────────────

/**
 * The plane data an arc or an ellipse carries, in the arc's field names:
 * `center`, the unit plane `normal`, a unit in-plane `refAxis` (toward
 * `t`'s `θ = 0` point), and `radius`, the largest distance of the curve
 * from its center (the arc's radius, the ellipse's major radius). For
 * consumers that need a conic's plane and size, not its shape: the frame
 * of a monogon face, an operand scale. `null` for a collapsed ellipse.
 * @internal
 */
export function conicFrameOf(c: ArcCurve | EllipseCurve): { center: Vector3; normal: Vector3; refAxis: Vector3; radius: number } | null {
    if (c.type === 'arc') return { center: c.center, normal: c.normal, refAxis: c.refAxis, radius: c.radius };
    const normal = ellipseNormal(c);
    const lu = c.axisU.length();
    if (!normal || !(lu > 0)) return null;
    return { center: c.center, normal, refAxis: c.axisU.clone().divideScalar(lu), radius: ellipseMajorRadius(c) };
}

/** Samples scanned for the point nearest a ray. */
const RAY_SCAN = 64;
/** Golden-section steps for the point nearest a ray. */
const RAY_GOLDEN = 60;

/**
 * The point of the curve nearest a ray (for picking and the on-edge snap):
 * a scan of {@link RAY_SCAN} samples of the distance from the curve to the
 * ray, then a golden-section search between the best sample's neighbors.
 * `dir` need not be unit.
 * @internal
 */
export function nearestPointOnEllipseToRay(
    e: EllipseCurve,
    origin: Vector3,
    dir: Vector3,
): { point: Vector3; t: number; distance: number } {
    const d = dir.clone().normalize();
    const w = new Vector3();
    const distAt = (t: number) => {
        const p = pointOnEllipse(e, t);
        w.subVectors(p, origin);
        const s = Math.max(0, w.dot(d));
        return w.addScaledVector(d, -s).length();
    };
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i <= RAY_SCAN; i++) {
        const dd = distAt(i / RAY_SCAN);
        if (dd < bestD) {
            bestD = dd;
            best = i;
        }
    }
    let lo = Math.max(0, (best - 1) / RAY_SCAN);
    let hi = Math.min(1, (best + 1) / RAY_SCAN);
    const g = (Math.sqrt(5) - 1) / 2;
    let a = hi - g * (hi - lo), b = lo + g * (hi - lo);
    let fa = distAt(a), fb = distAt(b);
    for (let k = 0; k < RAY_GOLDEN; k++) {
        if (fa < fb) {
            hi = b; b = a; fb = fa; a = hi - g * (hi - lo); fa = distAt(a);
        } else {
            lo = a; a = b; fa = fb; b = lo + g * (hi - lo); fb = distAt(b);
        }
    }
    let t = (lo + hi) / 2;
    let dist = distAt(t);
    if (bestD < dist) {
        t = best / RAY_SCAN;
        dist = bestD;
    }
    return { point: pointOnEllipse(e, t), t, distance: dist };
}
