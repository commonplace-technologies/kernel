/**
 * ADR-108 D7 — the area and flux of an Offset cap lifted off a ruled wall
 * that does not unroll (`FaceArea`'s rail-pair measure for `S + d·n̂`,
 * whose normal turns along the rulings). Off the first-paint path: it
 * rides in the developed-arc chunk (`DevelopedArcImpl.liftedRailHost`),
 * since such a cap exists only once that chunk has loaded.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { sampleWithDerivative, type RailHost } from './FaceArea';
import { RAIL_SECOND_DIFF_STEP } from '../math/tolerances/halfEdge';

/** Step of the rails' second differences (a power of two). */
const FD_H2 = RAIL_SECOND_DIFF_STEP;

/** Second derivatives of an edge at `params` by central differences (one
 * step inside the ends of an open edge). */
function sampleSecondDerivative(he: HalfEdge, params: readonly number[], periodic: boolean): Vector3[] {
    const h = FD_H2;
    const wrap = (t: number) => t - Math.floor(t);
    const q: number[] = [];
    for (const t0 of params) {
        const t = periodic ? wrap(t0) : Math.min(1 - h, Math.max(h, t0));
        q.push(periodic ? wrap(t - h) : t - h, t, periodic ? wrap(t + h) : t + h);
    }
    const s = sampleHalfEdgeAtParameters(he, q);
    const out: Vector3[] = [];
    for (let i = 0; i < params.length; i++) {
        out.push(s[3 * i].clone().add(s[3 * i + 2]).addScaledVector(s[3 * i + 1], -2).divideScalar(h * h));
    }
    return out;
}

/**
 * ADR-108 D7 — the region measure of `S′ = S + d·n̂` on a ruled host that
 * does not unroll (the cap of an Offset bump raised from a geodesic disc),
 * in the trim chart `S = (1 − v)·A(u) + v·B(1 − u)`. The offset surface's
 * area element is `|1 − 2dH + d²K|·|S_u × S_v|` (`H`, `K` the host's mean
 * and Gaussian curvature against `n̂ = (S_u × S_v)/|…|`, read off its first
 * and second fundamental forms; `S_vv = 0` on a ruled surface), and
 * `S′_u × S′_v` is that factor times `S_u × S_v`, so the flux element is
 * `(S′ − o)·(1 − 2dH + d²K)·(S_u × S_v)`. `at` hands back the point and
 * that vector element too (scratch vectors, read before the next call),
 * for the face's moments.
 * @internal
 */
export function liftedRailHost(
    railA: HalfEdge, railB: HalfEdge, periodicA: boolean, periodicB: boolean, d: number,
): RailHost {
    const closed = periodicA && periodicB;
    return {
        closed,
        columns(us, origin) {
            const ua = us.map((u) => (closed ? u - Math.floor(u) : Math.min(1, Math.max(0, u))));
            const ub = ua.map((u) => 1 - u);
            const a = sampleWithDerivative(railA, ua, periodicA);
            const b = sampleWithDerivative(railB, ub, periodicB);
            const a2 = sampleSecondDerivative(railA, ua, periodicA);
            const b2 = sampleSecondDerivative(railB, ub, periodicB);
            return ua.map((_, i) => {
                const C = b.p[i].clone().sub(a.p[i]);
                const dA = a.d[i];
                const dB = b.d[i].clone().negate();
                const X = new Vector3().crossVectors(dA, C);
                const Y = new Vector3().crossVectors(dB.clone().sub(dA), C);
                const P = a.p[i].clone().sub(origin);
                const Suv = dB.clone().sub(dA);
                const G = C.lengthSq();
                const su = new Vector3(), suu = new Vector3(), m = new Vector3(), n = new Vector3(), q = new Vector3(), el = new Vector3();
                const at = (v: number) => {
                    su.copy(dA).multiplyScalar(1 - v).addScaledVector(dB, v);
                    suu.copy(a2[i]).multiplyScalar(1 - v).addScaledVector(b2[i], v);
                    m.crossVectors(su, C);
                    const det = m.lengthSq();
                    if (!(det > 0)) return { area: 0, flux: 0 };
                    n.copy(m).divideScalar(Math.sqrt(det));
                    const F = su.dot(C);
                    const e = suu.dot(n), f = Suv.dot(n);
                    const H = (e * G - 2 * f * F) / (2 * det);
                    const K = -(f * f) / det;
                    const factor = 1 - 2 * d * H + d * d * K;
                    q.copy(P).addScaledVector(C, v).addScaledVector(n, d);
                    el.copy(m).multiplyScalar(factor);
                    return { area: Math.abs(factor) * Math.sqrt(det), flux: q.dot(el), point: q, dA: el };
                };
                return { X, Y, P, C, at };
            });
        },
    };
}
