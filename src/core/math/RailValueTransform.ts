/**
 * ADR-108 K4 — what a transform does to a trim rim (`RailTrimRim`, a curve
 * on another rail-pair surface carried by value). Lazy: the developed-arc
 * chunk registers it (`TrimRimRail`), and the eager movers reach it
 * through `RailPairScale.trimRimImageOrNull`.
 *
 * A trim rim is `S(uv(t)) + offset·N(uv(t))` on its host `S`. Its host's
 * rails take the map like any rail. Its `(u, v)` curve is read in the
 * host's own parameters, which the map does not change; but a developed
 * circle's radius and the offset are lengths, and `N` is the host's front
 * `S_u × S_v`, which a mirror turns over. So only a similarity carries a
 * trim rim: the radius and offset scale with it, and a mirror negates the
 * offset (`S′ + (−d)·(−M·N) = M·(S + d·N)`). Anything else (an uneven
 * scale, a shear) returns `null`: a stretched wall is no longer the offset
 * of the stretched host, and the caller refuses the transform.
 *
 * Pure math.
 * @internal
 */
import type { Matrix4 } from './linear';
import { TOLERANCES } from './KernelTolerances';
import type { RailCurveValue, RailTrimRim } from './RailPairEval';
import { cloneTrimRimUV } from './RailPairEval';
import { hypot3 } from './hypot';

/**
 * The linear part of `matrix` as a similarity: its uniform scale, and
 * whether it mirrors. `null` when it is not one (to
 * `TOLERANCES.carrySimilarityRel`).
 * @internal
 */
export function similarityOf(matrix: Matrix4): { scale: number; mirror: boolean } | null {
    const e = matrix.elements;
    const c = [[e[0], e[1], e[2]], [e[4], e[5], e[6]], [e[8], e[9], e[10]]];
    const len = c.map((v) => hypot3(v[0], v[1], v[2]));
    const s = (len[0] + len[1] + len[2]) / 3;
    if (!(s > 0) || !Number.isFinite(s)) return null;
    const tol = TOLERANCES.carrySimilarityRel;
    if (len.some((l) => Math.abs(l - s) > tol * s)) return null;
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    if (Math.abs(dot(c[0], c[1])) > tol * s * s || Math.abs(dot(c[0], c[2])) > tol * s * s
        || Math.abs(dot(c[1], c[2])) > tol * s * s) return null;
    const det = c[0][0] * (c[1][1] * c[2][2] - c[1][2] * c[2][1])
        - c[1][0] * (c[0][1] * c[2][2] - c[0][2] * c[2][1])
        + c[2][0] * (c[0][1] * c[1][2] - c[0][2] * c[1][1]);
    return { scale: s, mirror: det < 0 };
}

/**
 * A trim rim's image under `matrix` (see the module header): a new value,
 * its host's rails moved by `moveRail` (which returns a new rail, or
 * `null` to refuse). `null` when the map is not a similarity or a host rail
 * is refused.
 * @internal
 */
export function trimRimImage(
    c: RailTrimRim,
    matrix: Matrix4,
    moveRail: (r: RailCurveValue) => RailCurveValue | null,
): RailTrimRim | null {
    const sim = similarityOf(matrix);
    if (!sim) return null;
    const a = moveRail(c.host.railA), b = moveRail(c.host.railB);
    if (!a || !b) return null;
    const uv = cloneTrimRimUV(c.uvCurve);
    if (uv.type === 'developed-arc') uv.radius *= sim.scale;
    return {
        type: 'trim-rim',
        host: { railA: a, railB: b },
        uvCurve: uv,
        offset: c.offset * sim.scale * (sim.mirror ? -1 : 1),
    };
}
