/**
 * ADR-101 Phase 6 amendment (2026-11-12) — a corner that moves on a curve.
 *
 * The plane-move solve (`PlaneResolve.ts`) moves each vertex on a line,
 * `origin + t·w`. A cylinder or cone holds a vertex on its radial ruling,
 * which is right where the flat faces at the corner leave that ruling
 * free. Where a round wall meets a cap and a flat whose plane misses the
 * axis (a D-shaft's flat, a half cylinder's back moved off the axis), the
 * flats hold the vertex to the line where they meet, and as the wall's
 * radius changes the vertex slides along that line:
 *
 *     p(t) = a(t) + u(t)·d,   |p − axis| = R(p, t)
 *
 * with `a(t)` linear (the flats move linearly), `d` fixed, and `R` the
 * radius of the offset cylinder or cone at `p`'s height, linear in both.
 * Squared, the condition is a quadratic in `u` whose coefficients are
 * polynomials in `t`; the vertex is the root it sits on at `t = 0`, kept
 * by continuity. The path ends where the line stops crossing the surface
 * (the discriminant, itself a quadratic in `t`, reaches zero: the flat
 * becomes tangent and the corners on its two sides meet), so the
 * feasible range stays closed-form.
 *
 * Only one curved face at a corner is solved this way: two (crossing
 * cylinders) give a quartic and are refused, as is a line that meets the
 * surface tangentially (a filleted corner: a double root).
 */
import { Vector3 } from '../math/linear';
import type { FaceFrame, FramePlane } from './PlaneResolveFrames';
import { TOLERANCES } from '../math/KernelTolerances';

type ConeFrame = Extract<FaceFrame, { kind: 'cone' }>;

/** Two unit normals closer than this (`1 − |cos|`) are the same plane. */
const SAME_PLANE = TOLERANCES.planeResolveAgreement;
/** `sin²` of the angle between the line and the surface below which they are tangent. */
const MIN_SIN_SQ = TOLERANCES.planeResolveMinSinSq;

/**
 * A corner held by flat faces to a line and by one cylinder or cone to
 * its surface.
 * @internal
 */
export interface CornerPath {
    /** The point on the line at `t = 0` (the vertex). */
    readonly origin: Vector3;
    /** How the line's point moves per unit `t` (square to `d`). */
    readonly lineRate: Vector3;
    /** The line's unit direction. */
    readonly d: Vector3;
    readonly frame: ConeFrame;
    /** The cylinder or cone's offset per unit `t`. */
    readonly offsetRate: number;
    /** Which root: the sign of the quadratic's slope at the vertex. */
    readonly sigma: 1 | -1;
    /** The discriminant `D(t) = d0 + d1·t + d2·t²`. */
    readonly discriminant: readonly [number, number, number];
    /** The velocity at `t = 0`. */
    readonly tangent: Vector3;
}

/** The quadratic `qa·u² + qb·u + qc` in the line parameter at `t`. */
function coefficients(path: Omit<CornerPath, 'sigma' | 'discriminant' | 'tangent'>, t: number): [number, number, number] {
    const { frame, d } = path;
    const axis = frame.axis;
    const s = frame.slope;
    const q0 = path.origin.clone().addScaledVector(path.lineRate, t).sub(frame.base);
    const q0A = q0.dot(axis);
    const q0Perp = q0.addScaledVector(axis, -q0A);
    const dA = d.dot(axis);
    const dPerp = d.clone().addScaledVector(axis, -dA);
    const k = frame.radius + s * q0A + frame.front * Math.sqrt(1 + s * s) * path.offsetRate * t;
    return [
        dPerp.lengthSq() - s * s * dA * dA,
        2 * (q0Perp.dot(dPerp) - k * s * dA),
        q0Perp.lengthSq() - k * k,
    ];
}

/**
 * Plan the curved path of a corner, or `null` when it has none: the flat
 * planes do not meet in a line (fewer than two, or a point), or the line
 * meets the surface tangentially.
 *
 * `flat` are the flat faces' planes at the vertex, with their rates;
 * `lineRate` is their least-norm solution (the line's point's velocity).
 * @internal
 */
export function planCornerPath(
    origin: Vector3,
    flat: readonly FramePlane[],
    lineRate: Vector3,
    frame: FaceFrame,
    offsetRate: number,
): CornerPath | null {
    if (frame.kind !== 'cone') return null;
    let d: Vector3 | null = null;
    for (let i = 0; i < flat.length && !d; i++) {
        for (let j = i + 1; j < flat.length && !d; j++) {
            const c = new Vector3().crossVectors(flat[i].normal, flat[j].normal);
            if (c.lengthSq() > MIN_SIN_SQ) d = c.normalize();
        }
    }
    // Every flat must hold the line (else they meet in a point, not a line).
    if (!d || flat.some((p) => Math.abs(p.normal.dot(d!)) > SAME_PLANE)) return null;
    const base = { origin: origin.clone(), lineRate: lineRate.clone(), d, frame, offsetRate };
    const [, qb] = coefficients(base, 0);
    // Transversal: qb = ∇F · d, and |∇F| = 2·ρ·√(1 + s²) at the vertex
    // (ρ its distance from the axis): the sine of the angle between the
    // line and the surface's tangent plane.
    const q = origin.clone().sub(frame.base);
    const rho = q.addScaledVector(frame.axis, -q.dot(frame.axis)).length();
    const grad2 = 4 * rho * rho * (1 + frame.slope * frame.slope);
    if (!(qb * qb > MIN_SIN_SQ * grad2)) return null;
    const sigma: 1 | -1 = qb > 0 ? 1 : -1;
    // D is a quadratic in t: read it at three parameters of the corner's size.
    const h = Math.max(frame.radius, origin.clone().sub(frame.base).length());
    const disc = (t: number): number => {
        const [a, b, c] = coefficients(base, t);
        return b * b - 4 * a * c;
    };
    const dm = disc(-h);
    const d0 = disc(0);
    const dp = disc(h);
    const discriminant: [number, number, number] = [d0, (dp - dm) / (2 * h), (dp + dm - 2 * d0) / (2 * h * h)];
    // Velocity at 0: u'(0) = −qc'(0) / qb(0), qc' read the same way.
    const qcAt = (t: number): number => coefficients(base, t)[2];
    const dqc = (qcAt(h) - qcAt(-h)) / (2 * h);
    const tangent = lineRate.clone().addScaledVector(d, -dqc / qb);
    return { ...base, sigma, discriminant, tangent };
}

/**
 * Where the corner is at `t` (written into `out`), or `null` past the end
 * of its path. At `t = 0` it is the origin exactly.
 * @internal
 */
export function cornerPathAt(path: CornerPath, t: number, out = new Vector3()): Vector3 | null {
    if (t === 0) return out.copy(path.origin);
    const [qa, qb, qc] = coefficients(path, t);
    const disc = qb * qb - 4 * qa * qc;
    if (disc < 0) return null;
    // The root on the vertex's branch, in the form that stays finite as qa → 0.
    const u = (2 * qc) / (-qb - path.sigma * Math.sqrt(disc));
    if (!Number.isFinite(u)) return null;
    return out.copy(path.origin).addScaledVector(path.lineRate, t).addScaledVector(path.d, u);
}
