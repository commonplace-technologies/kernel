/**
 * ADR-107 — the development of a cylinder over a conic: a ruled surface
 * `S(u, v) = A(u) + v·d` whose rulings are all the same vector `d` and
 * whose rail `A` is an ellipse or a circular arc. An elliptic cylinder
 * (a right cylinder scaled unevenly across its axis), an oblique circular
 * one and an oblique elliptic one are all of this kind.
 *
 * Such a surface unrolls exactly as a right circular cylinder does, with
 * the arc's length in place of `r·θ`:
 *
 *     D(u, v) = ( s(u),  (A(u) − A(0))·d̂ + v·|d| ),
 *
 * where `s(u)` is the arc length, from `u = 0`, of the cylinder's
 * perpendicular section `A⊥(u) = A(u) − (A(u)·d̂)·d̂`. That section is the
 * rail pushed along the rulings onto a plane square to them; it is the
 * affine image of the rail (`U⊥`, `V⊥` are `U`, `V` with their `d̂`
 * components removed), so it is an ellipse with the rail's own angles, and
 * `s` is an ellipse length (`EllipseMath.ellipseLength`, adaptive
 * Gauss–Legendre to `2⁻⁴⁰` relative). There is no closed form for it (the
 * perimeter of an ellipse is an elliptic integral), but the integrand is
 * the curve's own closed-form speed, not a finite difference.
 *
 * `D` is an isometry: `D_u = (|A′⊥|, A′·d̂)` has length `|A′|`, `D_v =
 * (0, |d|)`, and `D_u·D_v = A′·d`. It is orientation-preserving in the
 * `(u, v)` chart (`D_u × D_v = |A′⊥|·|d| > 0`), as the torsal development
 * is. Every ruling develops to a vertical segment of length `|d|`; when
 * `d` is square to the rail's plane (a right cylinder) each rail develops
 * to a horizontal line, so the pattern of a whole band is a rectangle of
 * width the section's perimeter.
 *
 * On a closed band (`|sweepAngle| = 2π`) `D(u + 1, v) = D(u, v) + (L, 0)`,
 * `L` the section's perimeter.
 *
 * A general cone over an ellipse (an elliptic frustum) has no counterpart
 * here: its development turns by the length of the rail's image on the
 * unit sphere about the apex, which is another elliptic integral with no
 * closed-form speed in `u` to integrate. It goes through the torsal
 * quadrature (`TorsalDevelopment`), as before.
 * @internal
 */
import { TOLERANCES } from './KernelTolerances';
import { Vector3 } from './linear';
import type { EllipseCurve } from '../half-edge/EdgeCurve';
import { ellipseBoundingBox, ellipseLength, pointOnEllipse } from './EllipseMath';

/** Table nodes for the cumulative section length (one quadrature per node interval). */
const LENGTH_NODES = 32;
/**
 * The volume sine below which the section collapses (the rulings lie in
 * the rail's plane: the surface is flat, a planar face's business).
 */
const COLLAPSE_SINE = TOLERANCES.sinThetaDegeneracy;
/** Relative band within which `A′·d̂` vanishes: a right cylinder's rails are lines. */
const SQUARE_REL = TOLERANCES.arcOrthonormality;

/**
 * A cylinder over a conic, ready to develop.
 * @internal
 */
export interface ConicCylinderDevelopment {
    class: 'conic-cylinder';
    /** Both rails are closed: `u` wraps. */
    closed: boolean;
    /** The surface's extent (tolerance anchor). */
    scale: number;
    /** Rail A in surface parameterization: `A(u) = pointOnEllipse(rail, u)`. */
    rail: EllipseCurve;
    /** The ruling `d = B(u) − A(u)`. */
    ruling: Vector3;
    /** The perpendicular section, same angles as `rail`. */
    section: EllipseCurve;
    /** Length of the section over the whole domain (the pattern's width). */
    sectionLength: number;
    /** 3D length of a rail (every rail `S(·, v)` is a translate of A). */
    railLength: number;
    /** `d` is square to the rail's plane: each rail develops to a horizontal line. */
    railsStraight: boolean;
    /** @internal cumulative section length at `u = k / LENGTH_NODES` */
    readonly cumulative: Float64Array;
}

/**
 * The development of `S(u, v) = A(u) + v·ruling`, `A = pointOnEllipse(rail, ·)`.
 * `null` when the ruling is zero or lies in the rail's plane.
 * @internal
 */
export function conicCylinderDevelopment(rail: EllipseCurve, ruling: Vector3): ConicCylinderDevelopment | null {
    const len = ruling.length();
    if (!(len > 0) || !Number.isFinite(len)) return null;
    const dh = ruling.clone().divideScalar(len);
    const uPerp = rail.axisU.clone().addScaledVector(dh, -rail.axisU.dot(dh));
    const vPerp = rail.axisV.clone().addScaledVector(dh, -rail.axisV.dot(dh));
    const lu = rail.axisU.length(), lv = rail.axisV.length();
    const sine = new Vector3().crossVectors(uPerp, vPerp).length() / (lu * lv);
    if (!(sine > COLLAPSE_SINE)) return null;
    const section: EllipseCurve = {
        type: 'ellipse',
        center: rail.center.clone().addScaledVector(dh, -rail.center.dot(dh)),
        axisU: uPerp,
        axisV: vPerp,
        startAngle: rail.startAngle,
        sweepAngle: rail.sweepAngle,
    };
    const cumulative = new Float64Array(LENGTH_NODES + 1);
    for (let k = 0; k < LENGTH_NODES; k++) {
        cumulative[k + 1] = cumulative[k] + ellipseLength(section, k / LENGTH_NODES, (k + 1) / LENGTH_NODES);
    }
    const box = ellipseBoundingBox(rail);
    const lo = box.min.clone().min(box.min.clone().add(ruling));
    const hi = box.max.clone().max(box.max.clone().add(ruling));
    const along = Math.max(Math.abs(rail.axisU.dot(dh)), Math.abs(rail.axisV.dot(dh)));
    return {
        class: 'conic-cylinder',
        closed: Math.abs(Math.abs(rail.sweepAngle) - 2 * Math.PI) <= TOLERANCES.ellipseFullSweep,
        scale: hi.distanceTo(lo),
        rail,
        ruling: ruling.clone(),
        section,
        sectionLength: cumulative[LENGTH_NODES],
        railLength: ellipseLength(rail),
        railsStraight: along <= SQUARE_REL * Math.max(lu, lv),
        cumulative,
    };
}

/** `s(u)` for `u ∈ [0, 1]`. */
function sectionLengthTo(dev: ConicCylinderDevelopment, u: number): number {
    if (u <= 0) return 0;
    if (u >= 1) return dev.sectionLength;
    const k = Math.min(LENGTH_NODES - 1, Math.floor(u * LENGTH_NODES));
    const u0 = k / LENGTH_NODES;
    return dev.cumulative[k] + (u > u0 ? ellipseLength(dev.section, u0, u) : 0);
}

/**
 * `D(u, v)`. On a closed band any real `u` is accepted (the period is a
 * translation by the section's perimeter); on an open band `u` is clamped
 * to `[0, 1]`.
 * @internal
 */
export function developConicCylinderPoint(dev: ConicCylinderDevelopment, u: number, v: number): { x: number; y: number } {
    let k = 0;
    let f = u;
    if (dev.closed) {
        k = Math.floor(u);
        f = u - k;
    } else {
        f = Math.min(1, Math.max(0, u));
    }
    const d = dev.ruling;
    const len = d.length();
    // A right cylinder's rail is a horizontal line: keep it exactly one.
    const along = dev.railsStraight ? 0 : pointOnEllipse(dev.rail, f).sub(pointOnEllipse(dev.rail, 0)).dot(d) / len;
    return {
        x: sectionLengthTo(dev, f) + k * dev.sectionLength,
        y: along + v * len,
    };
}
