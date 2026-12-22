/**
 * ADR-106 Q4 — a plane cutting a rail-pair surface.
 *
 * Two things the re-fit (`bsp/TrimmedRailRefit.ts`) and the general
 * imprint (`half-edge/Imprint.ts`) need when a flat face meets a curved
 * one:
 *
 * - {@link planeSectionEllipse}: when the surface is a cylinder or a cone
 *   over a conic (both rails arcs or ellipses, one the translate or the
 *   homothetic image of the other: right, oblique and elliptic cylinders,
 *   cones and frustums) and the plane cuts it in an ellipse, that ellipse
 *   in ADR-107's form. A cylinder's section keeps the rails' own angle
 *   (`S(θ, v(θ))` is affine in `cos θ`, `sin θ`); a cone's is the
 *   projective image of the rail conic, written in its principal axes.
 *   Anything else (a parabola or a hyperbola, a twisted or Bézier-railed
 *   wall, a plane along the rulings or through the apex) says why not.
 * - {@link flatRailPair}: a plane standing as a flat rail pair over a
 *   region (ADR-106 D1: a plane is the degenerate rail pair), so the curve
 *   it shares with a wall can be a `surface-intersection` edge.
 *
 * Pure math: no mesh, no topology. Off first paint (imported by lazy
 * modules only).
 * @internal
 */
import { Vector3 } from './linear';
import type { ArcCurve, EllipseCurve } from '../half-edge/EdgeCurve';
import { ellipseFromArc, isEllipseCollapsed } from './EllipseMath';
import { TOLERANCES } from './KernelTolerances';
import { railPairScale, type RailCurveValue, type RailPairValue } from './RailPairSurface';
import { TINY } from './tolerances/basis';
import { hypot2 } from './hypot';
import * as libm from './fdlibm';

/**
 * A full ellipse: `P(θ) = center + cos θ·axisU + sin θ·axisV`, the
 * semi-diameters conjugate.
 * @internal
 */
export interface SectionEllipse {
    center: Vector3;
    axisU: Vector3;
    axisV: Vector3;
}

/**
 * Why a plane section is not an ellipse this module can write.
 * @internal
 */
export type PlaneSectionNotEllipse =
    /** The surface is not a cylinder or cone over a conic (twisted, Bézier rails). */
    | 'not-a-cone-or-cylinder'
    /** A cone's section that opens to infinity. */
    | 'parabola'
    | 'hyperbola'
    /** The plane contains the rulings' direction (a cylinder) or the apex (a cone). */
    | 'plane-along-rulings'
    | 'plane-through-apex';

/**
 * {@link planeSectionEllipse}'s answer.
 * @internal
 */
export type PlaneSectionResult =
    | { kind: 'ellipse'; surface: 'cylinder' | 'cone'; ellipse: SectionEllipse }
    | { kind: 'not-an-ellipse'; reason: PlaneSectionNotEllipse };

/** `C + cos θ·U + sin θ·V`, `θ = start + u·sweep`: a conic rail in one form. */
interface ConicRail {
    C: Vector3;
    U: Vector3;
    V: Vector3;
    start: number;
    sweep: number;
}

function conicRail(c: RailCurveValue): ConicRail | null {
    const e: EllipseCurve | null = c.type === 'arc' ? ellipseFromArc(c as ArcCurve) : c.type === 'ellipse' ? c : null;
    return e ? { C: e.center, U: e.axisU, V: e.axisV, start: e.startAngle, sweep: e.sweepAngle } : null;
}

/**
 * Rail B written in rail A's angle: `B(u) = C + cos φ·U′ + sin φ·V′` with
 * `φ = A.start + u·A.sweep`. Exact when the sweeps agree in size (either
 * sign); `null` otherwise.
 */
function inAnglesOf(a: ConicRail, b: ConicRail): { U: Vector3; V: Vector3 } | null {
    const eps = TOLERANCES.railSurfaceParam;
    if (!(Math.abs(Math.abs(b.sweep) - Math.abs(a.sweep)) <= eps * Math.abs(a.sweep))) return null;
    if (Math.sign(b.sweep) === Math.sign(a.sweep)) {
        // θ_B = φ + K: cos(φ + K) = cos φ cos K − sin φ sin K, …
        const K = b.start - a.start, c = libm.cos(K), s = libm.sin(K);
        return {
            U: b.U.clone().multiplyScalar(c).addScaledVector(b.V, s),
            V: b.U.clone().multiplyScalar(-s).addScaledVector(b.V, c),
        };
    }
    // θ_B = K − φ: cos(K − φ) = cos K cos φ + sin K sin φ, …
    const K = b.start + a.start, c = libm.cos(K), s = libm.sin(K);
    return {
        U: b.U.clone().multiplyScalar(c).addScaledVector(b.V, s),
        V: b.U.clone().multiplyScalar(s).addScaledVector(b.V, -c),
    };
}

/**
 * The ellipse a plane cuts from a cylinder or a cone over a conic, or why
 * there is none. `point` is any point of the plane; `normal` need not be
 * unit. The surface is the rail pair's whole carrier (every ruling as a
 * full line, every angle), not the patch: the caller clips.
 * @internal
 */
export function planeSectionEllipse(rails: RailPairValue, point: Vector3, normal: Vector3): PlaneSectionResult {
    const no = (reason: PlaneSectionNotEllipse): PlaneSectionResult => ({ kind: 'not-an-ellipse', reason });
    const a = conicRail(rails.railA), b0 = conicRail(rails.railB);
    if (!a || !b0) return no('not-a-cone-or-cylinder');
    const b = inAnglesOf(a, b0);
    if (!b) return no('not-a-cone-or-cylinder');
    const nl = normal.length();
    if (!(nl > 0)) return no('not-a-cone-or-cylinder');
    const n = normal.clone().divideScalar(nl);
    const d = n.dot(point);
    const scale = railPairScale(rails);
    const tol = TOLERANCES.railSurfaceIncidenceRel * scale;
    // B = λ·A about some point: U′ = λU, V′ = λV (a cone with its apex
    // there, or a cylinder when λ = 1).
    const uu = a.U.lengthSq() + a.V.lengthSq();
    if (!(uu > 0)) return no('not-a-cone-or-cylinder');
    const lam = (b.U.dot(a.U) + b.V.dot(a.V)) / uu;
    const off = Math.max(
        b.U.clone().addScaledVector(a.U, -lam).length(),
        b.V.clone().addScaledVector(a.V, -lam).length(),
    );
    if (!(off <= tol)) return no('not-a-cone-or-cylinder');
    const reach = Math.sqrt(uu);
    if (Math.abs(lam - 1) * reach <= tol) {
        // A cylinder: ruling `A(φ) + v·D`, `D` constant. The plane meets
        // it at `v(φ) = (d − n·A(φ)) / (n·D)`, affine in `cos φ`, `sin φ`.
        const D = new Vector3().subVectors(b0.C, a.C);
        const nD = n.dot(D);
        if (!(Math.abs(nD) > TOLERANCES.ruledIntersectionNearTangentSin * D.length())) return no('plane-along-rulings');
        const k = (d - n.dot(a.C)) / nD;
        const ellipse: SectionEllipse = {
            center: a.C.clone().addScaledVector(D, k),
            axisU: a.U.clone().addScaledVector(D, -n.dot(a.U) / nD),
            axisV: a.V.clone().addScaledVector(D, -n.dot(a.V) / nD),
        };
        if (isEllipseCollapsed(ellipse)) return no('plane-along-rulings');
        return { kind: 'ellipse', surface: 'cylinder', ellipse };
    }
    // A cone with apex O: B − O = λ(A − O).
    const O = b0.C.clone().addScaledVector(a.C, -lam).divideScalar(1 - lam);
    const f = d - n.dot(O);
    if (!(Math.abs(f) > tol)) return no('plane-through-apex');
    // The point of ruling φ in the plane: O + (A − O)·f / (n·(A − O)),
    // i.e. N(φ) / W(φ), both linear in (1, cos φ, sin φ).
    const CO = new Vector3().subVectors(a.C, O);
    const w: [number, number, number] = [n.dot(CO), n.dot(a.U), n.dot(a.V)];
    const N: [Vector3, Vector3, Vector3] = [
        O.clone().multiplyScalar(w[0]).addScaledVector(CO, f),
        O.clone().multiplyScalar(w[1]).addScaledVector(a.U, f),
        O.clone().multiplyScalar(w[2]).addScaledVector(a.V, f),
    ];
    const E = w[0] * w[0] - (w[1] * w[1] + w[2] * w[2]);
    const big = w[0] * w[0] + w[1] * w[1] + w[2] * w[2];
    if (!(E > TOLERANCES.planeSectionParabolaRel * big)) {
        return no(Math.abs(E) <= TOLERANCES.planeSectionParabolaRel * big ? 'parabola' : 'hyperbola');
    }
    const pe = projectiveSectionEllipse(N, w, n, d);
    if (!pe) return no('not-a-cone-or-cylinder');
    return { kind: 'ellipse', surface: 'cone', ellipse: { center: pe.center, axisU: pe.axisU, axisV: pe.axisV } };
}

function inv3(M: number[][]): number[][] | null {
    const [a, b, c] = M[0], [d, e, f] = M[1], [g, h, i] = M[2];
    const A = e * i - f * h, B = -(d * i - f * g), Cc = d * h - e * g;
    const det = a * A + b * B + c * Cc;
    if (!(Math.abs(det) > 0) || !Number.isFinite(det)) return null;
    return [
        [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
        [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
        [Cc / det, -(a * h - b * g) / det, (a * e - b * d) / det],
    ];
}

/**
 * The image of the unit circle under `φ ↦ N(φ) / W(φ)` (all linear in
 * `(1, cos φ, sin φ)`), lying in the plane `n·x = d` (`n` unit), when it
 * is an ellipse: its center and principal semi-axes (`axisU` the major),
 * in closed form. With `H` the 2D projective map in a frame of the plane,
 * the image conic is `H⁻ᵀ·diag(−1, 1, 1)·H⁻¹`. `null` when the image is
 * not an ellipse or `H` is singular.
 * @internal
 */
export function projectiveSectionEllipse(
    N: readonly [Vector3, Vector3, Vector3],
    w: readonly [number, number, number],
    n: Vector3,
    d: number,
): { center: Vector3; axisU: Vector3; axisV: Vector3; a1: number; a2: number } | null {
    const o = n.clone().multiplyScalar(d);
    const t = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const e1 = t.addScaledVector(n, -t.dot(n)).normalize();
    const e2 = new Vector3().crossVectors(n, e1);
    const H: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let j = 0; j < 3; j++) {
        const r = N[j].clone().addScaledVector(o, -w[j]);
        H[0][j] = r.dot(e1); H[1][j] = r.dot(e2); H[2][j] = w[j];
    }
    const Hi = inv3(H);
    if (!Hi) return null;
    // C = H⁻ᵀ·diag(−1, 1, 1)·H⁻¹.
    const D = [-1, 1, 1];
    const Cm = [0, 1, 2].map((r) => [0, 1, 2].map((s) => Hi[0][r] * D[0] * Hi[0][s] + Hi[1][r] * D[1] * Hi[1][s] + Hi[2][r] * D[2] * Hi[2][s]));
    const p = Cm[0][0], rr = Cm[0][1], sq = Cm[1][1], bx = Cm[0][2], by = Cm[1][2], cc = Cm[2][2];
    const det = p * sq - rr * rr;
    if (!(det > 0)) return null;
    const xc = -(sq * bx - rr * by) / det, yc = -(p * by - rr * bx) / det;
    const kk = cc + bx * xc + by * yc;
    const mean = (p + sq) / 2, dev = hypot2((p - sq) / 2, rr);
    const l1 = mean + dev, l2 = mean - dev;
    if (!(l1 * kk < 0) || !(l2 * kk < 0)) return null;
    let q1: [number, number];
    if (rr === 0) q1 = p >= sq ? [1, 0] : [0, 1];
    else {
        const c1: [number, number] = [l1 - sq, rr], c2: [number, number] = [rr, l1 - p];
        q1 = Math.hypot(...c1) >= Math.hypot(...c2) ? c1 : c2;
        const l = Math.hypot(...q1);
        q1 = [q1[0] / l, q1[1] / l];
    }
    const q2: [number, number] = [-q1[1], q1[0]];
    const a1 = Math.sqrt(-kk / l1), a2 = Math.sqrt(-kk / l2);
    const center = o.clone().addScaledVector(e1, xc).addScaledVector(e2, yc);
    const axisU = e1.clone().multiplyScalar(q1[0]).addScaledVector(e2, q1[1]).multiplyScalar(a1);
    const axisV = e1.clone().multiplyScalar(q2[0]).addScaledVector(e2, q2[1]).multiplyScalar(a2);
    return { center, axisU, axisV, a1, a2 };
}

/**
 * Flat rails standing for the plane with unit normal `n` over a region
 * holding `pts` (with a margin), its rulings along `across` projected into
 * the plane (any direction in it when `across` is `null` or along `n`).
 * @internal
 */
export function flatRailPair(n: Vector3, pts: readonly Vector3[], across: Vector3 | null): RailPairValue {
    let d = across ? across.clone().addScaledVector(n, -across.dot(n)) : new Vector3();
    if (!(d.length() > 0)) d = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    d.addScaledVector(n, -d.dot(n)).normalize();
    // The rulings run along `d`; the rails run along `e = n × d`.
    const e = new Vector3().crossVectors(n, d).normalize();
    const c = pts.reduce((acc, p) => acc.add(p), new Vector3()).divideScalar(Math.max(1, pts.length));
    let ex = 0, dx = 0;
    for (const p of pts) {
        const r = new Vector3().subVectors(p, c);
        ex = Math.max(ex, Math.abs(r.dot(e)));
        dx = Math.max(dx, Math.abs(r.dot(d)));
    }
    const m = Math.max(ex, dx, TINY);
    ex = 1.25 * ex + 0.25 * m;
    dx = 1.25 * dx + 0.25 * m;
    const corner = (se: number, sd: number) => c.clone().addScaledVector(e, se * ex).addScaledVector(d, sd * dx);
    return {
        railA: { type: 'segment', a: corner(-1, -1), b: corner(1, -1) },
        railB: { type: 'segment', a: corner(-1, 1), b: corner(1, 1) },
    };
}
