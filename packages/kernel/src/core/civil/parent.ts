/**
 * Parent curves of IFC 4.3 curve segments, in the plane: the line, the
 * circle, the clothoid, the polynomial spirals (second, third and seventh
 * order), the cosine and sine spirals, and the polynomial curve. Each is
 * evaluated by arc length s from its own origin, in the frame its
 * `position` sets:
 *
 * - heading θ(s) in closed form (the spirals are defined by their
 *   curvature, so θ is its integral),
 * - point p(s) in closed form for the line, circle and polynomial curve,
 *   and for the spirals by Gauss–Legendre quadrature of (cos θ, sin θ)
 *   (see quadrature.ts),
 * - signed curvature κ(s), positive turning left.
 *
 * The spirals follow IFC 4.3 and IfcOpenShell 0.9: a term A_i adds
 * sign(A_i)·s^i / |A_i|^(i+1) to the curvature; the cosine spiral's
 * curvature is 1/A0 + cos(π s / L)/A1 and the sine spiral's is
 * 1/A0 + s/(A1|A1|) + sin(2π s / L)/A2, with L the length of the curve
 * segment that uses it.
 */
import { civilRefusal, finite } from './refusal';
import { say } from '../messages/say';
import { chord, gaussLegendre } from './quadrature';
import type { Point2 } from '../analysis/Unfolding';
import { FLOAT64_EPSILON, UNIT_ZERO } from '../math/tolerances/basis';
import * as libm from '../math/fdlibm';

/**
 * An `IfcAxis2Placement2D`: where the parent's origin is and the angle of its x axis (radians, counterclockwise).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Placement2 {
    /** Where the parent curve's origin is, in meters. */
    readonly location: Point2;
    /** The angle of the parent curve's x axis, in radians counterclockwise. */
    readonly direction: number;
}

/**
 * A parent curve as IFC 4.3 states it (lengths already in meters, angles in radians).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ParentSpec =
    | {
        /** `IfcLine`. */
        readonly kind: 'line';
        /** A point the line passes through, at parameter 0. */
        readonly point: Point2;
        /** The line's direction as a vector. Its magnitude counts for parameter values. */
        readonly direction: Point2;
    }
    | {
        /** `IfcCircle`. */
        readonly kind: 'circle';
        /** Where the circle's center is, and the direction of its parameter 0. */
        readonly position?: Placement2;
        /** The radius, in meters. */
        readonly radius: number;
    }
    | {
        /** `IfcClothoid`. */
        readonly kind: 'clothoid';
        /** Where the clothoid's origin is, and its direction there. */
        readonly position?: Placement2;
        /** The clothoid constant A, in meters: the curvature at arc length s is s / (A·|A|). */
        readonly clothoidConstant: number;
    }
    | {
        /** `IfcSecondOrderPolynomialSpiral`, `IfcThirdOrderPolynomialSpiral` or `IfcSeventhOrderPolynomialSpiral`. */
        readonly kind: 'polynomialSpiral';
        /** Where the spiral's origin is, and its direction there. */
        readonly position?: Placement2;
        /** `terms[i]` is the term A_i (constant, linear, quadratic…), in meters. An absent or 0 term adds nothing. */
        readonly terms: readonly (number | null | undefined)[];
    }
    | {
        /** `IfcCosineSpiral`. */
        readonly kind: 'cosineSpiral';
        /** Where the spiral's origin is, and its direction there. */
        readonly position?: Placement2;
        /** The cosine term A1, in meters. */
        readonly cosineTerm: number;
        /** The constant term A0, in meters. Absent or null adds nothing. */
        readonly constantTerm?: number | null;
    }
    | {
        /** `IfcSineSpiral`. */
        readonly kind: 'sineSpiral';
        /** Where the spiral's origin is, and its direction there. */
        readonly position?: Placement2;
        /** The sine term A2, in meters. */
        readonly sineTerm: number;
        /** The linear term A1, in meters. Absent or null adds nothing. */
        readonly linearTerm?: number | null;
        /** The constant term A0, in meters. Absent or null adds nothing. */
        readonly constantTerm?: number | null;
    }
    | {
        /** `IfcPolynomialCurve` in the plane. */
        readonly kind: 'polynomialCurve';
        /** Where the curve's origin is, and its x axis. */
        readonly position?: Placement2;
        /** The coefficients of x as a polynomial in the parameter, constant first. */
        readonly coefficientsX: readonly number[];
        /** The coefficients of y as a polynomial in the parameter, constant first. */
        readonly coefficientsY: readonly number[];
    };

/**
 * A parent curve ready to evaluate by arc length from its origin.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Parent {
    /** The kind of curve. */
    readonly kind: ParentSpec['kind'];
    /** The direction the curve runs at arc length `s`, in radians counterclockwise from +x. */
    heading(s: number): number;
    /** The signed curvature at arc length `s`, in 1/meters, positive turning left. */
    curvature(s: number): number;
    /** The point at arc length `s`. */
    point(s: number): Point2;
    /** p(b) − p(a), cheaper and more exact than two points when the curve is integrated. */
    span(a: number, b: number): Point2;
    /** The arc length at an `IfcParameterValue`, the parameter as IFC defines it for this kind. */
    lengthAtParameter(u: number): number;
    /** The parameter at an arc length (the inverse of lengthAtParameter). */
    parameterAtLength(s: number): number;
}

const rotate = (v: Point2, a: number): Point2 => {
    const c = libm.cos(a), s = libm.sin(a);
    return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
};

/** A parent whose local heading, curvature and (optionally) point are given, set in `position`. */
function placed(kind: ParentSpec['kind'], position: Placement2 | undefined, local: {
    heading(s: number): number; curvature(s: number): number; point?(s: number): Point2; lengthAtParameter(u: number): number; parameterAtLength(s: number): number;
}): Parent {
    const o = position?.location ?? [0, 0], phi = position?.direction ?? 0;
    const span = local.point
        ? (a: number, b: number): Point2 => { const pa = local.point!(a), pb = local.point!(b); return rotate([pb[0] - pa[0], pb[1] - pa[1]], phi); }
        : (a: number, b: number): Point2 => rotate(chord(local.heading, a, b), phi);
    return {
        kind,
        heading: (s) => local.heading(s) + phi,
        curvature: local.curvature,
        point: (s) => { const d = local.point ? rotate(local.point(s), phi) : span(0, s); return [o[0] + d[0], o[1] + d[1]]; },
        span,
        lengthAtParameter: local.lengthAtParameter,
        parameterAtLength: local.parameterAtLength,
    };
}

/** sign(a)·x / |a|^n, the polynomial spiral's way of writing a coefficient; 0 for an absent term. */
const term = (a: number | null | undefined, n: number): number => (a ? Math.sign(a) / Math.pow(Math.abs(a), n) : 0);

/**
 * Builds a parent. `segmentLength` is the length of the curve segment that
 * uses it (the cosine and sine spirals are scaled by it); `radiansPerUnit`
 * converts a circle's parameter value (an angle in the file's plane angle
 * unit) to radians.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function makeParent(spec: ParentSpec, segmentLength: number, radiansPerUnit = 1): Parent {
    switch (spec.kind) {
        case 'line': {
            const [px, py] = spec.point, [dx, dy] = spec.direction;
            const m = Math.sqrt(dx * dx + dy * dy);
            if (!(m > 0)) throw civilRefusal('bad-input', say('civil.line-no-direction'));
            const ux = dx / m, uy = dy / m, h = libm.atan2(uy, ux);
            return {
                kind: 'line',
                heading: () => h,
                curvature: () => 0,
                point: (s) => [px + ux * s, py + uy * s],
                span: (a, b) => [ux * (b - a), uy * (b - a)],
                lengthAtParameter: (u) => u * m,
                parameterAtLength: (s) => s / m,
            };
        }
        case 'circle': {
            const r = finite(spec.radius, 'radius');
            if (!(r > 0)) throw civilRefusal('bad-input', say('civil.circle-radius'));
            return placed('circle', spec.position, {
                heading: (s) => s / r + Math.PI / 2,
                curvature: () => 1 / r,
                point: (s) => [r * libm.cos(s / r), r * libm.sin(s / r)],
                lengthAtParameter: (u) => r * u * radiansPerUnit,
                parameterAtLength: (s) => s / (r * radiansPerUnit),
            });
        }
        case 'clothoid':
            return makeParent({ kind: 'polynomialSpiral', position: spec.position, terms: [null, finite(spec.clothoidConstant, 'clothoidConstant')] }, segmentLength);
        case 'polynomialSpiral': {
            // κ = Σ c_i s^i with c_i = sign(A_i)/|A_i|^(i+1); θ = Σ c_i s^(i+1)/(i+1).
            const c = spec.terms.map((a, i) => term(a === null || a === undefined ? a : finite(a, `terms[${i}]`), i + 1));
            const kind = spec.kind;
            const spiral = placed(kind, spec.position, {
                heading: (s) => { let t = 0; for (let i = c.length - 1; i >= 0; i--) t = t * s + c[i] / (i + 1); return t * s; },
                curvature: (s) => { let k = 0; for (let i = c.length - 1; i >= 0; i--) k = k * s + c[i]; return k; },
                lengthAtParameter: (u) => u,
                parameterAtLength: (s) => s,
            });
            return spiral;
        }
        case 'cosineSpiral': {
            const L = finite(segmentLength, 'segmentLength');
            const a1 = finite(spec.cosineTerm, 'cosineTerm');
            const c0 = term(spec.constantTerm, 1), c1 = a1 ? 1 / a1 : 0;
            if (!(L > 0)) throw civilRefusal('bad-input', say('civil.spiral-no-length', { spiral: 'cosine' }));
            return placed('cosineSpiral', spec.position, {
                heading: (s) => c0 * s + c1 * (L / Math.PI) * libm.sin((Math.PI * s) / L),
                curvature: (s) => c0 + c1 * libm.cos((Math.PI * s) / L),
                lengthAtParameter: (u) => u,
                parameterAtLength: (s) => s,
            });
        }
        case 'sineSpiral': {
            const L = finite(segmentLength, 'segmentLength');
            const a2 = finite(spec.sineTerm, 'sineTerm');
            const c0 = term(spec.constantTerm, 1), c1 = term(spec.linearTerm, 2), c2 = a2 ? 1 / a2 : 0;
            if (!(L > 0)) throw civilRefusal('bad-input', say('civil.spiral-no-length', { spiral: 'sine' }));
            const w = (2 * Math.PI) / L;
            return placed('sineSpiral', spec.position, {
                heading: (s) => c0 * s + (c1 * s * s) / 2 + (c2 / w) * (1 - libm.cos(w * s)),
                curvature: (s) => c0 + c1 * s + c2 * libm.sin(w * s),
                lengthAtParameter: (u) => u,
                parameterAtLength: (s) => s,
            });
        }
        case 'polynomialCurve':
            return polynomialCurve(spec);
        default:
            throw civilRefusal('unknown-kind', say('civil.unknown-kind#parent-curve', { kind: (spec as { kind: string }).kind }));
    }
}

/** Horner evaluation of Σ a_i u^i and its first two derivatives. */
function poly(a: readonly number[], u: number): [number, number, number] {
    let v = 0, d1 = 0, d2 = 0;
    for (let i = a.length - 1; i >= 0; i--) {
        d2 = d2 * u + 2 * d1;
        d1 = d1 * u + v;
        v = v * u + a[i];
    }
    return [v, d1, d2];
}

/**
 * `IfcPolynomialCurve` in the plane: x(u), y(u) polynomials. Its arc length
 * is s(u) = ∫₀ᵘ |c′| by Gauss–Legendre quadrature; u(s) is found by
 * Newton–Raphson iteration on s(u) − s.
 */
function polynomialCurve(spec: Extract<ParentSpec, { kind: 'polynomialCurve' }>): Parent {
    const cx = spec.coefficientsX.map((v, i) => finite(v, `coefficientsX[${i}]`));
    const cy = spec.coefficientsY.map((v, i) => finite(v, `coefficientsY[${i}]`));
    const speed = (u: number) => { const x = poly(cx, u)[1], y = poly(cy, u)[1]; return Math.sqrt(x * x + y * y); };
    const degree = Math.max(cx.length, cy.length);
    // Pieces short enough for the quadrature to be exact for these low degrees: the speed is the root of a polynomial.
    const arc = (u: number) => gaussLegendre(speed, 0, u, Math.max(1, Math.ceil(Math.abs(u) * degree / 50)));
    const paramAt = (s: number): number => {
        let u = s / Math.max(speed(0), UNIT_ZERO);
        for (let i = 0; i < 60; i++) {
            const step = (arc(u) - s) / speed(u);
            u -= step;
            if (Math.abs(step) <= 4 * FLOAT64_EPSILON * Math.max(1, Math.abs(u))) break;
        }
        return u;
    };
    return placed('polynomialCurve', spec.position, {
        heading: (s) => { const u = paramAt(s); return libm.atan2(poly(cy, u)[1], poly(cx, u)[1]); },
        curvature: (s) => {
            const u = paramAt(s);
            const [, x1, x2] = poly(cx, u), [, y1, y2] = poly(cy, u);
            return (x1 * y2 - y1 * x2) / Math.pow(x1 * x1 + y1 * y1, 1.5);
        },
        point: (s) => { const u = paramAt(s); return [poly(cx, u)[0], poly(cy, u)[0]]; },
        lengthAtParameter: (u) => arc(u),
        parameterAtLength: paramAt,
    });
}
