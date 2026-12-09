/**
 * ADR-031 §6 — the rail pairs the chain decomposition is tested on, shared
 * by the math tests and the Brush's build tests.
 *
 * - `cylinderThenCone`: rail A the parabola `(2u, 4u², 0)`, rail B the
 *   parabola `(w, w², 1)` above its first half. The torsal set is the line
 *   `w = 2u`: vertical rulings (a cylinder) from `A(0)–B(0)` to
 *   `A(½)–B(1)`, then the cone from `B(1)` over the rest of rail A.
 * - `tangentThenCone`: rail A the curve `s = 1` of the tangent
 *   developable of a space cubic, rail B the curve `s = 0.3` over
 *   `t ∈ [0, τ = ½]`: a tangent-developable strip to `A(τ)–B(1)`, then
 *   the cone from `B(1)` over the rest of rail A.
 * - `wholeCylinder`: rail B rail A raised by 1 — developable as a whole.
 * - `twisted`: the Brush's own non-developable example.
 * - `curvedCone`: rail B a cubic on (to its Hermite fit) the cone from an
 *   apex above rail A, walked at a parameter that runs away from rail A's:
 *   `B(w) ≈ apex + ½(A(φ(w)) − apex)`, `φ(w) = (w + w²)/2`. The rails meet
 *   along the curved correspondence `u = φ(w)`, so no exact chain spans
 *   them, but a fitted one does (`analysis/RailPairChainFit.ts`).
 */
import { Vector3 } from './linear';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { splitBezierAtParameter } from './BezierMath';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const cubic = (p: Vector3[]): BezierCurve => ({ type: 'bezier-cubic', controls: [p[0], p[1], p[2], p[3]] });

/** A quadratic Bezier as the cubic it is (degree elevation). */
function elevate(q0: Vector3, q1: Vector3, q2: Vector3): BezierCurve {
    return cubic([
        q0.clone(),
        q0.clone().addScaledVector(q1, 2).divideScalar(3),
        q1.clone().multiplyScalar(2).add(q2).divideScalar(3),
        q2.clone(),
    ]);
}

/** The curves `s = sA` and `s = sB` of the tangent developable of `c` (`c′` degree-elevated). */
function tangentCurves(c: BezierCurve, sA: number, sB: number): { a: BezierCurve; b: BezierCurve } {
    const [P0, P1, P2, P3] = c.controls;
    const D0 = P1.clone().sub(P0).multiplyScalar(3);
    const D1 = P2.clone().sub(P1).multiplyScalar(3);
    const D2 = P3.clone().sub(P2).multiplyScalar(3);
    const E = [D0, D0.clone().divideScalar(3).addScaledVector(D1, 2 / 3), D1.clone().multiplyScalar(2 / 3).addScaledVector(D2, 1 / 3), D2];
    const at = (s: number) => cubic(c.controls.map((p, i) => p.clone().addScaledVector(E[i], s)));
    return { a: at(sA), b: at(sB) };
}

/** The directrix of `tangentThenCone`, a cubic that leaves its plane. */
const DIRECTRIX = cubic([v(0, 0, 0), v(1, 0, 0), v(2, 1, 0), v(2, 2, 2)]);
/** Its two curves' `s`, and where rail B stops. */
const S_A = 1;
const S_B = 0.3;

/** @internal */
export const chainFixtures = {
    tangentCurves,
    cylinderThenCone(): { railA: BezierCurve; railB: BezierCurve } {
        return {
            railA: elevate(v(0, 0, 0), v(1, 0, 0), v(2, 4, 0)),
            railB: elevate(v(0, 0, 1), v(0.5, 0, 1), v(1, 1, 1)),
        };
    },
    tangentThenCone(): { railA: BezierCurve; railB: BezierCurve; tau: number; directrix: BezierCurve; sRange: [number, number] } {
        const tau = 0.5;
        const { a, b } = tangentCurves(DIRECTRIX, S_A, S_B);
        return { railA: a, railB: splitBezierAtParameter(b, tau)[0], tau, directrix: DIRECTRIX, sRange: [S_B, S_A] };
    },
    wholeCylinder(): { railA: BezierCurve; railB: BezierCurve } {
        const a = [v(-2, 0, 0), v(-1, 1, 0), v(1, 1, 0), v(2, 0, 0)];
        return { railA: cubic(a), railB: cubic(a.map((p) => p.clone().add(v(0, 0, 1)))) };
    },
    twisted(): { railA: BezierCurve; railB: BezierCurve } {
        return {
            railA: cubic([v(-2, 0, 0), v(-1, 1, 0), v(1, 1, 0), v(2, 0, 0)]),
            railB: cubic([v(-2, 0.5, 0), v(-1, 1.5, 0.3), v(1, 1.5, -0.3), v(2, 0.5, 0)]),
        };
    },
    curvedCone(): { railA: BezierCurve; railB: BezierCurve } {
        const railA = cubic([v(-2, 0, 0), v(-1, 1.5, 0), v(1, 1.5, 0), v(2, 0, 0)]);
        const apex = v(0, 0.5, 3);
        const phi = (w: number) => (w + w * w) / 2;
        const dphi = (w: number) => (1 + 2 * w) / 2;
        const [a0, a1, a2, a3] = railA.controls;
        const on = (w: number) => {
            // A(φ(w)) by de Casteljau, then halfway to the apex.
            const t = phi(w);
            const l = (p: Vector3, q: Vector3) => p.clone().lerp(q, t);
            const b0 = l(a0, a1), b1 = l(a1, a2), b2 = l(a2, a3);
            return apex.clone().lerp(l(l(b0, b1), l(b1, b2)), 0.5);
        };
        // Hermite: the ends and their tangents, ½·A′(φ)·φ′.
        const p0 = on(0), p3 = on(1);
        const p1 = p0.clone().addScaledVector(a1.clone().sub(a0), 0.5 * dphi(0));
        const p2 = p3.clone().addScaledVector(a3.clone().sub(a2), -0.5 * dphi(1));
        return { railA, railB: cubic([p0, p1, p2, p3]) };
    },
};
